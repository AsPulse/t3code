import * as NodeWS from "@effect/platform-node/NodeWS";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- NodeWS needs a Node HTTP server for upgrades.
import * as NodeHttp from "node:http";
import * as NodeStreamConsumers from "node:stream/consumers";

type Event = { kind: string; data: Record<string, unknown> };

export async function startDiscordServer(port = 0) {
  const events: Event[] = [];
  const listeners = new Set<() => void>();
  const record = (kind: string, data: Event["data"]) => {
    events.push({ kind, data });
    for (const notify of listeners) notify();
  };
  const history = new Map<string, Event["data"][]>();
  const hooks = new Map<string, Event["data"]>();
  let historyVisible = true;
  let sequence = 0;
  let id = 1200000000000000000n;
  let nextFailure:
    | { status: number; code: number; route: string; skip: number; retryAfter: number }
    | undefined;
  const application = { id: "100000000000000001", username: "Test application", bot: true };
  const server = NodeHttp.createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const reply = (body: unknown, status = 200) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(body));
    };
    const raw = await NodeStreamConsumers.text(request);
    const multipart = request.headers["content-type"]?.startsWith("multipart/");
    const json = multipart ? raw.split("\r\n\r\n")[1]?.split("\r\n--")[0] : raw;
    let data: Event["data"];
    try {
      data = JSON.parse(json || "{}");
    } catch {
      return reply({}, 400);
    }
    const path = url.pathname;
    if (path === "/events") return reply(events);
    if (path === "/emit") {
      emit(String(data.type), data.data as Event["data"]);
      return reply({});
    }
    if (path === "/fail") {
      nextFailure = {
        status: Number(data.status),
        code: Number(data.code ?? 0),
        route: String(data.route),
        skip: Number(data.skip ?? 0),
        retryAfter: Number(data.retry_after ?? 0.01),
      };
      return reply({});
    }
    if (path === "/gateway") {
      for (const client of sockets.clients) {
        if (data.close) client.close(Number(data.close));
        else client.send(raw);
      }
      return reply({});
    }
    const [, resource, key, action, messageId] = path.split("/");
    if (resource === "attachments") {
      record("download", { authorized: Boolean(request.headers.authorization) });
      response.end("image");
      return;
    }
    if (nextFailure && path.startsWith(nextFailure.route) && nextFailure.skip-- <= 0) {
      const failure = nextFailure;
      nextFailure = undefined;
      record("failure", { status: failure.status });
      return reply({ code: failure.code, retry_after: failure.retryAfter }, failure.status);
    }
    if (resource === "interactions") {
      record("ack", { ...data, id: key });
      return reply({}, 204);
    }
    if (resource !== "webhooks" && request.headers.authorization !== "Bot test-token")
      return reply({ code: 0 }, 401);
    if (path === "/users/@me") return reply(application);
    if (resource === "users")
      return reply({ id: key, global_name: "Example user", username: "user", avatar: null });
    if (path === "/gateway/bot")
      return reply({ url: gateway, session_start_limit: { remaining: 99, reset_after: 60000 } });
    if (resource === "channels" && key) {
      if (action === "typing" && request.method === "POST") {
        record("typing", { channel: key });
        return reply({}, 204);
      }
      const messages = history.get(key) ?? [];
      if (action === "messages") {
        const after = url.searchParams.get("after") ?? "0";
        record("history", { channel: key, after });
        if (!historyVisible) return reply([]);
        return reply(
          messages
            .filter((m) => BigInt(String(m.id)) > BigInt(after))
            .slice(0, 100)
            .reverse(),
        );
      }
      if (action === "webhooks") {
        if (request.method === "GET") return reply(hooks.has(key) ? [hooks.get(key)] : []);
        const hook = {
          id: key,
          application_id: application.id,
          type: 1,
          token: "test-webhook-token",
          ...data,
        };
        hooks.set(key, hook);
        return reply(hook);
      }
      const last_message_id = messages.at(-1)?.id ?? null;
      record("baseline", { channel: key, last_message_id });
      return reply({ id: key, last_message_id });
    }
    if (resource === "webhooks" && key) {
      if (!action) return reply({ ...hooks.get(key), ...data });
      if (action !== "test-webhook-token" || request.headers.authorization)
        return reply({ code: 10015 }, 404);
      const edit = request.method === "PATCH";
      if (!edit && url.searchParams.get("wait") !== "true") return reply({}, 400);
      const message = {
        ...data,
        id: edit ? messageId : String(++id),
        channel_id: key,
        ...(multipart ? { markdown: raw.includes('.md"') } : {}),
      };
      record(edit ? "edit" : "post", message);
      return reply(message);
    }
    return reply({}, 404);
  });
  const sockets = new NodeWS.WebSocketServer({ server });
  const emit = (type: string, input: Event["data"]) => {
    const data = { id: String(++id), ...input };
    if (type === "MESSAGE_CREATE") {
      const channel = String(input.channel_id);
      history.set(channel, [...(history.get(channel) ?? []), data]);
    }
    const frame = JSON.stringify({ op: 0, t: type, d: data, s: ++sequence });
    for (const client of sockets.clients) client.send(frame);
    return data.id;
  };
  sockets.on("connection", (socket) => {
    socket.on("message", (buffer) => {
      const { op, d } = JSON.parse(buffer.toString());
      if (op === 1) socket.send(JSON.stringify({ op: 11, d: null }));
      if (op === 2 || op === 6) {
        record(op === 2 ? "identify" : "resume", { intents: d.intents, seq: d.seq });
        emit(op === 2 ? "READY" : "RESUMED", {
          session_id: "session",
          resume_gateway_url: gateway,
          user: application,
        });
      }
    });
    socket.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 45000 } }));
  });
  server.listen(port, "127.0.0.1");
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.once("listening", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No TCP address");
  const rest = "http://127.0.0.1:" + address.port;
  const gateway = rest.replace("http:", "ws:");
  let cursor = 0;
  return {
    endpoints: { rest, gateway, attachmentOrigins: [rest] },
    events,
    setHistoryVisible: (visible: boolean) => {
      historyVisible = visible;
    },
    emit,
    next: (kind: string, match: (data: Event["data"]) => boolean = () => true) =>
      new Promise<Event["data"]>((resolve) => {
        const notify = () => {
          const index = events.findIndex(
            (event, i) => i >= cursor && event.kind === kind && match(event.data),
          );
          if (index < 0) return;
          listeners.delete(notify);
          cursor = index + 1;
          resolve(events[index]!.data);
        };
        listeners.add(notify);
        notify();
      }),
    close: async () => {
      for (const client of sockets.clients) client.terminate();
      sockets.close();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}
if (import.meta.main) {
  const fixture = await startDiscordServer(Number(process.argv[2] ?? 8097));
  process.stdout.write(JSON.stringify(fixture.endpoints) + "\n");
}
