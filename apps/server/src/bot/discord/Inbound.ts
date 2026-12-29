import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import {
  ChatAttachment,
  getProviderAttachmentLimitError,
  isProviderSendTurnSupportedImageMimeType,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@t3tools/contracts/chatAttachment";
import { isSvgAttachment } from "@t3tools/shared/image";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { deletePendingAttachment, storeAttachmentUpload } from "../../assets/AttachmentUpload.ts";
import { createPendingAttachmentId, attachmentFileExtension } from "../../attachmentStore.ts";
import {
  isPendingApproval,
  isProviderSignOutPrompt,
  QueueDuringApproval,
} from "../../orchestration-v2/CommandPolicy.ts";
import * as Threads from "../../orchestration-v2/ThreadManagementService.ts";
import { dispatchCommand } from "../../orchestration-v2/ThreadMessageIntake.ts";
import type { makeCards } from "./Cards.ts";
import { username } from "./Messages.ts";
import { isFailure, type Client } from "./DiscordClient.ts";
import type { Link, makeStore } from "./Store.ts";

const snowflake = Schema.String.check(Schema.isPattern(/^\d{1,20}$/));
const Author = Schema.Struct({
  id: snowflake,
  bot: Schema.optional(Schema.NullOr(Schema.Boolean)),
});
const Event = Schema.Struct({
  channel_id: snowflake,
  id: snowflake,
  author: Author,
  webhook_id: Schema.optional(Schema.NullOr(Schema.String)),
  type: Schema.Number,
});
export const parseMessage = Schema.decodeUnknownOption(Event);
const Message = Schema.Struct({
  ...Event.fields,
  content: Schema.String,
  attachments: Schema.Array(
    Schema.Struct({
      filename: Schema.String,
      url: Schema.String,
      size: Schema.Number,
      content_type: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
});
const History = Schema.Array(Message);
function isRefusal(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("_tag" in error)) return false;
  switch (error._tag) {
    case "OrchestratorDispatchError":
    case "OrchestratorProjectionError":
    case "OrchestratorProviderAdapterError":
    case "ThreadManagementWorktreeRestoreError":
      return "cause" in error && (typeof error.cause === "string" || isRefusal(error.cause));
    case "CommandPolicyCapabilityUnsupportedError":
    case "ProviderAdapterRegistryLookupError":
    case "OrchestratorCommandRejectedError":
    case "OrchestratorThreadAlreadyExistsError":
    case "OrchestratorThreadMovedError":
    case "OrchestratorThreadAboveModeLimitError":
    case "OrchestratorRuntimeModeAboveCeilingError":
    case "OrchestratorSubagentThreadReadOnlyError":
    case "OrchestratorProviderSelectionBusyError":
    case "OrchestratorCommandIdConflictError":
    case "ThreadManagementProviderInstanceDisabledError":
    case "OrchestratorCommandPreviouslyRejectedError":
    case "OrchestratorSteerBlockedByQuestionError":
    case "ThreadManagementThreadNotFoundError":
    case "ThreadManagementThreadArchivedError":
    case "ProjectionStoreThreadNotFoundError":
      return true;
    default:
      return false;
  }
}
const validAttachment = Schema.is(ChatAttachment);
export const accepts = (m: typeof Event.Type, user: string) =>
  m.author.id === user && !m.author.bot && !m.webhook_id && (m.type === 0 || m.type === 19);

export const makeInbound = Effect.fn("DiscordInbound.create")(function* (
  store: Effect.Success<typeof makeStore>,
  client: Client,
  link: Link,
  cards: Effect.Success<ReturnType<typeof makeCards>>,
  onAnswer: () => Effect.Effect<void>,
) {
  const threads = yield* Threads.ThreadManagementService;
  const scope = yield* Effect.scope;
  const { thread, channel, user } = link;
  const announceQueued = Effect.fn("DiscordInbound.announceQueued")(
    function* (messageId: MessageId) {
      const { runs, runtimeRequests } = yield* threads.getThreadRecords(
        thread,
        ["runs", "runtimeRequests"],
        { runForMessageId: messageId, runtimeRequestStatuses: ["pending"] },
      );
      if (
        !runtimeRequests.some(isPendingApproval) ||
        !runs.some((run) => run.userMessageId === messageId && run.status === "queued")
      )
        return;
      yield* client.post(link, {
        username: username(link.name, "T3 Bot"),
        content: "Message queued until you answer the approval request and this turn ends.",
        flags: 1 << 12,
      });
    },
    (effect) => Effect.ignore(effect),
  );
  const dispatch = Effect.fn("DiscordInbound.dispatch")(function* (message: typeof Message.Type) {
    const commandId = CommandId.make("discord:" + message.id);
    if (!accepts(message, user)) return;
    if (yield* threads.hasReceipt(commandId))
      return (yield* threads.hasAcceptedReceipt(commandId))
        ? undefined
        : "T3 Code declined this message.";
    const text = message.content;
    if (isProviderSignOutPrompt({ text, attachments: [] })) return "Sign out from T3 Code instead.";
    if (!text.trim() && !message.attachments.length) return "Send text or a file.";
    const records = yield* threads.getThreadRecords(thread, []);
    if (
      records.thread.deletedAt ||
      records.thread.archivedAt ||
      records.thread.handoff?.state === "departing" ||
      records.thread.handoff?.state === "departed"
    )
      return "This thread is archived or moved.";
    if (
      !message.attachments.length &&
      (yield* cards
        .respond({ id: message.id, action: "text", text })
        .pipe(Effect.catchIf(isRefusal, () => Effect.succeed(false))))
    ) {
      yield* onAnswer();
      return;
    }
    const attachments = message.attachments.map((file) => {
      const mimeType = file.content_type?.split(";")[0]?.trim() || "application/octet-stream";
      const type =
        isProviderSendTurnSupportedImageMimeType(mimeType) &&
        file.size <= PROVIDER_SEND_TURN_MAX_IMAGE_BYTES
          ? ("image" as const)
          : ("file" as const);
      const filename = file.filename.trim();
      const name =
        type === "file" &&
        isSvgAttachment({ name: filename, mimeType }) &&
        !/\.svg$/i.test(filename)
          ? filename + ".svg"
          : filename;
      return {
        id: createPendingAttachmentId(type === "file" ? attachmentFileExtension(name) : undefined),
        type,
        name,
        mimeType,
        sizeBytes: file.size,
      };
    });
    if (
      attachments.some(
        (a) => a.sizeBytes > PROVIDER_SEND_TURN_MAX_FILE_BYTES || !validAttachment(a),
      ) ||
      getProviderAttachmentLimitError(attachments)
    )
      return "Unsupported attachment or file too large.";
    for (const [index, a] of attachments.entries()) {
      const bytes = yield* client.download(message.attachments[index]!.url, a.sizeBytes);
      yield* Effect.addFinalizer(() => deletePendingAttachment(a.id));
      const result = yield* storeAttachmentUpload(
        {
          ...a,
          version: 1,
          kind: "attachment-upload",
          attachmentId: a.id,
          expiresAt: (yield* Clock.currentTimeMillis) + 900000,
        },
        bytes,
      );
      if (!result.ok) {
        if (result.status >= 500) return yield* Effect.fail("storage" as const);
        return "Invalid attachment length.";
      }
    }
    yield* dispatchCommand(
      {
        type: "message.dispatch",
        commandId,
        threadId: thread,
        messageId: MessageId.make(commandId),
        createdBy: "user",
        creationSource: "web",
        text,
        attachments,
        dispatchMode: { type: "start_immediately" },
        deliveryIntent: "auto",
      },
      { managesProviders: false },
    ).pipe(Effect.provideService(QueueDuringApproval, true));
    yield* Effect.forkIn(announceQueued(MessageId.make(commandId)), scope);
    return;
  }, Effect.scoped);
  return Effect.fn("DiscordInbound.sync")(function* (target: string) {
    const [binding] = yield* store.sql<{
      inbound_after: string;
    }>`SELECT inbound_after FROM discord_links WHERE thread=${thread}`;
    if (!binding) return;
    let after = binding.inbound_after;
    let tries = 0;
    for (;;) {
      const rows = yield* client.request(
        "history",
        "/channels/" + channel + "/messages?after=" + after + "&limit=100",
        History,
      );
      const sorted = rows.toSorted((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
      const missing = BigInt(target) > BigInt(after) && !sorted.some((m) => m.id === target);
      for (const message of sorted) {
        if (BigInt(message.id) <= BigInt(after) || message.channel_id !== channel) continue;
        if (missing && tries < 3 && BigInt(message.id) > BigInt(target)) break;
        const reason = yield* dispatch(message).pipe(
          Effect.catch((error) => {
            if (
              isFailure(error) &&
              error.status >= 300 &&
              error.status < 500 &&
              error.status !== 408
            )
              return Effect.succeed("Could not download this attachment.");
            if (typeof error !== "string") {
              if (error._tag === "AttachmentClaimError" && error.cause === undefined)
                return Effect.succeed("T3 Code could not accept this attachment.");
              if (isRefusal(error))
                return Effect.succeed("T3 Code cannot accept this message in the current thread.");
            }
            return Effect.fail(error);
          }),
        );
        if (reason) yield* client.post(link, { content: reason });
        after = message.id;
        yield* store.advance(thread, after);
      }
      if (
        missing &&
        tries < 3 &&
        (sorted.length < 100 || BigInt(sorted.at(-1)!.id) > BigInt(target))
      ) {
        yield* Effect.sleep(250 * ++tries);
        continue;
      }
      if (missing && rows.length === 0) return "missing_permissions" as const;
      if (rows.length < 100) return;
    }
  });
});
