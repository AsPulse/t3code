import { presentThreadShell } from "../../../../../packages/client-runtime/src/state/models.ts";
import { resolveThreadListStatus } from "../../../../../packages/client-runtime/src/state/threadStatus.ts";
import { pendingSubagentRequestsByThread } from "../../../../../packages/client-runtime/src/state/threadShell.ts";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as TestClock from "effect/testing/TestClock";
import * as Projection from "../../orchestration-v2/ProjectionStore.ts";
import * as Outbox from "../../orchestration-v2/EffectOutbox.ts";
import * as Settings from "../../serverSettings.ts";
import { working } from "./Typing.ts";
import {
  makeRun,
  makeDynamicToolItem,
  runEvent,
  makeTurnItem,
  makeMessage,
  messageUpdatedEvent,
  turnItemUpdatedEvent,
} from "../../../testkit/PersistenceFixtures.ts";
import * as Tracer from "effect/Tracer";
import * as Logger from "effect/Logger";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  ThreadId,
  EventId,
  MessageId,
  RunId,
  RuntimeRequestId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { DiscordConfigure } from "@t3tools/contracts/botDiscord";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Request from "effect/http/HttpClientRequest";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { startDiscordServer } from "../../../testkit/DiscordServer.ts";
import * as FileSystem from "effect/FileSystem";
import * as ServerConfig from "../../config.ts";
import * as Threads from "../../orchestration-v2/ThreadManagementService.ts";
import * as Sink from "../../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as DocumentText from "../../provider/DocumentText.ts";
import * as Registry from "../BotRegistryService.ts";
import { withAdapter, projectId, modelSelection } from "../BotRegistryService.testkit.ts";
import { makeStore } from "./Store.ts";
import { classifyFailure } from "./Failures.ts";
import { Endpoints } from "./DiscordClient.ts";
import * as Discord from "./DiscordService.ts";

import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as Fiber from "effect/Fiber";
import * as Adapters from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as Worker from "../../orchestration-v2/EffectWorker.ts";
import { CodexProviderCapabilities } from "../../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import { makeScriptedProviderAdapter } from "../../../testkit/McpToolkitSupport.ts";
const layer = withAdapter(
  Adapters.layerSingle(
    makeScriptedProviderAdapter({
      ...modelSelection,
      driver: ProviderDriverKind.make("codex"),
      cwd: process.cwd(),
      capabilities: CodexProviderCapabilities,
      turns: [],
    }),
  ),
);
const user = "123456789012345678";
const channel = "223456789012345678";
const configure = { enabled: true, allowedUserId: user, token: Redacted.make("test-token") };
const serviceLayer = Discord.layer.pipe(
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(DocumentText.layer),
);
const fixture = Effect.gen(function* () {
  const server = yield* Effect.acquireRelease(
    Effect.promise(() => startDiscordServer()),
    (s) => Effect.promise(s.close),
  );
  const bots = yield* Registry.BotRegistryService;
  yield* bots.setWorkspace({ projectId, enabled: true });
  const bot = (yield* bots.upsert({ projectId, name: "Build" })).bots[0]!;
  const { threadId } = bot;
  const engine = yield* Orchestrator.OrchestratorV2;
  const sink = yield* Sink.EventSinkV2;
  const send = (text: string, queue = false) =>
    engine.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(text.slice(0, 50)),
      messageId: MessageId.make(text.slice(0, 50)),
      threadId,
      text,
      attachments: [],
      createdBy: "user",
      creationSource: "web",
      ...(queue
        ? { dispatchMode: { type: "queue_after_active" as const } }
        : {
            dispatchMode: { type: "start_immediately" as const },
            deliveryIntent: "auto" as const,
          }),
    });
  const next = (kind: string, match?: (data: Record<string, unknown>) => boolean) =>
    Effect.promise(() => server.next(kind, match));
  const emit = (content: string, props: Record<string, unknown> = {}) =>
    server.emit("MESSAGE_CREATE", {
      author: { id: user },
      channel_id: channel,
      content,
      type: 0,
      attachments: [],
      ...props,
    });
  const start = Effect.gen(function* () {
    const discord = yield* Discord.DiscordService;
    yield* discord.setChannel({ projectId, botId: bot.id, channelId: channel });
    yield* discord.configure(configure);
    yield* discord.subscribe.pipe(
      Stream.filter((s) => s.connection === "connected"),
      Stream.runHead,
    );
    yield* next("history");
    return discord;
  });
  const control = (path: string, body: string) =>
    HttpClient.execute(Request.bodyText(Request.post(server.endpoints.rest + path), body)).pipe(
      Effect.provide(FetchHttpClient.layer),
    );
  const running = Effect.gen(function* () {
    const started = yield* engine.streamDomainEvents.pipe(
      Stream.filter((e) => e.type === "provider-turn.updated" && e.payload.status === "running"),
      Stream.take(1),
      Stream.runDrain,
      Effect.forkScoped({ startImmediately: true }),
    );
    yield* send("before");
    yield* (yield* Worker.OrchestrationEffectWorkerV2).drain();
    yield* Fiber.join(started);
    const run = (yield* engine.getThreadProjection(threadId)).runs[0]!;
    const projection = yield* engine.getThreadProjection(threadId);
    return { run, session: projection.providerSessions[0]!, turn: projection.providerTurns[0]! };
  });
  return { server, engine, sink, send, threadId, bot, next, emit, start, control, running, bots };
});

