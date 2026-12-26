import { type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { type BotContextRotation } from "@t3tools/contracts/botWorkspace";
import {
  isCompactionCommandMessage,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import { derivePendingBackgroundWork } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Effect from "effect/Effect";

import { LEAD_MS as IDLE_COMPACTION_LEAD_MS } from "../orchestration-v2/IdleCompaction.ts";
import type * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";

const CACHE_LEAD_MS = IDLE_COMPACTION_LEAD_MS + 60_000;

export function idleRotationDeadline({
  config,
  completedAt,
  cacheExpiresAt,
  now,
}: {
  config: Pick<BotContextRotation, "idleMinutes" | "rotateBeforeCacheExpires">;
  completedAt: number | null;
  cacheExpiresAt: number | undefined;
  now: number;
}) {
  const idleDeadline =
    config.idleMinutes !== undefined && completedAt !== null
      ? completedAt + config.idleMinutes * 60_000
      : null;
  if (config.rotateBeforeCacheExpires && cacheExpiresAt !== undefined && cacheExpiresAt > now) {
    const cacheDeadline = cacheExpiresAt - CACHE_LEAD_MS;
    return idleDeadline === null ? cacheDeadline : Math.min(idleDeadline, cacheDeadline);
  }
  return idleDeadline;
}

type RotationRun = Pick<
  OrchestrationV2Run,
  "id" | "ordinal" | "startedAt" | "status" | "userMessageId"
>;
type RotationMessage = Pick<
  OrchestrationV2ConversationMessage,
  "id" | "runId" | "role" | "text" | "scheduledTaskId" | "maintenance"
>;

function precedingStartedRuns(runs: ReadonlyArray<RotationRun>, ordinal: number) {
  return runs
    .filter((run) => run.ordinal < ordinal && run.startedAt !== null)
    .sort((left, right) => right.ordinal - left.ordinal);
}

export function deriveRotationHandoff(
  runs: ReadonlyArray<RotationRun>,
  messages: ReadonlyArray<RotationMessage>,
  ordinal: number,
) {
  const previous = precedingStartedRuns(runs, ordinal).find(
    (run) =>
      messages.find((message) => message.id === run.userMessageId)?.scheduledTaskId === undefined,
  );
  if (previous?.status !== "completed") return null;
  const prompt = messages.find((message) => message.id === previous.userMessageId);
  if (prompt?.maintenance !== "bot_context_rotation") return null;
  const summary = messages.findLast(
    (message) => message.runId === previous.id && message.role === "assistant",
  )?.text;
  return summary !== undefined && summary.trim() !== ""
    ? { flushRunId: previous.id, summary }
    : null;
}

export const readRotationHandoff = Effect.fn("BotContextRotation.readHandoff")(function* (
  store: ProjectionStore.ProjectionStoreV2["Service"],
  projection: Pick<OrchestrationV2ThreadProjection, "thread" | "runs" | "messages">,
  ordinal: number,
) {
  const threadId = projection.thread.id;
  let beforeOrdinal = ordinal;
  for (const readOlderRuns of [false, true]) {
    const runs = readOlderRuns
      ? (yield* store.getThreadRecords(threadId, ["runs"])).runs
      : projection.runs;
    for (const run of precedingStartedRuns(runs, beforeOrdinal)) {
      const projectionSkipsRunsAfterScheduled =
        !readOlderRuns && beforeOrdinal !== ordinal && run.ordinal < beforeOrdinal - 1;
      if (projectionSkipsRunsAfterScheduled) break;
      const prompt =
        projection.messages.find((message) => message.id === run.userMessageId) ??
        (yield* store.getMessagesById(threadId, [run.userMessageId])).get(run.userMessageId);
      if (prompt?.scheduledTaskId !== undefined) {
        beforeOrdinal = run.ordinal;
        continue;
      }
      if (run.status !== "completed" || prompt?.maintenance !== "bot_context_rotation") return null;

      const { messages } = yield* store.getThreadRecords(threadId, ["messages"], {
        messageRunIds: [run.id],
        messageRoles: ["assistant"],
      });
      return deriveRotationHandoff([run], [prompt, ...messages], ordinal);
    }
    // A bounded command read can end at a scheduled run and omit the preceding flush.
    if (beforeOrdinal === ordinal) return null;
  }
  return null;
});

export const hasIdleRotationTurns = Effect.fn("BotContextRotation.hasIdleRotationTurns")(function* (
  store: ProjectionStore.ProjectionStoreV2["Service"],
  threadId: ThreadId,
  limit: number,
) {
  let count = 0;
  let beforeOrdinal = Infinity;
  for (const filter of [{ latestRunLimit: limit }, undefined]) {
    const { runs } = yield* store.getThreadRecords(threadId, ["runs"], filter);
    for (const run of runs.toReversed()) {
      if (run.ordinal >= beforeOrdinal || run.status !== "completed") continue;
      beforeOrdinal = run.ordinal;
      const prompt = (yield* store.getMessagesById(threadId, [run.userMessageId])).get(
        run.userMessageId,
      );
      if (prompt?.maintenance === "bot_context_rotation") return false;
      if (
        prompt === undefined ||
        prompt.maintenance !== undefined ||
        prompt.scheduledTaskId !== undefined ||
        isCompactionCommandMessage(prompt)
      ) {
        continue;
      }
      count++;
      if (count === limit) return true;
    }
    if (runs.length < limit) return false;
  }
  return false;
});

export function idleRotationRun(
  {
    thread,
    runs,
    messages,
    providerThreads,
    runtimeRequests,
    turnItems,
    contextTransfers,
  }: Pick<
    OrchestrationV2ThreadProjection,
    | "thread"
    | "runs"
    | "messages"
    | "providerThreads"
    | "runtimeRequests"
    | "turnItems"
    | "contextTransfers"
  >,
  runId: RunId,
) {
  if (thread.deletedAt !== null || thread.archivedAt !== null) return null;
  const latest = runs.findLast((run) => run.status !== "cancelled" || run.startedAt !== null);
  if (latest?.id !== runId || latest.status !== "completed") return null;
  const message = messages.find((candidate) => candidate.id === latest.userMessageId);
  if (
    message === undefined ||
    message.maintenance !== undefined ||
    isCompactionCommandMessage(message) ||
    runtimeRequests.some((request) => request.status === "pending") ||
    contextTransfers.some(
      (transfer) =>
        transfer.type === "merge_back" &&
        transfer.targetThreadId === thread.id &&
        transfer.status === "pending",
    ) ||
    derivePendingBackgroundWork({
      latestRun: latest,
      runs,
      providerThreads,
      turnItems,
      activeProviderThreadId: thread.activeProviderThreadId,
    }).length > 0
  ) {
    return null;
  }
  return latest;
}
