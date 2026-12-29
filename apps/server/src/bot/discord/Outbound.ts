import { stripAttachmentOnlyBootstrapPrompt } from "@t3tools/shared/composerContextReferences";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { makeCards } from "./Cards.ts";
import { User, permanent, type Client } from "./DiscordClient.ts";
import { classifyFailure, failureGraceMs } from "./Failures.ts";
import { splitMessage, username } from "./Messages.ts";
import type { Link, makeStore } from "./Store.ts";

const retentionMs = 24 * 60 * 60 * 1000;
// Events wake most pending failures; this covers a retry that is dropped without one.
const pendingRecheckMs = 15_000;
const readMessage = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      text: Schema.String,
      attachments: Schema.Array(Schema.Struct({ name: Schema.String })),
    }),
  ),
);
export const makeOutbound = Effect.fn("DiscordOutbound.create")(function* (
  store: Effect.Success<typeof makeStore>,
  client: Client,
  link: Link,
  cards: Effect.Success<ReturnType<typeof makeCards>>,
) {
  const { thread, user } = link;
  const identity = yield* Effect.cachedWithTTL(
    Effect.gen(function* () {
      const profile = yield* client.request("profile", "/users/" + user, User);
      const index =
        profile.discriminator && profile.discriminator !== "0"
          ? Number(profile.discriminator) % 5
          : Number((BigInt(user) >> 22n) % 6n);
      return {
        username: username(profile.global_name ?? profile.username, "T3 User"),
        flags: 1 << 12,
        avatar_url:
          "https://cdn.discordapp.com/" +
          (profile.avatar ? "avatars/" + user + "/" + profile.avatar : "embed/avatars/" + index) +
          ".png",
      };
    }),
    "5 minutes",
  );
  const deliver = Effect.fn("DiscordOutbound.deliver")(function* (
    item: Effect.Success<ReturnType<typeof store.deliveries>>[number],
  ) {
    if (item.body === null) {
      yield* store.mark(thread, item, 0, false);
      return;
    }
    if (item.kind === "request") {
      const delivered = yield* cards.open(item.body);
      yield* store.mark(thread, item, delivered ? 1 : 0, delivered);
      return;
    }
    let text: string;
    if (item.kind === "user") {
      const message = readMessage(item.body);
      text = [
        message.attachments.length
          ? stripAttachmentOnlyBootstrapPrompt(message.text)
          : message.text,
        ...message.attachments.map((a) => a.name),
      ]
        .filter(Boolean)
        .join("\n");
    } else if (item.kind === "failure") {
      const result = yield* classifyFailure(thread, item.body, item.at);
      if (result === "pending" || result === "skip") {
        yield* store.mark(thread, item, item.parts, result === "skip");
        return result;
      }
      text = result.text;
    } else text = yield* store.terminal(item.body);
    const parts = splitMessage(text);
    if (!parts.length) yield* store.mark(thread, item, 0, true);
    for (let index = item.parts; index < parts.length; index++) {
      const part = parts[index]!;
      const author =
        item.kind === "user" ? yield* identity : { username: username(link.name, "T3 Bot") };
      yield* client.post(link, { ...author, content: part.content }, part.file);
      yield* store.mark(thread, item, index + 1, index === parts.length - 1);
    }
  });
  return Effect.fn("DiscordOutbound.sync")(function* () {
    yield* client.webhook(link.channel, link.application, link.avatar);
    let recheck = Infinity;
    for (const item of yield* store.deliveries(thread)) {
      const result = yield* deliver(item).pipe(
        Effect.catchIf(permanent, () => store.fail(thread, item.id, item.parts)),
      );
      if (result === "pending") {
        const now = yield* Clock.currentTimeMillis;
        const settled = Date.parse(item.at) + failureGraceMs;
        recheck = Math.min(recheck, now < settled ? settled : now + pendingRecheckMs);
      }
    }
    const cutoff = DateTime.formatIso(
      DateTime.makeUnsafe((yield* Clock.currentTimeMillis) - retentionMs),
    );
    const lastFailure = yield* store.prune(thread, cutoff);
    const expires = lastFailure
      ? DateTime.toEpochMillis(DateTime.makeUnsafe(lastFailure)) + retentionMs
      : Infinity;
    return {
      failed: !!lastFailure,
      nextCheck: Math.min(expires, recheck),
    };
  });
});
