import type { DiscordStatus } from "@t3tools/contracts/botDiscord";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { makeCards } from "./Cards.ts";
import { backoff, isFailure, type Client } from "./DiscordClient.ts";
import { accepts, makeInbound, parseMessage } from "./Inbound.ts";
import { makeTyping } from "./Typing.ts";
import { makeOutbound } from "./Outbound.ts";
import type { Link, makeStore } from "./Store.ts";

type State = DiscordStatus["links"][number]["state"];
const Channel = Schema.Struct({ last_message_id: Schema.NullOr(Schema.String) });
const interactionChannel = Schema.decodeUnknownOption(Schema.Struct({ channel_id: Schema.String }));
export const makeBridge = Effect.fn("DiscordBridge.create")(function* (
  store: Effect.Success<typeof makeStore>,
  client: Client,
  link: Link,
  status: SubscriptionRef.SubscriptionRef<DiscordStatus>,
) {
  const { thread, channel, user } = link;
  const incoming = yield* Queue.sliding<void>(1);
  let latest = "0";
  const outgoing = yield* Queue.sliding<void>(1);
  const wake = () => {
    Queue.offerUnsafe(outgoing, undefined);
  };
  const cards = yield* makeCards(store, client, link);
  const problems = new Map<string, State>();
  const report = (direction: string, problem: State) => {
    const previous = problems.values().next().value ?? "ok";
    if (problem === "ok") problems.delete(direction);
    else problems.set(direction, problem);
    const state = problems.values().next().value ?? "ok";
    if (state === previous) return Effect.void;
    return SubscriptionRef.update(status, (current) => ({
      ...current,
      links: current.links.map((entry) =>
        entry.channelId === channel ? { ...entry, state } : entry,
      ),
    }));
  };
  const receive = yield* makeInbound(store, client, link, cards, () => {
    wake();
    return report("card", "ok");
  });
  const send = yield* makeOutbound(store, client, link, cards);
  const typing = yield* makeTyping(client, link, status);
  let nextCheck = Infinity;
  const sync = Effect.gen(function* () {
    yield* cards.refresh();
    if (problems.has("card") && !(yield* store.cards(thread)).length) yield* report("card", "ok");
    const result = yield* send();
    nextCheck = result.nextCheck;
    if (result.failed) return "delivery_failed" as const;
  });
  const retry = Effect.fn("DiscordBridge.retry")(function* <R, E>(
    direction: string,
    action: Effect.Effect<State | void, E, R>,
  ) {
    for (let attempt = 0; ; attempt++) {
      const result = yield* Effect.result(action);
      if (result._tag === "Success") {
        yield* report(direction, result.success ?? "ok");
        return;
      }
      const failure = result.failure;
      const code = isFailure(failure) ? failure.status : 0;
      yield* report(
        direction,
        code === 403 ? "missing_permissions" : code === 404 ? "channel_not_found" : "unreachable",
      );
      if (code === 401)
        yield* SubscriptionRef.update(status, (current) => ({
          ...current,
          connection: "error" as const,
          reason: "invalid_token" as const,
        }));
      yield* code >= 400 && code < 500 ? Effect.sleep("5 minutes") : backoff(attempt);
    }
  });
  const start = Effect.gen(function* () {
    yield* retry(
      "baseline",
      Effect.gen(function* () {
        if ((yield* store.links).some((row) => row.thread === thread)) return;
        const since = DateTime.formatIso(DateTime.makeUnsafe(yield* Clock.currentTimeMillis));
        const info = yield* client.request("channel", "/channels/" + channel, Channel);
        yield* store.sql`INSERT INTO discord_links VALUES(${thread},${channel},${link.project},${link.bot},${since},${info.last_message_id ?? "0"})`;
      }),
    );
    wake();
    Queue.offerUnsafe(incoming, undefined);
    yield* Effect.all(
      [
        Effect.forever(
          Effect.gen(function* () {
            const next = Queue.take(outgoing);
            if (nextCheck === Infinity) yield* next;
            else
              yield* next.pipe(
                Effect.timeoutOrElse({
                  duration: Math.max(0, nextCheck - (yield* Clock.currentTimeMillis)),
                  orElse: () => Effect.void,
                }),
              );
            yield* retry("out", sync);
          }),
        ),
        Effect.forever(
          Queue.take(incoming).pipe(Effect.flatMap(() => retry("in", receive(latest)))),
        ),
      ],
      { concurrency: "unbounded" },
    );
  });
  const scope = yield* Scope.fork(yield* Effect.scope);
  yield* Effect.forkIn(start, scope);
  const dispatch = Effect.fnUntraced(function* (type: string, data: unknown) {
    if (type === "MESSAGE_CREATE") {
      const event = parseMessage(data);
      if (
        event._tag === "Some" &&
        event.value.channel_id === channel &&
        accepts(event.value, user)
      ) {
        if (BigInt(event.value.id) > BigInt(latest)) latest = event.value.id;
        Queue.offerUnsafe(incoming, undefined);
      }
    } else if (type === "INTERACTION_CREATE") {
      const event = interactionChannel(data);
      if (event._tag === "Some" && event.value.channel_id === channel) {
        yield* Effect.forkIn(
          cards.interaction(data).pipe(
            Effect.tap((accepted) => (accepted ? report("card", "ok") : Effect.void)),
            Effect.catch(() => report("card", "delivery_failed")),
            Effect.ensuring(Effect.sync(wake)),
          ),
          scope,
        );
      }
    } else {
      Queue.offerUnsafe(incoming, undefined);
      wake();
    }
  });
  return { dispatch, wake, client, typing };
});
