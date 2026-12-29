import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import * as SqlClient from "effect/sql/SqlClient";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Request from "effect/http/HttpClientRequest";
import * as Random from "effect/Random";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

export const Endpoints = Context.Reference<{
  rest: string;
  gateway?: string;
  attachmentOrigins: readonly string[];
}>("t3/bot/DiscordEndpoints", {
  defaultValue: () => ({
    rest: "https://discord.com/api/v10",
    attachmentOrigins: ["https://cdn.discordapp.com", "https://media.discordapp.net"],
  }),
});

// HTTP errors retain the request, including credentials in both headers and URLs.
class DiscordFailure extends Schema.TaggedError<DiscordFailure>()("DiscordFailure", {
  operation: Schema.String,
  status: Schema.Number,
  code: Schema.Number,
}) {}

export const User = Schema.Struct({
  id: Schema.String,
  username: Schema.String,
  global_name: Schema.optional(Schema.NullOr(Schema.String)),
  avatar: Schema.optional(Schema.NullOr(Schema.String)),
  discriminator: Schema.optional(Schema.NullOr(Schema.String)),
});
const Webhook = Schema.Struct({
  id: Schema.String,
  application_id: Schema.optional(Schema.NullOr(Schema.String)),
  token: Schema.optional(Schema.NullOr(Schema.String)),
  type: Schema.Number,
});
const ErrorBody = Schema.Struct({
  code: Schema.optional(Schema.Number),
  retry_after: Schema.optional(Schema.Number),
  global: Schema.optional(Schema.Boolean),
});
const decodeError = Schema.decodeUnknownOption(ErrorBody);
const filename = "message.md";
const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
export const isFailure = Schema.is(DiscordFailure);
export const permanent = (error: unknown) =>
  isFailure(error) &&
  error.status >= 400 &&
  error.status < 500 &&
  error.status !== 401 &&
  error.status !== 403 &&
  error.status !== 408 &&
  error.code !== 10003;
export const backoff = (attempt: number) =>
  Random.nextBetween(0.5, 1).pipe(
    Effect.flatMap((jitter) =>
      Effect.sleep(Math.min(300000, 1000 * 2 ** Math.min(9, attempt)) * jitter),
    ),
  );
type Options = {
  method?: "GET" | "POST" | "PATCH";
  body?: unknown;
  file?: string;
  anonymous?: boolean;
  limit?: number;
};

