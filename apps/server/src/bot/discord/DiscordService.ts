import {
  DiscordError,
  type DiscordChannel,
  type DiscordConfigure,
  type DiscordStatus,
} from "@t3tools/contracts/botDiscord";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as SecretStore from "../../auth/ServerSecretStore.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as Settings from "../../serverSettings.ts";
import { forkParked } from "../../serverActivation.ts";
import { makeBridge } from "./Bridge.ts";
import { backoff, makeClient } from "./DiscordClient.ts";
import { typingEvent } from "./Typing.ts";
import { runGateway } from "./Gateway.ts";
import { makeStore, type Channel } from "./Store.ts";

export class DiscordService extends Context.Service<
  DiscordService,
  {
    readonly subscribe: Stream.Stream<DiscordStatus>;
    readonly configure: (input: DiscordConfigure) => Effect.Effect<void, DiscordError>;
    readonly setChannel: (input: DiscordChannel) => Effect.Effect<void, DiscordError>;
  }
>()("t3/bot/discord/DiscordService") {}

const secretName = "discord-bot-token";
const initial: DiscordStatus = {
  enabled: false,
  hasToken: false,
  allowedUserId: null,
  botName: null,
  applicationId: null,
  connection: "off",
  reason: null,
  links: [],
};
const validId = (id: string) => /^[1-9]\d{0,19}$/.test(id) && BigInt(id) <= 18446744073709551615n;
function validAvatar(url: string) {
  const prefix = "data:image/png;base64,";
  if (url.length > 350000 || !url.startsWith(prefix)) return false;
  const bytes = Buffer.from(url.slice(prefix.length), "base64");
  return (
    bytes.length <= 262144 &&
    bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" &&
    prefix + bytes.toString("base64") === url
  );
}
const workspace = (settings: ServerSettings, channel: Channel) =>
  settings.projectSettingsOverrides[channel.project]?.botWorkspace;
const resident = (settings: ServerSettings, channel: Channel) =>
  workspace(settings, channel)?.bots.find((b) => b.id === channel.bot);