it.live(
  "mirrors a steer, accepts only the configured author and claims uploads once across reconnects",
  () =>
    Effect.gen(function* () {
      const { server, engine, send, running, threadId, next, emit, start, control } =
        yield* fixture;
      const { run } = yield* running;
      emit("before");
      yield* Effect.gen(function* () {
        const discord = yield* start;
        const bad = yield* discord
          .configure({ token: Redacted.make("rejected-token") })
          .pipe(Effect.flip);
        expect(bad.code).toBe("invalid_token");
        expect(String(bad)).not.toContain("rejected-token");
        const status = yield* discord.subscribe.pipe(Stream.runHead);
        expect(JSON.stringify(status)).not.toContain("test-token");
        yield* control("/fail", '{"route":"/webhooks/","status":429}');
        const steer = yield* send("redirect");
        expect(
          steer.storedEvents.map(({ event }) =>
            event.type === "turn-item.updated" ? event.payload : event.type,
          ),
        ).toContainEqual(
          expect.objectContaining({ type: "user_message", inputIntent: "steer", runId: run.id }),
        );
        expect(yield* next("post")).toMatchObject({
          content: "redirect",
          username: "Example user",
          flags: 4096,
          allowed_mentions: { parse: [] },
        });
        emit("other", { author: { id: "7" } });
        emit("webhook", { webhook_id: "8" });
        emit("bot", { author: { id: user, bot: true } });
        const file = {
          filename: "x.png",
          content_type: "image/png",
          size: 5,
          url: server.endpoints.rest + "/attachments/image",
        };
        emit("oversize", { attachments: [{ ...file, size: 52428801 }] });
        emit("origin", { attachments: [{ ...file, url: "https://example.com/x.png" }] });
        emit("length", { attachments: [{ ...file, size: 1 }] });
        emit("accepted", {
          author: { id: user, bot: null },
          webhook_id: null,
          attachments: [
            file,
            { ...file, filename: "x.md", content_type: null },
            { ...file, filename: "chart", content_type: "image/svg+xml" },
          ],
        });
        emit("/logout");
        yield* next("post", (m) => m.content === "Sign out from T3 Code instead.");
        expect(
          server.events.filter((e) => e.kind === "download").map((e) => e.data.authorized),
        ).toEqual([false, false, false, false]);
        yield* control("/gateway", '{"op":7,"d":null}');
        expect(yield* next("resume")).toMatchObject({ seq: expect.any(Number) });
        yield* next("history");
        yield* control("/gateway", '{"op":9,"d":false}');
        expect(yield* next("identify")).toMatchObject({ intents: (1 << 9) | (1 << 15) });
        yield* next("history");
        const messages = (yield* engine.getThreadProjection(threadId)).messages;
        expect(messages.map((m) => m.text)).toEqual(["before", "redirect", "accepted"]);
        expect(messages.find((m) => m.text === "accepted")?.attachments.map((a) => a.name)).toEqual(
          ["x.png", "x.md", "chart.svg"],
        );
        expect(server.events.filter((e) => e.kind === "post")).toHaveLength(5);
      }).pipe(Effect.provide(serviceLayer), Effect.provideService(Endpoints, server.endpoints));
    }).pipe(Effect.scoped, Effect.provide(layer)),
);
const decode = Schema.decodeUnknownSync(DiscordConfigure);
const decodeModal = Schema.decodeUnknownEffect(Schema.Struct({ custom_id: Schema.String }));
const components = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({ components: Schema.Array(Schema.Struct({ custom_id: Schema.String })) }),
  ),
);
it.live("restricts controls to the configured account and resolves each card once", () =>
  Effect.gen(function* () {
    const { server, engine, threadId, next, emit, start, running, sink, control } = yield* fixture;
    const threads = yield* Threads.ThreadManagementService;
    const { run, session, turn } = yield* running;
    const spans: Tracer.NativeSpan[] = [];
    const logs: unknown[] = [];
    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options);
        spans.push(span);
        return span;
      },
    });
    const submit = Effect.fn("test.submit")(function* (
      id: string,
      approval = false,
      message = false,
    ) {
      const now = yield* DateTime.now;
      const requestId = RuntimeRequestId.make(id);
      const base = {
        runId: run.id,
        providerThreadId: turn.providerThreadId,
        providerTurnId: turn.id,
        nodeId: run.rootNodeId!,
        requestId,
      };
      const itemId = TurnItemId.make("item:" + id);
      const item = approval
        ? makeTurnItem(threadId, itemId, now, {
            ...base,
            type: "approval_request",
            requestKind: "command",
            prompt: "Proceed?",
            options: [
              { label: "Approve", decision: "accept" },
              { label: "Remember", decision: "acceptAlways", scope: "project" },
            ],
          })
        : makeTurnItem(threadId, itemId, now, {
            ...base,
            type: "user_input_request",
            questions: [
              {
                id: "a",
                header: "First",
                question: "Which?",
                options: [{ label: "First", description: "One", value: "1" }],
                allowCustomAnswer: false,
                required: !message,
              },
              {
                id: "b",
                header: "Next",
                question: message ? "Why?".repeat(600) : "Why?",
                options: [],
                required: !message,
              },
            ],
          });
      yield* sink.write({
        events: [
          {
            id: EventId.make("request:" + id),
            type: "runtime-request.updated",
            threadId,
            runId: run.id,
            occurredAt: now,
            payload: {
              id: requestId,
              nodeId: run.rootNodeId!,
              providerTurnId: turn.id,
              nativeRequestRef: null,
              kind: approval ? "command" : "user_input",
              status: "pending",
              responseCapability: message
                ? { type: "message" }
                : {
                    type: "live",
                    providerSessionId: session.id,
                    supportsFeedback: true,
                  },
              createdAt: now,
              resolvedAt: null,
            },
          },
        ],
      });
      return Effect.gen(function* () {
        yield* sink.write({ events: [turnItemUpdatedEvent("event:" + id, item)] });
        const post = yield* next("post");
        expect(post.allowed_mentions).toEqual({ parse: [], users: [user] });
        const buttons = components(post.components)[0]!.components;
        expect(buttons).toHaveLength(message ? 2 : 1);
        return {
          custom_id: buttons[0]!.custom_id,
          requestId,
          skip: buttons.find((b) => b.custom_id.endsWith(":skip")),
        };
      });
    });
    const request = Effect.fn("test.request")(function* (
      id: string,
      approval = false,
      message = false,
    ) {
      const display = yield* submit(id, approval, message);
      return yield* display;
    });
    const click = (custom_id: string, id = user) =>
      server.emit("INTERACTION_CREATE", {
        type: 3,
        token: "test-interaction-token",
        channel_id: channel,
        member: { user: { id } },
        data: { custom_id },
      });
    yield* Effect.gen(function* () {
      const service = yield* start;
      const states = service.subscribe.pipe(Stream.map((s) => s.links[0]?.state));
      const currentState = states.pipe(Stream.runHead, Effect.map(Option.getOrThrow));
      const failed = states.pipe(
        Stream.filter((state) => state === "delivery_failed"),
        Stream.runHead,
      );
      const delayed = yield* submit("approval", true);
      const question = yield* request("question");
      yield* control("/fail", '{"route":"/interactions/","status":400}');
      click(question.custom_id, "9");
      yield* next("failure");
      const approval = yield* delayed;
      expect(yield* currentState).toBe("ok");
      click(question.custom_id, "9");
      expect(yield* next("ack")).toMatchObject({ type: 4, data: { flags: 64 } });
      click(question.custom_id);
      expect(yield* next("ack")).toMatchObject({ type: 6 });
      expect((yield* next("edit")).content).toContain("Why?");
      click(question.custom_id);
      yield* next("ack");
      yield* control("/fail", '{"route":"/interactions/","status":400}');
      click(approval.custom_id);
      yield* failed;
      emit("because");
      expect(yield* next("edit")).toMatchObject({
        components: [],
        content: expect.stringContaining("Why?\n\nAnswered"),
        allowed_mentions: { parse: [] },
      });
      const modal = yield* request("modal", false, true);
      expect(yield* currentState).toBe("ok");
      click(modal.skip!.custom_id);
      const last = yield* next("edit");
      expect(last).toMatchObject({
        markdown: true,
        attachments: [{ id: 0, filename: "message.md" }],
      });
      const controls = components(last.components)[0]!.components;
      expect(controls).toHaveLength(1);
      const write = controls[0]!;
      click(write.custom_id);
      const ack = yield* next("ack");
      expect(ack.type).toEqual(9);
      const submission = yield* decodeModal(ack.data);
      server.emit("INTERACTION_CREATE", {
        type: 5,
        token: "test-interaction-token",
        channel_id: channel,
        user: { id: user },
        data: {
          custom_id: submission.custom_id,
          components: [{ component: { value: "from modal" } }],
        },
      });
      const completed = yield* next("edit");
      expect(completed).toMatchObject({ components: [], allowed_mentions: { parse: [] } });
      expect(completed.content).toMatch(/Why\?[\s\S]*Answered$/);
      expect(String(completed.content).length).toBeLessThanOrEqual(2000);

      emit("during approval");
      expect(yield* next("post")).toMatchObject({
        content: expect.stringContaining("queued"),
        flags: 4096,
        allowed_mentions: { parse: [] },
      });
      emit("/logout");
      yield* next("post", (m) => m.content === "Sign out from T3 Code instead.");
      expect(
        (yield* engine.getThreadProjection(threadId)).runtimeRequests.find(
          (r) => r.id === approval.requestId,
        )?.status,
      ).toBe("pending");
      click(approval.custom_id);
      expect(yield* next("edit")).toMatchObject({
        components: [],
        content: expect.stringMatching(/Proceed\?[\s\S]*Answered · accept$/),
      });
      const other = yield* request("elsewhere", true);
      yield* control("/fail", '{"route":"/interactions/","status":400}');
      click(other.custom_id);
      yield* failed;
      yield* engine.dispatch({
        type: "runtime-request.respond",
        commandId: CommandId.make("web"),
        requestId: other.requestId,
        threadId,
        decision: "decline",
        createdBy: "user",
        creationSource: "web",
      });
      expect(yield* next("edit")).toMatchObject({
        components: [],
        content: expect.stringMatching(/Proceed\?[\s\S]*Answered · decline$/),
      });
      const web = yield* request("web-question", false, true);
      expect(yield* currentState).toBe("ok");
      click(web.skip!.custom_id);
      yield* next("edit");
      emit("after question");
      expect(yield* next("edit")).toMatchObject({
        components: [],
        content: expect.stringMatching(/Why\?[\s\S]*Answered$/),
        allowed_mentions: { parse: [] },
      });
      const mirrored = [yield* next("post"), yield* next("post")];
      expect(mirrored.map((part) => part.content).join("")).toContain("from T3");
      expect(mirrored.map((part) => part.flags)).toEqual([4096, 4096]);
      const records = yield* engine.getThreadProjection(threadId);
      expect(
        records.messages
          .filter((m) => m.id.startsWith("discord:"))
          .map((m) => m.text)
          .toSorted(),
      ).toEqual(["after question", "during approval"]);
      expect(records.runtimeRequests.find((r) => r.id === question.requestId)?.answers).toEqual({
        a: "1",
        b: "because",
      });
      expect(records.runtimeRequests.find((r) => r.id === modal.requestId)?.answers).toEqual({
        b: "from modal",
      });
      expect(server.events.filter((e) => e.kind === "post")).toHaveLength(9);
    }).pipe(
      Effect.provide(serviceLayer.pipe(Layer.provide(Layer.succeed(Endpoints, server.endpoints)))),
      Effect.provideService(Threads.ThreadManagementService, {
        ...threads,
        dispatch: (command) => {
          if (command.type !== "runtime-request.respond" || command.requestId !== "web-question")
            return threads.dispatch(command);
          return engine
            .dispatch({
              type: "runtime-request.respond",
              commandId: CommandId.make("web:" + command.requestId),
              threadId,
              requestId: command.requestId,
              answers: { a: "1", b: "from T3" },
              createdBy: "user",
              creationSource: "web",
            })
            .pipe(Effect.andThen(threads.dispatch(command)));
        },
      }),
      Effect.withTracer(tracer),
      Effect.provide(Logger.layer([Logger.make((entry) => logs.push(entry.message))])),
    );
    expect(spans.length).toBeGreaterThan(0);
    const diagnostics = JSON.stringify([
      logs,
      spans.map((s) => [s.name, [...s.attributes], s.events]),
    ]);
    expect(diagnostics).not.toMatch(/test-(webhook-|interaction-)?token/);
    expect(() => decode({ token: "test-token", enabled: 1 })).toThrow(/boolean/);
    expect(() => decode({ token: { value: "test-token" } })).not.toThrow(/test-token/);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("recovers both directions after a restart and skips history on relinking", () =>
  Effect.gen(function* () {
    const { server, engine, threadId, next, emit, start, sink, send, bots, bot } = yield* fixture;
    const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provide(Layer.fresh(serviceLayer)),
        Effect.provideService(Endpoints, server.endpoints),
      );
    yield* provide(start);
    const store = yield* makeStore;
    const now = yield* DateTime.now;
    const old = DateTime.subtract(now, { hours: 25 });
    yield* store.sql`UPDATE discord_links SET since=${DateTime.formatIso(old)} WHERE thread=${threadId}`;
    const messageId = MessageId.make("late");
    const pending = makeTurnItem(threadId, TurnItemId.make("late"), old, {
      type: "user_message",
      inputIntent: "steer",
      status: "pending",
      completedAt: null,
      text: "late",
      messageId,
      attachments: [],
      createdBy: "user",
      creationSource: "web",
    });
    yield* sink.write({
      events: [
        messageUpdatedEvent(
          "late",
          makeMessage(threadId, messageId, old, { role: "user", text: "late" }),
        ),
        turnItemUpdatedEvent("pending", pending),
      ],
    });
    yield* send("while offline");
    for (let index = 0; index < 100; index++) emit("other", { author: { id: "7" } });
    emit("offline Discord");
    emit("/logout");
    yield* provide(
      Effect.gen(function* () {
        const service = yield* Discord.DiscordService;
        const posts = [yield* next("post"), yield* next("post")];
        expect(posts.map((m) => m.content).sort()).toEqual([
          "Sign out from T3 Code instead.",
          "while offline",
        ]);
        expect((yield* engine.getThreadProjection(threadId)).messages.map((m) => m.text)).toContain(
          "offline Discord",
        );
        const finish = Effect.fn("test.finish")(function* (
          ordinal: number,
          maintenance: boolean,
          text: string,
        ) {
          const now = yield* DateTime.now;
          const runId = RunId.make("run:" + ordinal);
          const run = makeRun(threadId, runId, now, { ordinal });
          const reply = (suffix: string, async: boolean) =>
            turnItemUpdatedEvent(
              "answer:" + ordinal + suffix,
              makeTurnItem(threadId, TurnItemId.make("item:" + ordinal + suffix), now, {
                type: "assistant_message",
                runId,
                messageId: MessageId.make("reply:" + ordinal + suffix),
                streaming: false,
                ordinal: ordinal * 100 + (async ? 1 : 0),
                text: async ? "interim" : text,
                ...(async ? { delivery: "async" as const } : {}),
              }),
            );
          yield* sink.write({
            events: [
              {
                id: EventId.make("wake:" + ordinal),
                type: "message.updated",
                threadId,
                runId,
                occurredAt: now,
                payload: makeMessage(threadId, run.userMessageId, now, {
                  runId,
                  role: "user",
                  text: "internal",
                  createdBy: "agent",
                  creationSource: "server",
                  ...(maintenance ? { maintenance: "bot_context_rotation" as const } : {}),
                }),
              },
              reply("a", false),
              reply("b", true),
              {
                id: EventId.make("finished:" + ordinal),
                type: "run.updated",
                threadId,
                runId,
                occurredAt: now,
                payload: run,
              },
            ],
          });
        });
        yield* sink.write({
          events: [
            turnItemUpdatedEvent("received", {
              ...pending,
              status: "completed",
              completedAt: now,
              updatedAt: now,
            }),
          ],
        });
        yield* finish(6, false, "after receipt");
        expect((yield* next("post")).content).toBe("late");
        expect((yield* next("post")).content).toBe("after receipt");
        yield* service.configure({ enabled: false });
        yield* send("paused");
        const paused = emit("paused");
        yield* service.configure({ enabled: true });
        yield* next("history", (data) => data.after === paused);
        yield* finish(10, true, "private summary");
        yield* finish(11, false, "wake result");
        expect(yield* next("post")).toEqual(
          expect.objectContaining({
            username: "Build",
            content: "wake result",
            allowed_mentions: { parse: [] },
          }),
        );
        yield* finish(12, false, "x".repeat(10000));
        expect(yield* next("post")).toMatchObject({ markdown: true });
        const replacement = (yield* bots.upsert({ projectId, name: "Second" })).bots.find(
          (b) => b.id !== bot.id,
        )!;
        yield* bots.delete({ projectId, botId: replacement.id });
        yield* bots.upsert({ projectId, botId: bot.id, threadId: replacement.threadId });
        expect(yield* next("baseline")).toMatchObject({ last_message_id: paused });
        yield* next("history", (data) => data.after === paused);
        emit("new thread");
        emit("/logout");
        yield* next("post", (m) => m.content === "Sign out from T3 Code instead.");
        expect(
          (yield* engine.getThreadProjection(replacement.threadId)).messages.map((m) => m.text),
        ).toEqual(["new thread"]);
        expect(server.events.filter((e) => e.kind === "post")).toHaveLength(7);
      }),
    );
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("resumes a partial delivery and continues past a rejected message", () =>
  Effect.gen(function* () {
    const { server, next, start, send, control, running } = yield* fixture;
    yield* running;
    const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provide(Layer.fresh(serviceLayer)),
        Effect.provideService(Endpoints, server.endpoints),
      );
    yield* provide(
      Effect.gen(function* () {
        const service = yield* start;
        yield* control("/fail", '{"route":"/webhooks/","status":403,"skip":1}');
        yield* send("a".repeat(1995) + "🦉finish");
        expect((yield* next("post")).content).toEqual("a".repeat(1995));
        yield* service.subscribe.pipe(
          Stream.filter((s) => s.links[0]?.state === "missing_permissions"),
          Stream.runHead,
        );
      }),
    );
    yield* provide(
      Effect.gen(function* () {
        const service = yield* Discord.DiscordService;
        expect((yield* next("post")).content).toEqual("🦉finish");
        yield* control("/fail", '{"route":"/webhooks/","status":400}');
        yield* send("rejected");
        yield* service.subscribe.pipe(
          Stream.filter((s) => s.links[0]?.state === "delivery_failed"),
          Stream.runHead,
        );
        yield* control("/fail", '{"route":"/webhooks/","status":404,"code":10015}');
        yield* send("next");
        expect((yield* next("post")).content).toEqual("next");
        expect(server.events.filter((e) => e.kind === "post")).toHaveLength(3);
      }),
    );
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("reports unreadable history and catches up after permission is restored", () =>
  Effect.gen(function* () {
    const { server, engine, threadId, emit, start, next } = yield* fixture;
    yield* Effect.gen(function* () {
      const service = yield* start;
      const state = (expected: string) =>
        service.subscribe.pipe(
          Stream.filter((s) => s.links[0]?.state === expected),
          Stream.runHead,
        );
      server.setHistoryVisible(false);
      emit("hidden");
      yield* state("missing_permissions");
      server.setHistoryVisible(true);
      emit("/logout");
      yield* next("post");
      yield* state("ok");
      expect((yield* engine.getThreadProjection(threadId)).messages.map((m) => m.text)).toEqual([
        "hidden",
      ]);
    }).pipe(Effect.provide(serviceLayer), Effect.provideService(Endpoints, server.endpoints));
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("skips a refused dispatch, retries a storage failure and removes pending uploads", () =>
  Effect.gen(function* () {
    const { server, engine, threadId, emit, start, next } = yield* fixture;
    const threads = yield* Threads.ThreadManagementService;
    const files = yield* FileSystem.FileSystem;
    const { attachmentsDir } = yield* ServerConfig.ServerConfig;
    let transient = true;
    yield* Effect.gen(function* () {
      yield* start;
      const attachments = [
        {
          filename: "note.txt",
          content_type: "text/plain",
          size: 5,
          url: server.endpoints.rest + "/attachments/image",
        },
      ];
      emit("refused", { attachments });
      emit("retry", { attachments });
      emit("/logout");
      expect((yield* next("post")).content).toContain("cannot accept");
      expect((yield* next("post")).content).toContain("Sign out");
      expect((yield* engine.getThreadProjection(threadId)).messages.map((m) => m.text)).toEqual([
        "retry",
      ]);
      expect(
        (yield* files.readDirectory(attachmentsDir)).filter((name) => name.startsWith("pending-")),
      ).toEqual([]);
      expect(server.events.filter((e) => e.kind === "download")).toHaveLength(3);
    }).pipe(
      Effect.provide(serviceLayer),
      Effect.provideService(Endpoints, server.endpoints),
      Effect.provideService(Threads.ThreadManagementService, {
        ...threads,
        dispatch: (command) => {
          if (command.type === "message.dispatch" && (command.text === "refused" || transient)) {
            const refused = command.text === "refused";
            if (!refused) transient = false;
            return Effect.fail(
              new Orchestrator.OrchestratorDispatchError({
                commandId: command.commandId,
                commandType: command.type,
                cause: refused ? "Thread is closed." : new Error("Storage unavailable"),
              }),
            );
          }
          return threads.dispatch(command);
        },
      }),
    );
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live(
  "delivers the edited queued message after the preceding reply and omits cancelled input",
  () =>
    Effect.gen(function* () {
      const { server, engine, threadId, send, start, next, running, sink } = yield* fixture;
      const { run } = yield* running;
      yield* Effect.gen(function* () {
        yield* start;
        yield* send("cancel this", true);
        const queued = (yield* engine.getThreadProjection(threadId)).runs.find(
          (r) => r.status === "queued",
        )!;
        yield* engine.dispatch({
          type: "queued-run.cancel",
          threadId,
          commandId: CommandId.make("cancel"),
          runId: queued.id,
        });

        yield* send("draft", true);
        const waiting = (yield* engine.getThreadProjection(threadId)).runs.find(
          (r) => r.status === "queued",
        )!;
        yield* engine.dispatch({
          type: "queued-run.edit",
          threadId,
          commandId: CommandId.make("edit"),
          runId: waiting.id,
          text: "edited",
        });
        const now = yield* DateTime.now;
        yield* sink.write({
          events: [
            turnItemUpdatedEvent(
              "reply",
              makeTurnItem(threadId, TurnItemId.make("reply"), now, {
                runId: run.id,
                type: "assistant_message",
                messageId: MessageId.make("reply"),
                text: "first reply",
                streaming: false,
              }),
            ),
            runEvent("done", "run.updated", { ...run, status: "completed", completedAt: now }, now),
          ],
        });
        expect((yield* next("post")).content).toBe("first reply");
        expect(yield* next("post")).toMatchObject({ content: "edited", flags: 4096 });
        expect((yield* engine.getThreadProjection(threadId)).turnItems).toContainEqual(
          expect.objectContaining({
            type: "user_message",
            inputIntent: "queued_turn",
            text: "edited",
          }),
        );
      }).pipe(Effect.provide(serviceLayer), Effect.provideService(Endpoints, server.endpoints));
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live.each(["accept", "decline", "cancel", "stop", "failure"] as const)(
  "queues an upload when approval appears during intake and handles %s",
  (decision) =>
    Effect.gen(function* () {
      const { server, engine, threadId, next, emit, start, running, sink, control } =
        yield* fixture;
      const { run, session, turn } = yield* running;
      const threads = yield* Threads.ThreadManagementService;
      const requestId = RuntimeRequestId.make("approval");
      const approve =
        decision === "stop" ? "accept" : decision === "failure" ? "decline" : decision;
      const ask = Effect.gen(function* () {
        const now = yield* DateTime.now;
        yield* sink.write({
          events: [
            {
              id: EventId.make("approval"),
              type: "runtime-request.updated",
              threadId,
              runId: run.id,
              occurredAt: now,
              payload: {
                id: requestId,
                nodeId: run.rootNodeId!,
                providerTurnId: turn.id,
                nativeRequestRef: null,
                kind: "command",
                status: "pending",
                responseCapability: {
                  type: "live",
                  providerSessionId: session.id,
                  supportsFeedback: true,
                },
                createdAt: now,
                resolvedAt: null,
              },
            },
            turnItemUpdatedEvent(
              "approval-item",
              makeTurnItem(threadId, TurnItemId.make("approval"), now, {
                type: "approval_request",
                runId: run.id,
                requestId,
                nodeId: run.rootNodeId!,
                providerTurnId: turn.id,
                providerThreadId: turn.providerThreadId,
                requestKind: "command",
                options: [{ label: approve, decision: approve }],
              }),
            ),
          ],
        });
      });
      yield* Effect.gen(function* () {
        yield* start;
        const id = emit("next", {
          attachments: [
            {
              filename: "file.txt",
              url: server.endpoints.rest + "/attachments/file",
              size: 5,
            },
          ],
        });
        const posts = [yield* next("post"), yield* next("post")];
        const card = posts.find((m) => m.components)!;
        expect(posts.find((m) => !m.components)).toMatchObject({
          flags: 4096,
          allowed_mentions: { parse: [] },
          content: expect.stringContaining("queued"),
        });
        const projection = yield* engine.getThreadProjection(threadId);
        expect(projection.runtimeRequests[0]).toMatchObject({ id: requestId, status: "pending" });
        const queued = projection.runs.find((r) => r.status === "queued")!;
        expect(queued.userMessageId).toBe("discord:" + id);
        expect(queued.explicitQueue).toBeUndefined();
        if (decision === "accept") {
          yield* control("/fail", '{"route":"/webhooks/","status":403}');
          emit("another message");
          yield* next("failure");
          const last = emit("/logout");
          yield* next("post", (m) => m.content === "Sign out from T3 Code instead.");
          yield* control("/gateway", '{"op":7,"d":null}');
          yield* next("history", (m) => m.after === last);
          const store = yield* makeStore;
          yield* store.sql`UPDATE discord_links SET inbound_after='0' WHERE thread=${threadId}`;
          yield* control("/gateway", '{"op":7,"d":null}');
          yield* next("resume");
          yield* next("post", (m) => m.content === "Sign out from T3 Code instead.");
          expect(server.events.filter((e) => e.kind === "download")).toHaveLength(1);
          expect(
            (yield* engine.getThreadProjection(threadId)).runs.filter((r) => r.status === "queued"),
          ).toHaveLength(2);
        }
        server.emit("INTERACTION_CREATE", {
          type: 3,
          token: "test-interaction-token",
          channel_id: channel,
          member: { user: { id: user } },
          data: { custom_id: components(card.components)[0]!.components[0]!.custom_id },
        });
        expect((yield* next("edit")).content).toContain("Answered · " + approve);
        const held = decision === "stop" || decision === "failure";
        const transition = yield* engine.streamDomainEvents.pipe(
          Stream.filter(
            (e) =>
              e.type === "run.updated" &&
              e.payload.id === queued.id &&
              (held ? e.payload.queueHeld === true : e.payload.status === "starting"),
          ),
          Stream.runHead,
          Effect.forkScoped({ startImmediately: true }),
        );
        if (decision === "stop")
          yield* engine.dispatch({
            type: "thread.stop",
            threadId,
            commandId: CommandId.make("stop"),
          });
        const now = yield* DateTime.now;
        const status =
          decision === "failure" ? "failed" : decision === "accept" ? "completed" : "interrupted";
        yield* sink.write({
          events: [
            ...(decision === "failure"
              ? [
                  turnItemUpdatedEvent(
                    "error",
                    makeTurnItem(threadId, TurnItemId.make("error"), now, {
                      type: "error",
                      runId: run.id,
                      nodeId: run.rootNodeId,
                      status: "failed",
                      failure: {
                        class: "provider_error",
                        message: "provider failed",
                        code: null,
                        retryable: null,
                      },
                    }),
                  ),
                ]
              : []),
            runEvent("ended", "run.updated", { ...run, status, completedAt: now }, now),
          ],
        });
        yield* Fiber.join(transition);
        if (held) {
          emit("resume");
          emit("/logout");
          yield* next("post", (m) => m.content === "Sign out from T3 Code instead.");
        }
        const after = yield* engine.getThreadProjection(threadId);
        expect(after.runs.find((r) => r.id === queued.id)?.queueHeld).not.toBe(true);
        if (!held)
          expect(after.turnItems).toContainEqual(
            expect.objectContaining({
              type: "user_message",
              inputIntent: "queued_turn",
              text: "next",
              runId: queued.id,
              attachments: [expect.objectContaining({ name: "file.txt" })],
            }),
          );
        if (decision !== "accept")
          expect(yield* classifyFailure(threadId, run.id, DateTime.formatIso(now))).toBe(
            decision === "failure" ? "pending" : "skip",
          );
        expect(after.messages.filter((m) => m.text === "next")).toHaveLength(1);
        expect(server.events.some((e) => e.kind === "post" && e.data.content === "next")).toBe(
          false,
        );
      }).pipe(
        Effect.provide(serviceLayer),
        Effect.provideService(Endpoints, server.endpoints),
        Effect.provideService(Threads.ThreadManagementService, {
          ...threads,
          dispatch: (command) =>
            command.type === "message.dispatch" && command.text === "next"
              ? ask.pipe(Effect.andThen(threads.dispatch(command)))
              : threads.dispatch(command),
        }),
      );
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("delivers failures once, retaining pending restarts across the history cutoff", () =>
  Effect.gen(function* () {
    const { server, start, threadId, next, sink, send } = yield* fixture;
    const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provide(Layer.fresh(serviceLayer)),
        Effect.provideService(Endpoints, server.endpoints),
      );
    yield* provide(start);
    const store = yield* makeStore;
    const outbox = yield* Outbox.EffectOutboxV2;
    const now = yield* DateTime.now;
    const old = DateTime.subtract(now, { hours: 25 });
    yield* store.sql`UPDATE discord_links SET since=${DateTime.formatIso(old)} WHERE thread=${threadId}`;
    const interrupted = makeRun(threadId, RunId.make("restart:1"), old, {
      status: "cancelled",
      completedAt: old,
    });
    yield* outbox.enqueue([
      {
        id: "effect:restart-continuation:" + interrupted.id,
        commandId: CommandId.make("restart"),
        threadId,
        request: { type: "provider-runtime.continue", sourceRunId: interrupted.id },
      },
    ]);
    const failed = makeRun(threadId, RunId.make("failed"), now, {
      status: "failed",
      completedAt: now,
      ordinal: 2,
    });
    const maintenance = makeRun(threadId, RunId.make("maintenance"), old, {
      status: "failed",
      completedAt: old,
      ordinal: 3,
    });
    const continued = makeRun(threadId, RunId.make("continued"), old, {
      status: "cancelled",
      completedAt: old,
      ordinal: 4,
    });
    const successor = makeRun(threadId, RunId.make("successor"), now, {
      ordinal: 5,
      restartContinuationOfRunId: continued.id,
    });
    const stopped = makeRun(threadId, RunId.make("forced"), now, {
      ordinal: 6,
      status: "interrupted",
      completedAt: now,
    });
    const secret = "sk-1234567890 abc.unmarked-credential @everyone";
    yield* sink.write({
      events: [
        ...[interrupted, failed, maintenance, continued, successor, stopped].map((r) =>
          runEvent("ended:" + r.id, "run.updated", r, r.completedAt!),
        ),
        turnItemUpdatedEvent(
          "force-stop",
          makeTurnItem(threadId, TurnItemId.make("force-stop"), now, {
            type: "run_interrupt_result",
            status: "interrupted",
            runId: stopped.id,
            message: Threads.FORCE_STOP_REASON,
          }),
        ),
        turnItemUpdatedEvent(
          "restart-result",
          makeTurnItem(threadId, TurnItemId.make("restart-result"), old, {
            type: "run_interrupt_result",
            status: "interrupted",
            runId: interrupted.id,
            message: "Server restarted",
          }),
        ),
        messageUpdatedEvent(
          "rotation",
          makeMessage(threadId, maintenance.userMessageId, old, {
            role: "user",
            runId: maintenance.id,
            maintenance: "bot_context_rotation",
          }),
        ),
        turnItemUpdatedEvent(
          "error",
          makeTurnItem(threadId, TurnItemId.make("error"), now, {
            type: "error",
            status: "failed",
            runId: failed.id,
            failure: { class: "transport_error", message: secret, code: null, retryable: null },
          }),
        ),
      ],
    });
    yield* provide(
      Effect.gen(function* () {
        yield* Discord.DiscordService;
        yield* next("history");
        yield* TestClock.adjust("4 seconds");
        expect(yield* classifyFailure(threadId, stopped.id, DateTime.formatIso(now))).toBe("skip");
        const post = yield* next("post");
        expect(post).toMatchObject({
          username: "Build",
          allowed_mentions: { parse: [] },
          content: expect.stringMatching(/failed.*connection/i),
        });
        expect(post.flags).toBeUndefined();
        expect(JSON.stringify(server.events)).not.toMatch(/sk-123|unmarked-credential|@everyone/);
        expect(
          yield* store.sql`SELECT done FROM discord_deliveries WHERE id=${"failure:" + interrupted.id + ":" + DateTime.formatIso(old)}`,
        ).toEqual([{ done: 0 }]);
        yield* outbox.cancelUnsettled({
          threadId,
          effectTypes: ["provider-runtime.continue"],
          reason: "No provider",
        });
        yield* TestClock.adjust("16 seconds");
        expect((yield* next("post")).content).toContain("stopped");
        yield* send("after stop");
        expect((yield* next("post")).content).toBe("after stop");
        expect(yield* classifyFailure(threadId, interrupted.id, DateTime.formatIso(old))).toBe(
          "skip",
        );
      }),
    );
    yield* provide(
      Effect.gen(function* () {
        yield* Discord.DiscordService;
        yield* next("history");
        const later = yield* DateTime.now;
        const last = makeRun(threadId, RunId.make("last"), later, { ordinal: 8 });
        yield* sink.write({
          events: [
            turnItemUpdatedEvent(
              "last-reply",
              makeTurnItem(threadId, TurnItemId.make("reply"), later, {
                type: "assistant_message",
                runId: last.id,
                messageId: MessageId.make("last-reply"),
                text: "done",
                streaming: false,
              }),
            ),
            runEvent("last", "run.updated", last, later),
          ],
        });
        yield* next("post", (m) => m.content === "done");
        expect(
          server.events.filter((e) => e.kind === "post" && e.data.username === "Build"),
        ).toHaveLength(3);
      }),
    );
  }).pipe(Effect.scoped, Effect.provide(layer.pipe(Layer.provideMerge(TestClock.layer())))),
);

it.live.each(["continuation", "replacement"] as const)(
  "waits for usage limit recovery until %s",
  (outcome) =>
    Effect.gen(function* () {
      const { engine, threadId, sink } = yield* fixture;
      const settings = yield* Settings.ServerSettingsService;
      const now = yield* DateTime.now;
      const ended = DateTime.subtract(now, { minutes: 1 });
      const resetAt = DateTime.formatIso(DateTime.add(now, { hours: 1 }));
      const run = makeRun(threadId, RunId.make("limited"), ended, {
        status: "failed",
        completedAt: ended,
        modelSelection,
      });
      yield* sink.write({
        events: [
          runEvent("failed", "run.updated", run, ended),
          turnItemUpdatedEvent(
            "limited",
            makeTurnItem(threadId, TurnItemId.make("limited"), ended, {
              type: "error",
              status: "failed",
              runId: run.id,
              failure: {
                class: "usage_limit",
                message: "limit",
                resetAt,
                code: null,
                retryable: null,
              },
            }),
          ),
        ],
      });
      const classify = () => classifyFailure(threadId, run.id, DateTime.formatIso(ended));
      yield* settings.updateSettings({ autoResumeLimitedThreads: true });
      expect(yield* classify()).toBe("pending");
      const thread = (yield* engine.getThreadProjection(threadId)).thread;
      const setRecovery = (autoResume: boolean, snoozedUntil: DateTime.Utc | null = null) =>
        sink.write({
          events: [
            {
              id: EventId.make(snoozedUntil ? "snoozed" : "recovery:" + autoResume),
              threadId,
              type: "thread.metadata-updated",
              occurredAt: now,
              payload: {
                ...thread,
                snoozedUntil,
                limitRecovery: { runId: run.id, autoResume, snooze: false, resetAt },
              },
            },
          ],
        });
      yield* setRecovery(true);
      yield* settings.updateSettings({ autoResumeLimitedThreads: false });
      expect(yield* classify()).toBe("pending");
      const notice = { text: expect.stringContaining("usage limit") };
      if (outcome === "continuation") {
        yield* setRecovery(false);
        expect(yield* classify()).toMatchObject(notice);
        yield* setRecovery(true, DateTime.add(now, { hours: 2 }));
        yield* TestClock.adjust("90 minutes");
        expect(yield* classify()).toBe("pending");
        yield* TestClock.adjust("31 minutes");
        expect(yield* classify()).toBe("pending");
        yield* TestClock.adjust("2 minutes");
        expect(yield* classify()).toMatchObject(notice);
        const resumedAt = yield* DateTime.now;
        yield* sink.write({
          events: [
            runEvent(
              "continued",
              "run.created",
              makeRun(threadId, RunId.make("resume"), resumedAt, {
                usageLimitContinuationOfRunId: run.id,
                ordinal: 2,
                status: "starting",
              }),
              resumedAt,
            ),
          ],
        });
        expect(yield* classify()).toBe("skip");
        return;
      }
      const queued = makeRun(threadId, RunId.make("queued"), now, {
        ordinal: 2,
        status: "queued",
      });
      const wake = makeRun(threadId, RunId.make("wake"), now, { ordinal: 3 });
      yield* sink.write({
        events: [
          runEvent("queued", "run.created", queued, now),
          messageUpdatedEvent(
            "queued-message",
            makeMessage(threadId, queued.userMessageId, now, {
              role: "user",
              runId: queued.id,
            }),
          ),
          runEvent("wake", "run.created", wake, now),
          messageUpdatedEvent(
            "wake-message",
            makeMessage(threadId, wake.userMessageId, now, {
              role: "user",
              runId: wake.id,
              createdBy: "agent",
              creationSource: "server",
            }),
          ),
        ],
      });
      expect(yield* classify()).toMatchObject(notice);
      yield* sink.write({
        events: [runEvent("started", "run.updated", { ...queued, status: "starting" }, now)],
      });
      expect(yield* classify()).toBe("skip");
      const failed = makeRun(threadId, RunId.make("plain"), ended, {
        ordinal: 4,
        status: "failed",
        completedAt: ended,
      });
      const retried = {
        ...failed,
        id: RunId.make("retried"),
        ordinal: 5,
        restartContinuationOfRunId: RunId.make("restarted"),
      };
      yield* sink.write({
        events: [failed, retried].map((r) => runEvent("end:" + r.id, "run.updated", r, ended)),
      });
      yield* TestClock.adjust("3 minutes");
      const at = DateTime.formatIso(ended);
      yield* (yield* Outbox.EffectOutboxV2).cancelUnsettled({
        threadId,
        effectTypes: ["provider-runtime.continue"],
        reason: "newer-run",
      });
      expect(yield* classifyFailure(threadId, retried.id, at)).toBe("skip");
      expect(yield* classifyFailure(threadId, failed.id, at)).toMatchObject({
        text: expect.stringContaining("failed"),
      });
    }).pipe(Effect.scoped, Effect.provide(layer.pipe(Layer.provideMerge(TestClock.layer())))),
);

it.live("matches Working in the thread list, excluding preparation and queued work", () =>
  Effect.gen(function* () {
    const { threadId, running } = yield* fixture;
    yield* running;
    const projections = yield* Projection.ProjectionStoreV2;
    const shell = (yield* projections.getThreadShell(threadId))!;
    const request = {
      id: RuntimeRequestId.make("request"),
      createdAt: yield* DateTime.now,
      kind: "command" as const,
    };
    const child = {
      ...shell,
      id: ThreadId.make("child"),
      creationSource: "web" as const,
      lineage: {
        ...shell.lineage,
        parentThreadId: threadId,
        relationshipToParent: "subagent" as const,
      },
      pendingRuntimeRequest: request,
    };
    const check = (
      patch: Partial<OrchestrationV2ThreadShell>,
      children: readonly OrchestrationV2ThreadShell[] = [],
    ) => {
      const parent = { ...shell, ...patch };
      const family = [parent, ...children];
      const pending = pendingSubagentRequestsByThread(family).get(threadId);
      const row = presentThreadShell(
        EnvironmentId.make("test"),
        parent,
        pending === "user_only_input" ? "user_input" : pending,
      );
      expect(working(parent, family)).toBe(resolveThreadListStatus(row) === "working");
    };
    check({});
    check({ pendingRuntimeRequest: request });
    check({ pendingRuntimeRequest: { ...request, kind: "user_input" } });
    check({ blockedOnThreadWait: true });
    check({ pendingBackgroundTasks: [{ kind: "command", taskId: "task", awaited: true }] });
    check({ pendingBackgroundTasks: [{ kind: "command", taskId: "task", needsUserAction: true }] });
    check({}, [child]);
    check({}, [
      { ...child, pendingRuntimeRequest: { ...request, kind: "user_input", userOnly: true } },
    ]);
    check({}, [{ ...child, pendingRuntimeRequest: { ...request, kind: "user_input" } }]);
    expect(working({ ...shell, activityRunStatus: null, status: "queued" }, [])).toBe(false);
    expect(working({ ...shell, activityRunStatus: "preparing" }, [])).toBe(false);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live(
  "refreshes typing only while working and interrupts rate limits without delaying messages",
  () =>
    Effect.gen(function* () {
      const { server, running, next, start, threadId, sink, control, emit, engine, send, bot } =
        yield* fixture;
      const { run } = yield* running;
      const typingCount = () => server.events.filter((e) => e.kind === "typing").length;
      yield* Effect.gen(function* () {
        const service = yield* start;
        yield* TestClock.adjust("1 second");
        expect(yield* next("typing")).toEqual({ channel });
        yield* TestClock.adjust("9 seconds");
        yield* next("typing");
        const now = yield* DateTime.now;
        const wait = makeDynamicToolItem(threadId, TurnItemId.make("wait"), now, {
          toolName: "t3_thread_wait",
          status: "running",
          runId: run.id,
          nodeId: run.rootNodeId,
        });
        yield* sink.write({ events: [turnItemUpdatedEvent("wait", wait)] });
        yield* TestClock.adjust("1 second");
        yield* send("while waiting");
        yield* next("post");
        yield* TestClock.adjust("12 seconds");
        expect(typingCount()).toBe(2);
        const route = "/channels/" + channel + "/typing";
        yield* control("/fail", JSON.stringify({ route, status: 403 }));
        yield* sink.write({
          events: [
            turnItemUpdatedEvent("resume", { ...wait, status: "completed", completedAt: now }),
          ],
        });
        yield* TestClock.adjust("1 second");
        expect(yield* next("failure")).toEqual({ status: 403 });
        yield* control("/fail", JSON.stringify({ route, status: 429, retry_after: 30 }));
        yield* TestClock.adjust("9 seconds");
        expect(yield* next("failure")).toEqual({ status: 429 });
        yield* send("from T3");
        expect((yield* next("post")).content).toBe("from T3");
        emit("from Discord");
        emit("/logout");
        yield* next("post");
        expect((yield* engine.getThreadProjection(threadId)).messages.map((m) => m.text)).toContain(
          "from Discord",
        );
        expect(Option.getOrThrow(yield* service.subscribe.pipe(Stream.runHead))).toMatchObject({
          connection: "connected",
          links: [{ state: "ok" }],
        });
        const end = yield* DateTime.now;
        yield* sink.write({
          events: [
            turnItemUpdatedEvent(
              "ended-reply",
              makeTurnItem(threadId, TurnItemId.make("ended-reply"), end, {
                type: "assistant_message",
                runId: run.id,
                messageId: MessageId.make("ended-reply"),
                text: "ended",
                streaming: false,
              }),
            ),
            runEvent("done", "run.updated", { ...run, status: "completed", completedAt: end }, end),
          ],
        });
        yield* TestClock.adjust("1 second");
        yield* next("post", (m) => m.content === "ended");
        yield* TestClock.adjust("32 seconds");
        expect(typingCount()).toBe(2);
        yield* send("start again");
        yield* TestClock.adjust("1 second");
        yield* next("typing");
        yield* control("/gateway", '{"close":4014}');
        yield* service.subscribe.pipe(
          Stream.filter((s) => s.connection === "error"),
          Stream.runHead,
        );
        yield* TestClock.adjust("9 seconds");
        expect(typingCount()).toBe(3);
        const connect = service.subscribe.pipe(
          Stream.filter((s) => s.connection === "connected"),
          Stream.runHead,
        );
        yield* service.configure({ enabled: true });
        yield* connect;
        yield* TestClock.adjust("1 second");
        yield* next("typing");
        yield* service.setChannel({ projectId, botId: bot.id, channelId: null });
        yield* TestClock.adjust("6 seconds");
        yield* connect;
        yield* TestClock.adjust("9 seconds");
        expect(typingCount()).toBe(4);
        yield* service.setChannel({ projectId, botId: bot.id, channelId: channel });
        yield* connect;
        yield* TestClock.adjust("1 second");
        yield* next("typing");
        yield* service.configure({ enabled: false });
        yield* TestClock.adjust("9 seconds");
        expect(typingCount()).toBe(5);
      }).pipe(Effect.provide(serviceLayer), Effect.provideService(Endpoints, server.endpoints));
    }).pipe(Effect.scoped, Effect.provide(layer.pipe(Layer.provideMerge(TestClock.layer())))),
);
