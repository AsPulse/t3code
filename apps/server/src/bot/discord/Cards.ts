import { CommandId, RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Projection from "../../orchestration-v2/ProjectionStore.ts";
import * as Threads from "../../orchestration-v2/ThreadManagementService.ts";
import { dispatchCommand } from "../../orchestration-v2/ThreadMessageIntake.ts";
import { permanent, type Client } from "./DiscordClient.ts";
import { answer, choices, cardBody, custom, username, clip, skipAnswer } from "./Messages.ts";
import type { Card, Link, makeStore } from "./Store.ts";

const actor = Schema.Struct({ id: Schema.String });
const parseInteraction = Schema.decodeUnknownOption(
  Schema.Struct({
    id: Schema.String,
    channel_id: Schema.String,
    token: Schema.String,
    type: Schema.Number,
    member: Schema.optional(
      Schema.NullOr(Schema.Struct({ user: Schema.optional(Schema.NullOr(actor)) })),
    ),
    user: Schema.optional(Schema.NullOr(actor)),
    data: Schema.Struct({
      custom_id: Schema.String,
      values: Schema.optional(Schema.Array(Schema.String)),
      components: Schema.optional(
        Schema.Array(
          Schema.Struct({ component: Schema.optional(Schema.Struct({ value: Schema.String })) }),
        ),
      ),
    }),
  }),
);
const draftJson = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Array(Schema.String)])),
);
const readDraft = Schema.decodeUnknownSync(draftJson);
const writeDraft = Schema.encodeSync(draftJson);
function needsReply(
  byMessage: boolean,
  index: number,
  count: number,
  draft: typeof draftJson.Type,
) {
  return (
    byMessage &&
    index + 1 === count &&
    Object.values(draft).every((value) => typeof value === "string" && !value.trim())
  );
}
type Store = Effect.Success<typeof makeStore>;
export const makeCards = Effect.fn("DiscordCards.create")(function* (
  store: Store,
  client: Client,
  link: Link,
) {
  const projections = yield* Projection.ProjectionStoreV2;
  const threads = yield* Threads.ThreadManagementService;
  const random = yield* SecureRandom.SecureRandom;
  const lock = yield* Semaphore.make(1);
  const { thread, user } = link;
  const { sql } = store;
  const show = Effect.fn("DiscordCards.show")(function* (request: RuntimeRequestId, card?: Card) {
    const { item, request: runtime } = yield* projections
      .getRuntimeResponseContext(thread, request)
      .pipe(
        Effect.catchTags({
          ProjectionStoreThreadNotFoundError: () => Effect.succeed({ request: null, item: null }),
        }),
      );
    const display =
      item?.type === "user_input_request" || item?.type === "approval_request" ? item : undefined;
    if (runtime?.status !== "pending" || runtime.responseCapability.type === "not_resumable") {
      if (card) {
        const result =
          runtime?.status === "resolved"
            ? "Answered" + (runtime.decision ? " · " + runtime.decision : "")
            : "Closed";
        const prompt = display
          ? cardBody(user, { key: card.key, question: card.shown }, display, false).prompt
          : "";
        const content = prompt ? clip(prompt, 1998 - result.length) + "\n\n" + result : result;
        yield* client.post(link, { content, components: [] }, undefined, card.message).pipe(
          Effect.catchIf(
            (e) => e.status === 404 && e.code !== 10003,
            () => Effect.void,
          ),
        );
        yield* sql`UPDATE discord_cards SET closed=1 WHERE key=${card.key}`;
      }
      return true;
    }
    if (!display) return false;
    if (card && card.shown === card.question) return true;
    const key = card?.key ?? (yield* random.uuidV4());
    const question = card?.question ?? 0;
    const { body, file } = cardBody(
      user,
      { key, question },
      display,
      display.type === "user_input_request" &&
        needsReply(
          runtime.responseCapability.type === "message",
          question,
          display.questions.length,
          card ? readDraft(card.draft) : {},
        ),
    );
    const message = yield* client.post(
      link,
      { ...body, ...(card ? {} : { username: username(link.name, "T3 Bot") }) },
      file,
      card?.message,
    );
    if (card) yield* sql`UPDATE discord_cards SET shown=${card.question} WHERE key=${key}`;
    else
      yield* sql`INSERT INTO discord_cards VALUES(${key},${thread},${request},${message},0,'{}',NULL,0,0)`;
    return true;
  });
  const refresh = Effect.fn("DiscordCards.refresh")(function* () {
    for (const card of yield* store.cards(thread)) {
      if (card.answered && !(yield* threads.hasAcceptedReceipt(CommandId.make(card.answered)))) {
        yield* sql`UPDATE discord_cards SET answered=NULL WHERE key=${card.key}`;
      }
      yield* show(card.request, card).pipe(
        Effect.catchIf(permanent, () =>
          sql.withTransaction(
            Effect.gen(function* () {
              yield* sql`UPDATE discord_cards SET closed=1 WHERE key=${card.key}`;
              yield* store.fail(thread, "request:" + card.request, 1);
            }),
          ),
        ),
      );
    }
  }, lock.withPermits(1));
  const open = Effect.fn("DiscordCards.open")(function* (id: string) {
    const request = RuntimeRequestId.make(id);
    const existing =
      yield* sql<Card>`SELECT * FROM discord_cards WHERE thread=${thread} AND request=${request}`;
    return existing.length > 0 || (yield* show(request));
  }, lock.withPermits(1));
  const respond = Effect.fn("DiscordCards.respond")(function* (input: {
    id: string;
    action: string;
    key?: string;
    question?: number;
    values?: readonly string[];
    text?: string;
  }) {
    const commandId = CommandId.make(
      "discord:" + input.id + (input.key === undefined ? ":answer" : ""),
    );
    if (yield* threads.hasReceipt(commandId)) return yield* threads.hasAcceptedReceipt(commandId);
    const cards = yield* store.cards(thread);
    for (const card of cards) {
      if (
        input.key !== undefined
          ? card.key !== input.key || card.question !== input.question
          : BigInt(card.message) >= BigInt(input.id)
      )
        continue;
      const { request, item } = yield* projections.getRuntimeResponseContext(thread, card.request);
      if (request?.status !== "pending" || request.responseCapability.type === "not_resumable")
        continue;
      const base = {
        type: "runtime-request.respond" as const,
        threadId: thread,
        requestId: card.request,
        commandId,
        createdBy: "user" as const,
        creationSource: "web" as const,
      };
      if (
        item?.type === "approval_request" &&
        input.key !== undefined &&
        /^\d+$/.test(input.action)
      ) {
        const option = choices(item)[Number(input.action)];
        if (!option) return false;
        yield* dispatchCommand({ ...base, decision: option.decision }, { managesProviders: false });
        return true;
      }
      if (item?.type !== "user_input_request") continue;
      const q = item.questions[card.question];
      if (!q) return false;
      const draft = readDraft(card.draft);
      const value =
        input.action === "skip"
          ? skipAnswer(
              q,
              needsReply(
                request.responseCapability.type === "message",
                card.question,
                item.questions.length,
                draft,
              ),
            )
          : answer(q, input.action, input.values ?? [], input.text);
      if (value === undefined) return false;
      const answers = value === null ? draft : { ...draft, [q.id]: value };
      if (card.question + 1 < item.questions.length) {
        yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* sql`UPDATE discord_cards SET question=question+1,draft=${writeDraft(answers)} WHERE key=${card.key}`;
            if (!input.key) yield* store.advance(thread, input.id);
          }),
        );
      } else {
        // A process exit after dispatch must still suppress the projected async-answer.
        yield* sql`UPDATE discord_cards SET answered=${commandId} WHERE key=${card.key}`;
        yield* dispatchCommand({ ...base, answers }, { managesProviders: false });
      }
      return true;
    }
    return false;
  }, lock.withPermits(1));
  const interaction = Effect.fn("DiscordCards.interaction")(function* (data: unknown) {
    const parsed = parseInteraction(data);
    if (parsed._tag === "None") return;
    const event = parsed.value;
    if (event.channel_id !== link.channel) return;
    const ack = (body: object) =>
      client
        .request(
          "ack",
          "/interactions/" + event.id + "/" + event.token + "/callback",
          Schema.Unknown,
          { method: "POST", body, anonymous: true },
        )
        .pipe(Effect.timeout("2800 millis"));
    if ((event.member?.user ?? event.user)?.id !== user) {
      yield* ack({
        type: 4,
        data: {
          content: "Only the configured user can answer.",
          flags: 64,
          allowed_mentions: { parse: [] },
        },
      }).pipe(Effect.ignore);
      return;
    }
    const [prefix, key, index, action] = event.data.custom_id.split(":");
    if (prefix !== "t3" || !key || !index || !action) return;
    const question = Number(index);
    if (action === "write" && event.type === 3) {
      const card = (yield* store.cards(thread)).find(
        (c) => c.key === key && c.question === question,
      );
      if (card) {
        const { request, item } = yield* projections.getRuntimeResponseContext(
          thread,
          card.request,
        );
        const q = item?.type === "user_input_request" ? item.questions[question] : undefined;
        if (request?.status === "pending" && q && custom(q)) {
          yield* ack({
            type: 9,
            data: {
              title: "Answer",
              custom_id: "t3:" + key + ":" + index + ":text",
              components: [
                {
                  type: 18,
                  label: "Your answer",
                  component: { type: 4, style: 2, custom_id: "answer", required: true },
                },
              ],
            },
          });
          return true;
        }
      }
    }
    yield* ack({ type: 6 });
    if ((action === "text" ? 5 : 3) !== event.type) return;
    const value = event.data.components?.[0]?.component?.value;
    return yield* respond({
      id: event.id,
      key,
      question,
      action,
      ...(value === undefined ? {} : { text: value }),
      values: event.data.values ?? [],
    });
  });
  return { refresh, open, respond, interaction };
});