export const makeClient = Effect.fn("DiscordClient.create")(function* (
  token: Redacted.Redacted<string>,
) {
  const http = yield* HttpClient.HttpClient;
  const sql = yield* SqlClient.SqlClient;
  const crypto = yield* Digest.Digest;
  const endpoints = yield* Endpoints;
  const limits = new Map<string, number>();
  let globalReset = 0;
  const request = Effect.fnUntraced(
    function* <A>(
      operation: string,
      path: string,
      schema: Schema.Decoder<A>,
      options: Options = {},
    ) {
      const failure = (status = 0, code = 0) => new DiscordFailure({ operation, status, code });
      const download = options.limit !== undefined;
      const url = download ? path : endpoints.rest + path;
      const route = operation + ":" + (download ? "cdn" : path.split("/")[2]);
      const req = Request.make(options.method ?? "GET")(url, {
        headers: options.anonymous ? {} : { Authorization: "Bot " + Redacted.value(token) },
      });
      const form = new FormData();
      if (options.file !== undefined) {
        form.set("payload_json", encode(options.body));
        form.set("files[0]", new Blob([options.file], { type: "text/markdown" }), filename);
      }
      const prepared =
        options.file !== undefined
          ? Request.bodyFormData(req, form)
          : options.body === undefined
            ? req
            : Request.bodyJsonUnsafe(req, options.body);
      for (;;) {
        const wait =
          Math.max(globalReset, limits.get(route) ?? 0) - (yield* Clock.currentTimeMillis);
        if (wait > 0) yield* Effect.sleep(wait);
        const response = yield* http.execute(prepared).pipe(Effect.mapError(() => failure()));
        const now = yield* Clock.currentTimeMillis;
        if (response.headers["x-ratelimit-remaining"] === "0") {
          limits.set(route, now + 1000 * Number(response.headers["x-ratelimit-reset-after"] ?? 1));
        }
        if (response.status < 200 || response.status >= 300) {
          const parsed = decodeError(yield* response.json.pipe(Effect.orElseSucceed(() => null)));
          const error = parsed._tag === "Some" ? parsed.value : undefined;
          if (response.status === 429) {
            const reset =
              now + 1000 * (error?.retry_after ?? Number(response.headers["retry-after"] ?? 1));
            limits.set(route, reset);
            if (error?.global) globalReset = reset;
            continue;
          }
          return yield* failure(response.status, error?.code);
        }
        let result: unknown;
        if (options.limit !== undefined) {
          const chunks: Uint8Array[] = [];
          let bytes = 0;
          const limit = options.limit;
          yield* Stream.runForEach(response.stream, (chunk) => {
            bytes += chunk.length;
            if (bytes > limit) return Effect.fail(failure(413));
            chunks.push(chunk);
            return Effect.void;
          }).pipe(Effect.mapError((e) => (isFailure(e) ? e : failure())));
          result = Buffer.concat(chunks);
        } else if (response.status !== 204) {
          result = yield* response.json.pipe(Effect.mapError(() => failure()));
        }
        return yield* Schema.decodeUnknownEffect(schema)(result).pipe(
          Effect.mapError(() => failure()),
        );
      }
    },
    (effect, operation) =>
      effect.pipe(
        Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
        Effect.timeoutOrElse({
          duration: "45 seconds",
          orElse: () => Effect.fail(new DiscordFailure({ operation, status: 0, code: 0 })),
        }),
        Effect.withTracerEnabled(false),
      ),
  );
  const me = () => request("identity", "/users/@me", User);
  const download = Effect.fn("DiscordClient.download")(function* (url: string, limit: number) {
    const parsed = URL.parse(url);
    if (
      !parsed ||
      parsed.username ||
      parsed.password ||
      !endpoints.attachmentOrigins.includes(parsed.origin)
    )
      return yield* new DiscordFailure({ operation: "download", status: 400, code: 0 });
    return yield* request("download", url, Schema.Uint8Array, { anonymous: true, limit });
  });
  const hooks = new Map<string, { path: string; avatar: string | null }>();
  const hookLock = yield* Semaphore.make(1);
  const ownedHook = Effect.fn("DiscordClient.ownedHook")(function* (
    channel: string,
    application: string,
  ) {
    const list = yield* request(
      "listHooks",
      "/channels/" + channel + "/webhooks",
      Schema.Array(Webhook),
    );
    return list.find((h) => h.application_id === application && h.type === 1 && h.token);
  });
  const syncAvatar = Effect.fn("DiscordClient.syncAvatar")(function* (
    channel: string,
    webhook: string,
    avatar: string | null,
    created: boolean,
  ) {
    const digest = Hex.encode(
      yield* crypto.digest(Digest.sha256, new TextEncoder().encode(avatar ?? "")),
    );
    if (
      !created &&
      (yield* sql`SELECT 1 FROM discord_webhook_avatars WHERE channel=${channel} AND webhook=${webhook} AND digest=${digest}`)
        .length
    )
      return;
    if (!created || avatar !== null) {
      yield* request("avatar", "/webhooks/" + webhook, Webhook, {
        method: "PATCH",
        body: { avatar },
      });
    }
    yield* sql`INSERT OR REPLACE INTO discord_webhook_avatars VALUES(${channel},${webhook},${digest})`;
  });
  const webhook = Effect.fn("DiscordClient.webhook")(function* (
    channel: string,
    application: string,
    avatar: string | null,
  ) {
    const cached = hooks.get(channel);
    if (cached && cached.avatar === avatar) return cached.path;
    const url = "/channels/" + channel + "/webhooks";
    const owned = yield* ownedHook(channel, application);
    const hook =
      owned ??
      (yield* request("createHook", url, Webhook, {
        method: "POST",
        body: { name: "T3 Code" },
      }));
    if (!hook.token)
      return yield* new DiscordFailure({ operation: "webhook", status: 403, code: 0 });
    yield* syncAvatar(channel, hook.id, avatar, owned === undefined).pipe(Effect.ignore);
    const path = "/webhooks/" + hook.id + "/" + hook.token;
    hooks.set(channel, { path, avatar });
    return path;
  }, hookLock.withPermits(1));
  const post = Effect.fn("DiscordClient.post")(function* (
    link: { channel: string; application: string; avatar: string | null },
    body: object,
    file?: string,
    edit?: string,
  ) {
    for (let attempt = 0; ; attempt++) {
      const path = yield* webhook(link.channel, link.application, link.avatar);
      const result = yield* request(
        edit ? "edit" : "post",
        path +
          (edit
            ? "/messages/" + edit + "?with_components=true"
            : "?wait=true&with_components=true"),
        Schema.Struct({ id: Schema.String }),
        {
          method: edit ? "PATCH" : "POST",
          anonymous: true,
          body: {
            allowed_mentions: { parse: [] },
            ...body,
            ...(file === undefined ? {} : { attachments: [{ id: 0, filename }] }),
          },
          ...(file === undefined ? {} : { file }),
        },
      ).pipe(Effect.result);
      if (result._tag === "Success") return result.success.id;
      if (result.failure.code !== 10015 || attempt > 0) return yield* result.failure;
      hooks.delete(link.channel);
    }
  });
  const disconnect = Effect.fn("DiscordClient.disconnect")(function* (
    channel: string,
    cards: readonly { message: string }[],
  ) {
    if (!cards.length) return;
    let path = hooks.get(channel)?.path;
    if (!path) {
      const hook = yield* ownedHook(channel, (yield* me()).id);
      if (!hook?.token) return;
      path = "/webhooks/" + hook.id + "/" + hook.token;
    }
    for (const card of cards) {
      yield* request(
        "edit",
        path + "/messages/" + card.message + "?with_components=true",
        Schema.Unknown,
        {
          method: "PATCH",
          anonymous: true,
          body: {
            content: "Disconnected",
            components: [],
            attachments: [],
            allowed_mentions: { parse: [] },
          },
        },
      ).pipe(Effect.ignore);
    }
  });
  return { request, me, download, post, webhook, disconnect, token, endpoints };
});
export type Client = Effect.Success<ReturnType<typeof makeClient>>;
