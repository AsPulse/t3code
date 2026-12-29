import type { DiscordStatus } from "@t3tools/contracts/botDiscord";
import * as Clock from "effect/Clock";
import * as Random from "effect/Random";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { backoff, type Client } from "./DiscordClient.ts";

const Gateway = Schema.Struct({
  url: Schema.String,
  session_start_limit: Schema.Struct({ remaining: Schema.Number, reset_after: Schema.Number }),
});
const Frame = Schema.fromJsonString(
  Schema.Struct({
    op: Schema.Number,
    t: Schema.optional(Schema.NullOr(Schema.String)),
    s: Schema.optional(Schema.NullOr(Schema.Number)),
    d: Schema.Unknown,
  }),
);
const Ready = Schema.Struct({ session_id: Schema.String, resume_gateway_url: Schema.String });
const Hello = Schema.Struct({ heartbeat_interval: Schema.Number });
type Session = { id: string; url: string; seq: number };
const parse = Schema.decodeUnknownOption(Frame);
const isReady = Schema.is(Ready);
const isHello = Schema.is(Hello);
const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
type Signal = { type: "frame"; data: unknown } | { type: "closed"; code: number };
type Status = Pick<DiscordStatus, "connection" | "reason">;

export const runGateway = Effect.fn("DiscordGateway.run")(function* <R>(
  client: Client,
  identify: { next: number },
  notify: (status: Status) => Effect.Effect<void>,
  dispatch: (type: string, data: unknown) => Effect.Effect<void, never, R>,
) {
  let session: Session | undefined;
  let attempts = 0;
  let failedResumes = 0;
  const os = yield* HostProcess.Platform;
  for (;;) {
    yield* notify({ connection: "connecting", reason: null });
    let url = session?.url;
    if (!url) {
      const result = yield* client.request("gateway", "/gateway/bot", Gateway).pipe(Effect.result);
      if (result._tag === "Failure") {
        const status = result.failure.status;
        yield* notify({
          connection: "error",
          reason: status === 401 ? "invalid_token" : "unreachable",
        });
        if (status === 401) return;
        yield* status === 403 ? Effect.sleep(300000) : backoff(attempts++);
        continue;
      }
      const limit = result.success.session_start_limit;
      if (limit.remaining <= 0) {
        yield* Effect.sleep(Math.max(1000, limit.reset_after));
        continue;
      }
      const wait = identify.next - (yield* Clock.currentTimeMillis);
      if (wait > 0) yield* Effect.sleep(wait);
      url = result.success.url;
    }
    const address = URL.parse(client.endpoints.gateway ?? url);
    if (
      !address ||
      address.hash ||
      (address.protocol !== "wss:" && !(client.endpoints.gateway && address.protocol === "ws:"))
    ) {
      if (session) {
        session = undefined;
        continue;
      }
      return yield* notify({ connection: "error", reason: "gateway_configuration" });
    }
    address.searchParams.set("v", "10");
    address.searchParams.set("encoding", "json");
    let connected = false;
    const signals = yield* Queue.unbounded<Signal>();
    const closed = yield* Effect.scoped(
      Effect.gen(function* () {
        const socket = yield* Effect.acquireRelease(
          Effect.sync(() => new WebSocket(address)),
          (ws) => Effect.sync(() => ws.close(4000)),
        );
        let awaitingPeriodicAck = false;
        let sequence = session?.seq ?? null;
        let hello = false;
        const send = (op: number, d: unknown) => {
          if (socket.readyState === WebSocket.OPEN) socket.send(encode({ op, d }));
        };
        socket.onclose = (event) =>
          Queue.offerUnsafe(signals, { type: "closed", code: event.code });
        socket.onerror = () => Queue.offerUnsafe(signals, { type: "closed", code: 4000 });
        socket.onmessage = (event) =>
          Queue.offerUnsafe(signals, { type: "frame", data: event.data });
        for (;;) {
          const signal = yield* hello
            ? Queue.take(signals)
            : Queue.take(signals).pipe(
                Effect.timeoutOrElse({
                  duration: "30 seconds",
                  orElse: () => Effect.succeed({ type: "closed" as const, code: 4000 }),
                }),
              );
          if (signal.type === "closed") return signal.code;
          const parsed = parse(signal.data);
          if (parsed._tag === "None") return 4000;
          const { op, d, t, s } = parsed.value;
          if (s != null) {
            sequence = s;
            if (session) session.seq = s;
          }
          switch (op) {
            case 10: {
              if (hello || !isHello(d) || d.heartbeat_interval <= 0) return 4000;
              hello = true;
              yield* Effect.forkScoped(
                Effect.gen(function* () {
                  yield* Effect.sleep((yield* Random.next) * d.heartbeat_interval);
                  for (;;) {
                    if (awaitingPeriodicAck)
                      return yield* Queue.offer(signals, { type: "closed", code: 4000 });
                    awaitingPeriodicAck = true;
                    send(1, sequence);
                    yield* Effect.sleep(d.heartbeat_interval);
                  }
                }),
              );
              const token = Redacted.value(client.token);
              if (session) send(6, { token, session_id: session.id, seq: session.seq });
              else {
                identify.next = (yield* Clock.currentTimeMillis) + 5000;
                send(2, {
                  token,
                  intents: (1 << 9) | (1 << 15),
                  properties: { os, browser: "T3 Code", device: "T3 Code" },
                });
              }
              break;
            }
            case 11:
              awaitingPeriodicAck = false;
              break;
            case 1:
              send(1, sequence);
              break;
            case 7:
              return 7;
            case 9:
              if (d !== true) session = undefined;
              return 9;
            case 0:
              if (t === "READY" && isReady(d) && s != null)
                session = { id: d.session_id, url: d.resume_gateway_url, seq: s };
              if (t === "READY" || t === "RESUMED") {
                connected = true;
                failedResumes = 0;
                attempts = 0;
                yield* notify({ connection: "connected", reason: null });
              }
              if (
                t === "READY" ||
                t === "RESUMED" ||
                t === "MESSAGE_CREATE" ||
                t === "INTERACTION_CREATE"
              )
                yield* dispatch(t, d);
          }
        }
      }),
    );
    if (closed === 4004 || (closed >= 4010 && closed <= 4014)) {
      return yield* notify({
        connection: "error",
        reason:
          closed === 4004
            ? "invalid_token"
            : closed === 4014
              ? "message_content_intent"
              : "gateway_configuration",
      });
    }
    if (
      [1000, 1001, 4007, 4009].includes(closed) ||
      (session && !connected && ++failedResumes >= 3)
    )
      session = undefined;
    yield* notify({ connection: "error", reason: "unreachable" });
    if (closed !== 7)
      yield* closed === 9
        ? Effect.sleep(yield* Random.nextBetween(1000, 5000))
        : backoff(attempts++);
  }
});
