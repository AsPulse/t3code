import type { DiscordStatus } from "@t3tools/contracts/botDiscord";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { subagentUserWait, turnItemCanChangeUserWait } from "@t3tools/shared/agentAwareness";
import {
  backgroundWorkHoldsCompletion,
  backgroundWorkNeedsUserAction,
  EXECUTION_TURN_ITEM_TYPES,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Projection from "../../orchestration-v2/ProjectionStore.ts";
import type { Client } from "./DiscordClient.ts";
import type { Link } from "./Store.ts";

export function typingEvent(event: OrchestrationV2DomainEvent) {
  switch (event.type) {
    case "turn-item.updated":
      return (
        EXECUTION_TURN_ITEM_TYPES.has(event.payload.type) ||
        turnItemCanChangeUserWait(event.payload)
      );
    case "run.created":
    case "run.updated":
    case "runtime-request.updated":
    case "provider-thread.updated":
    case "subagent.updated":
    case "thread.guest-share-updated":
    case "thread.created":
    case "thread.archived":
    case "thread.unarchived":
    case "thread.deleted":
      return true;
    default:
      return false;
  }
}

export function working(
  shell: OrchestrationV2ThreadShell,
  family: readonly OrchestrationV2ThreadShell[],
) {
  const status = shell.activityRunStatus ?? shell.status;
  if (
    (status !== "starting" && status !== "running" && status !== "waiting") ||
    (status === "running" && shell.blockedOnThreadWait) ||
    (shell.pendingRuntimeRequest && shell.pendingRuntimeRequest.kind !== "auth_refresh") ||
    (shell.pendingGuestMessageCount ?? 0) > 0 ||
    backgroundWorkNeedsUserAction(shell.pendingBackgroundTasks ?? []) ||
    backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? [])
  )
    return false;

  const byId = new Map(family.map((child) => [child.id, child]));
  return !family.some((child) => {
    if (
      child.lineage.sideChat &&
      child.lineage.parentThreadId === shell.id &&
      child.pendingRuntimeRequest &&
      child.pendingRuntimeRequest.kind !== "auth_refresh"
    )
      return true;
    if (!subagentUserWait(child)) return false;
    let current: OrchestrationV2ThreadShell | undefined = child;
    const seen = new Set();
    while (
      current &&
      !seen.has(current.id) &&
      (current.lineage.relationshipToParent === "subagent" || current.lineage.sideChat)
    ) {
      seen.add(current.id);
      const parent: typeof shell.id | null = current.lineage.parentThreadId;
      if (parent === shell.id) return true;
      current = parent ? byId.get(parent) : undefined;
    }
    return false;
  });
}

export const makeTyping = Effect.fn("DiscordTyping.create")(function* (
  client: Client,
  link: Link,
  status: SubscriptionRef.SubscriptionRef<DiscordStatus>,
) {
  const projections = yield* Projection.ProjectionStoreV2;
  const { thread, channel } = link;
  const signals = yield* Queue.sliding<void>(1);
  const wake = () => Queue.offerUnsafe(signals, undefined);
  let family = new Set([thread]);
  const check = Effect.gen(function* () {
    const { threads } = yield* projections.getShellSnapshot({
      location: "active",
      familyOf: thread,
    });
    family = new Set([thread, ...threads.map((t) => t.id)]);
    const shell = threads.find((t) => t.id === thread);
    if (!shell || !working(shell, threads)) return false;
    const runId = shell.activeRunId ?? shell.latestRunId;
    return (
      runId !== null && (yield* projections.getRunMessage(thread, runId))?.maintenance === undefined
    );
  });
  const send = client
    .request("typing", "/channels/" + channel + "/typing", Schema.Undefined, { method: "POST" })
    .pipe(Effect.ignore);
  const watch = Effect.gen(function* () {
    wake();
    let sending: Fiber.Fiber<void> | undefined;
    for (;;) {
      yield* Queue.take(signals);
      if (!(yield* check.pipe(Effect.orElseSucceed(() => false)))) {
        if (sending) yield* Fiber.interrupt(sending);
        sending = undefined;
      } else if (!sending || sending.pollUnsafe()) {
        sending = yield* Effect.forkChild(
          Effect.all([send, Effect.sleep("8 seconds")], { concurrency: "unbounded" }).pipe(
            Effect.andThen(Effect.sync(wake)),
            Effect.asVoid,
          ),
        );
      }
      // Tool output updates arrive many times a second, and each check reads the thread family.
      yield* Effect.sleep("1 second");
    }
  });
  yield* Effect.forkScoped(
    SubscriptionRef.changes(status).pipe(
      Stream.map((s) => s.connection === "connected"),
      Stream.changes,
      Stream.switchMap((connected) => (connected ? Stream.fromEffect(watch) : Stream.empty)),
      Stream.runDrain,
    ),
  );
  return (event?: OrchestrationV2DomainEvent) => {
    if (
      event === undefined ||
      family.has(event.threadId) ||
      ((event.type === "thread.created" || event.type === "thread.unarchived") &&
        event.payload.lineage.parentThreadId &&
        family.has(event.payload.lineage.parentThreadId))
    )
      wake();
  };
});