const make = Effect.gen(function* () {
  const store = yield* makeStore.pipe(Effect.orDie);
  const { sql } = store;
  const settings = yield* Settings.ServerSettingsService;
  const secrets = yield* SecretStore.ServerSecretStore;
  const engine = yield* Orchestrator.OrchestratorV2;
  const status = yield* SubscriptionRef.make<DiscordStatus>(initial);
  const writes = yield* Semaphore.make(1);
  const root = yield* Effect.scope;
  let session = yield* Scope.fork(root);
  const identify = { next: 0 };
  const bridges = new Map<ThreadId, Effect.Success<ReturnType<typeof makeBridge>>>();
  const update = (patch: Partial<DiscordStatus>) =>
    SubscriptionRef.update(status, (current) => ({ ...current, ...patch }));

  let previous: ServerSettings | undefined;
  let configured: readonly Channel[] = [];
  const reconcile = Effect.fn("DiscordService.reconcile")(function* (
    current: ServerSettings,
    force: boolean,
  ) {
    const before = previous;
    if (
      !force &&
      before &&
      configured.every(
        (c) =>
          workspace(before, c)?.enabled === workspace(current, c)?.enabled &&
          resident(before, c)?.threadId === resident(current, c)?.threadId &&
          resident(before, c)?.name === resident(current, c)?.name,
      )
    ) {
      previous = current;
      return;
    }
    const config = yield* store.settings;
    const token = Option.getOrNull(yield* secrets.get(secretName));
    const client = token && (yield* makeClient(Redacted.make(new TextDecoder().decode(token))));
    const saved = yield* store.channels;
    const channels = saved.filter((c) => resident(current, c));
    const enabled = !!config.enabled;
    const user = config.user;
    const active = enabled && token !== null && user !== null;
    const desired = active ? channels.filter((c) => workspace(current, c)?.enabled) : [];
    yield* Scope.close(session, Exit.void);
    session = yield* Scope.fork(root);
    for (const row of yield* store.links) {
      if (
        desired.some(
          (c) =>
            c.channel === row.channel &&
            resident(current, c)?.threadId === row.thread &&
            c.bot === row.bot &&
            c.project === row.project,
        )
      )
        continue;
      const previousClient = bridges.get(row.thread)?.client ?? client;
      if (previousClient) {
        const open = yield* store.cards(row.thread);
        yield* previousClient
          .disconnect(row.channel, open)
          .pipe(Effect.timeout("2 seconds"), Effect.ignore);
      }
      yield* store.unlink(row.thread);
    }
    previous = current;
    configured = saved;
    bridges.clear();
    yield* SubscriptionRef.set(status, {
      ...initial,
      enabled,
      allowedUserId: user,
      hasToken: token !== null,
      connection: !enabled ? "off" : active ? "connecting" : "error",
      reason: !enabled ? null : !token ? "token_missing" : !user ? "user_missing" : null,
      links: channels.map((c) => ({
        projectId: c.project,
        botId: c.bot,
        channelId: c.channel,
        state: "ok" as const,
      })),
    });
    if (!client) return;
    const scope = session;
    const connect = Effect.gen(function* () {
      for (let attempt = 0; ; attempt++) {
        const identity = yield* Effect.result(client.me());
        if (identity._tag === "Failure") {
          const code = identity.failure.status;
          yield* update({
            connection: enabled ? "error" : "off",
            reason: code === 401 ? "invalid_token" : "unreachable",
          });
          if (code === 401) return;
          yield* code === 403 ? Effect.sleep("5 minutes") : backoff(attempt);
          continue;
        }
        const application = identity.success.id;
        yield* update({ applicationId: application, botName: identity.success.username });
        if (!active || !user) return;
        for (const c of desired) {
          const bot = resident(current, c)!;
          const bridge = yield* makeBridge(
            store,
            client,
            { ...c, thread: bot.threadId, name: bot.name, application, user },
            status,
          );
          bridges.set(bot.threadId, bridge);
        }
        return yield* runGateway(client, identify, update, (type, data) =>
          Effect.forEach(bridges.values(), (bridge) => bridge.dispatch(type, data), {
            discard: true,
          }),
        );
      }
    });
    yield* Effect.forkIn(connect.pipe(Effect.provideService(Scope.Scope, scope)), scope);
  });
  const context = yield* Effect.context<Effect.Services<ReturnType<typeof reconcile>>>();
  const reload = Effect.fn("DiscordService.reload")(function* (
    snapshot: ServerSettings | undefined,
  ) {
    const current = snapshot ?? (yield* settings.getSettings);
    yield* reconcile(current, snapshot === undefined);
  }, Effect.provideContext(context));
  const recover = Effect.fn("DiscordService.recover")(function* (snapshot?: ServerSettings) {
    for (let attempt = 0; ; attempt++) {
      if ((yield* Effect.result(writes.withPermits(1)(reload(snapshot))))._tag === "Success")
        return;
      yield* update({ connection: "error", reason: "unreachable" });
      yield* backoff(attempt);
    }
  });
  const changes = yield* settings.subscribeChanges;
  yield* forkParked(
    Effect.gen(function* () {
      yield* Effect.forkScoped(
        Effect.forever(
          Effect.gen(function* () {
            yield* engine.streamReactorEvents("withTurnItems").pipe(
              Stream.runForEach((event) => {
                if (bridges.size === 0) return Effect.void;
                if (typingEvent(event)) {
                  for (const bridge of bridges.values()) bridge.typing(event);
                }
                if (
                  event.type === "run.created" ||
                  event.type === "thread.metadata-updated" ||
                  event.type === "thread.settled" ||
                  event.type === "thread.unsettled" ||
                  event.type === "thread.archived" ||
                  event.type === "thread.unarchived" ||
                  event.type === "run.updated" ||
                  event.type === "runtime-request.updated" ||
                  (event.type === "turn-item.updated" &&
                    (event.payload.type === "error" ||
                      event.payload.type === "run_interrupt_request" ||
                      event.payload.type === "user_message" ||
                      event.payload.type === "user_input_request" ||
                      event.payload.type === "approval_request"))
                )
                  bridges.get(event.threadId)?.wake();
                return Effect.void;
              }),
              Effect.ignore,
            );
            yield* Effect.sleep("1 second");
            for (const bridge of bridges.values()) {
              bridge.wake();
              bridge.typing();
            }
          }),
        ),
        { startImmediately: true },
      );
      yield* recover();
      yield* Stream.runForEach(changes, (changed) => {
        if (previous?.autoResumeLimitedThreads !== changed.autoResumeLimitedThreads) {
          for (const bridge of bridges.values()) bridge.wake();
        }
        return recover(changed);
      });
    }).pipe(Effect.scoped),
  );
  const configure = Effect.fn("DiscordService.configure")(
    function* (input: DiscordConfigure) {
      const { token, allowedUserId } = input;
      if (allowedUserId != null && !validId(allowedUserId))
        return yield* new DiscordError({ code: "invalid_id" });
      if (token === null) yield* secrets.remove(secretName);
      else if (token !== undefined) {
        const raw = Redacted.value(token);
        if (!/^[\x21-\x7e]{1,4096}$/.test(raw))
          return yield* new DiscordError({ code: "invalid_token" });
        const client = yield* makeClient(token);
        yield* client.me().pipe(
          Effect.mapError(
            (error) =>
              new DiscordError({
                code:
                  error.status === 401 || error.status === 403 ? "invalid_token" : "unreachable",
              }),
          ),
        );
        yield* secrets.set(secretName, new TextEncoder().encode(raw));
      }
      const config = yield* store.settings;
      yield* sql`UPDATE discord_settings SET enabled=${Number(input.enabled ?? config.enabled)},user=${allowedUserId === undefined ? config.user : allowedUserId} WHERE id=1`;
      yield* reload(undefined);
    },
    Effect.provideContext(context),
    writes.withPermits(1),
    Effect.mapError((e) => (e._tag === "DiscordError" ? e : new DiscordError({ code: "storage" }))),
  );
  const setChannel = Effect.fn("DiscordService.setChannel")(
    function* ({ projectId, botId, channelId, avatar }: DiscordChannel) {
      if (channelId !== null && !validId(channelId))
        return yield* new DiscordError({ code: "invalid_id" });
      if (avatar !== undefined && !validAvatar(avatar))
        return yield* new DiscordError({ code: "invalid_avatar" });
      const current = yield* settings.getSettings;
      if (
        !current.projectSettingsOverrides[projectId]?.botWorkspace?.bots.some((b) => b.id === botId)
      )
        return yield* new DiscordError({ code: "bot_not_found" });
      if (channelId === null)
        yield* sql`DELETE FROM discord_channels WHERE project=${projectId} AND bot=${botId}`;
      else {
        const channels = yield* store.channels;
        if (
          channels.some(
            (c) =>
              c.channel === channelId &&
              (c.project !== projectId || c.bot !== botId) &&
              workspace(current, c)?.enabled &&
              resident(current, c),
          )
        )
          return yield* new DiscordError({ code: "channel_in_use" });
        yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* sql`DELETE FROM discord_channels WHERE channel=${channelId} AND (project<>${projectId} OR bot<>${botId})`;
            yield* sql`INSERT INTO discord_channels VALUES(${projectId},${botId},${channelId},${avatar ?? null})
       ON CONFLICT(project,bot) DO UPDATE SET channel=excluded.channel,avatar=coalesce(excluded.avatar,avatar)`;
          }),
        );
      }
      yield* reload(undefined);
    },
    writes.withPermits(1),
    Effect.mapError((e) => (e._tag === "DiscordError" ? e : new DiscordError({ code: "storage" }))),
  );
  return DiscordService.of({ configure, setChannel, subscribe: SubscriptionRef.changes(status) });
});
export const layer = Layer.effect(DiscordService, make);
