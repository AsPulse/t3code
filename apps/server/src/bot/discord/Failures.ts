import { RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { RUN_STOPPED_BY_USER_REASON } from "@t3tools/contracts/orchestrationV2";
import { latestRootProviderFailure } from "@t3tools/shared/orchestrationV2ThreadError";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as Projection from "../../orchestration-v2/ProjectionStore.ts";
import {
  cancelledBeforeStart,
  delegatedDeliveryStartRetry,
} from "../../orchestration-v2/RestartBackgroundNote.ts";
import { FORCE_STOP_REASON } from "../../orchestration-v2/ThreadManagementService.ts";
import { limitRecoveryCommand } from "../../orchestration-v2/usageLimitRecovery.ts";
import * as Settings from "../../serverSettings.ts";
import { hasContinuation, hasLaterUserRun } from "./Store.ts";

const userStops = new Set([
  RUN_STOPPED_BY_USER_REASON,
  FORCE_STOP_REASON,
  "Stopped to send a new message",
  "Stopped to apply /goal",
  "Skipped compaction to send a queued message",
]);

// Provider text can contain arbitrary credentials, even without a recognizable prefix.
const reasons = {
  usage_limit: "The provider's usage limit was reached.",
  provider_error: "The provider reported an error.",
  transport_error: "The connection to the provider failed.",
  permission_error: "The provider denied access.",
  validation_error: "The provider rejected the request.",
  unknown: "The provider reported an unknown error.",
};

export const failureGraceMs = 3000;

const limitRecoveryPending = Effect.fn("Discord.limitRecoveryPending")(function* (
  threadId: ThreadId,
  runId: RunId,
  now: DateTime.Utc,
) {
  const projections = yield* Projection.ProjectionStoreV2;
  const settings = yield* (yield* Settings.ServerSettingsService).getSettings;
  const { autoResumeLimitedThreads: autoResume, snoozeLimitedThreads: snooze } = settings;
  const [candidate] = yield* projections.getLimitRecoveryCandidates({
    threadId,
    now,
    autoResume,
    snooze,
    includePendingResumes: true,
  });
  if (candidate?.latestRunId !== runId) return false;

  const nowMs = DateTime.toEpochMillis(now);
  const command = limitRecoveryCommand(candidate, autoResume, nowMs, snooze);
  if (command?.type === "thread.metadata.update") return command.limitRecovery?.autoResume === true;
  const recovery = candidate.limitRecovery;
  if (
    !recovery?.autoResume ||
    recovery.runId !== runId ||
    recovery.resetAt !== candidate.usageLimitResetAt
  )
    return false;
  const due = Math.max(
    Date.parse(recovery.resetAt),
    candidate.snoozedUntil ? DateTime.toEpochMillis(candidate.snoozedUntil) : -Infinity,
  );
  return nowMs < due + Orchestrator.QUEUED_TURN_START_GRACE_MS;
});

export const classifyFailure = Effect.fn("Discord.classifyFailure")(function* (
  threadId: ThreadId,
  id: string,
  completedAt: string,
) {
  const projections = yield* Projection.ProjectionStoreV2;
  const engine = yield* Orchestrator.OrchestratorV2;
  const runId = RunId.make(id);
  const { thread, runs, turnItems } = yield* projections.getThreadRecords(
    threadId,
    ["runs", "turnItems"],
    {
      runIds: [runId],
      turnItemRunId: runId,
      turnItemTypes: ["run_interrupt_request", "run_interrupt_result", "approval_request", "error"],
    },
  );
  const [run] = runs;
  if (
    !run ||
    !run.completedAt ||
    DateTime.formatIso(run.completedAt) !== completedAt ||
    (run.status !== "failed" && run.status !== "interrupted" && run.status !== "cancelled") ||
    cancelledBeforeStart(run) ||
    turnItems.some(
      (item) =>
        item.status !== "cancelled" &&
        ((item.type === "run_interrupt_request" &&
          !item.stoppedBy &&
          userStops.has(item.message)) ||
          (item.type === "run_interrupt_result" && item.message === FORCE_STOP_REASON)),
    )
  )
    return "skip" as const;
  const message = yield* projections.getRunMessage(threadId, runId);
  if (message?.maintenance !== undefined) return "skip" as const;
  for (const item of run.status === "interrupted" ? turnItems : []) {
    if (item.type !== "approval_request" || item.status !== "cancelled") continue;
    const { request } = yield* projections.getRuntimeResponseContext(threadId, item.requestId);
    if (
      request?.status === "resolved" &&
      (request.decision === "cancel" || request.decision === "decline")
    )
      return "skip" as const;
  }
  if (yield* engine.recoveredQuestionPending(threadId, run)) return "skip" as const;

  const now = yield* DateTime.now;
  const nowMs = DateTime.toEpochMillis(now);
  // A terminal event can arrive before the separate commit that schedules its retry.
  if (
    nowMs < DateTime.toEpochMillis(run.completedAt) + failureGraceMs ||
    (yield* engine.restartBlocksAutoSettlement(run))
  )
    return "pending" as const;
  const failure = latestRootProviderFailure(run, turnItems);
  const pendingLimit =
    failure?.class === "usage_limit" && (yield* limitRecoveryPending(threadId, runId, now));
  // A continuation can commit while we check recovery eligibility.
  if (yield* hasContinuation(threadId, runId)) return "skip" as const;
  const wake = message?.delegatedCompletion;
  if (wake) {
    const history = yield* projections.getThreadRecords(
      threadId,
      ["runs", "messages", "providerTurns"],
      {
        messageRoles: ["user"],
      },
    );
    if (
      history.messages.some(
        (m) =>
          m.delegatedCompletion?.parentRunId === wake.parentRunId &&
          m.delegatedCompletion.generation > wake.generation &&
          m.delegatedCompletion.taskIds.some((task) => wake.taskIds.includes(task)),
      )
    )
      return "skip" as const;
    const cohort = history.runs.find((r) => r.id === wake.parentRunId)?.delegatedCompletion;
    const delivery = cohort?.delivery;
    if (
      cohort?.disposition === "open" &&
      delivery &&
      !thread.archivedAt &&
      !thread.deletedAt &&
      delivery.taskIds.some((task) => wake.taskIds.includes(task)) &&
      (delivery.generation > wake.generation ||
        run.status === "cancelled" ||
        delegatedDeliveryStartRetry(run, wake.parentRunId, wake.taskIds, {
          ...history,
          turnItems,
        }))
    )
      return "pending" as const;
  }
  if (pendingLimit) return "pending" as const;
  if (
    (failure?.class === "usage_limit" ||
      run.status === "cancelled" ||
      run.restartContinuationOfRunId !== undefined ||
      wake !== undefined) &&
    (yield* hasLaterUserRun(threadId, completedAt, run.ordinal))
  )
    return "skip" as const;
  const title =
    run.status === "failed" ? "This turn failed." : "This turn stopped before it finished.";
  return { text: failure ? title + " " + reasons[failure.class] : title };
});
