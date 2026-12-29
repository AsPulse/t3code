import type { ProjectId, RunId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { BotId } from "@t3tools/contracts/botWorkspace";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export type Channel = { project: ProjectId; bot: BotId; channel: string; avatar: string | null };
export type Link = Channel & { thread: ThreadId; application: string; user: string; name: string };
export type Card = {
  key: string;
  thread: ThreadId;
  request: RuntimeRequestId;
  message: string;
  question: number;
  draft: string;
  answered: string | null;
  shown: number;
};
type Delivery = {
  kind: "user" | "reply" | "request" | "failure";
  id: string;
  at: string;
  body: string | null;
  parts: number;
};
type Binding = {
  thread: ThreadId;
  channel: string;
  project: ProjectId;
  bot: BotId;
  inbound_after: string;
  since: string;
};

export const hasContinuation = Effect.fn("DiscordStore.hasContinuation")(function* (
  thread: ThreadId,
  run: RunId,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`SELECT 1 FROM orchestration_v2_projection_runs WHERE thread_id=${thread}
    AND ${run} IN (json_extract(payload_json,'$.restartContinuationOfRunId'),
                  json_extract(payload_json,'$.usageLimitContinuationOfRunId'),
                  json_extract(payload_json,'$.manualContinuationOfRunId')) LIMIT 1`.pipe(
    NodeSqliteClient.readOnly,
  );
  return rows.length > 0;
});

export const hasLaterUserRun = Effect.fn("DiscordStore.hasLaterUserRun")(function* (
  thread: ThreadId,
  completedAt: string,
  ordinal: number,
) {
  const sql = yield* SqlClient.SqlClient;
  // Match runRanAfter because a held queue can execute out of ordinal order.
  const rows = yield* sql`SELECT 1 FROM orchestration_v2_projection_runs r
    JOIN orchestration_v2_projection_messages m
      ON m.thread_id=r.thread_id AND m.message_id=json_extract(r.payload_json,'$.userMessageId')
    WHERE r.thread_id=${thread} AND r.status<>'queued'
      AND NOT (r.status='cancelled' AND json_extract(r.payload_json,'$.startedAt') IS NULL)
      AND (r.completed_at IS NULL OR (r.completed_at,r.ordinal)>(${completedAt},${ordinal}))
      AND json_extract(m.payload_json,'$.createdBy')='user'
      AND json_extract(m.payload_json,'$.creationSource') IN ('web','mobile')
      AND json_extract(m.payload_json,'$.maintenance') IS NULL
      AND json_extract(m.payload_json,'$.scheduledTaskId') IS NULL LIMIT 1`.pipe(
    NodeSqliteClient.readOnly,
  );
  return rows.length > 0;
});

export const makeStore = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // A numbered fork migration could mask a future upstream migration with the same number.
  yield* sql`CREATE TABLE IF NOT EXISTS discord_settings (id INTEGER PRIMARY KEY,enabled INTEGER NOT NULL,user TEXT)`;
  yield* sql`INSERT OR IGNORE INTO discord_settings VALUES(1,0,NULL)`;
  yield* sql`CREATE TABLE IF NOT EXISTS discord_channels(project TEXT,bot TEXT,channel TEXT NOT NULL,avatar TEXT,PRIMARY KEY(project,bot))`;
  yield* sql`CREATE TABLE IF NOT EXISTS discord_webhook_avatars(channel TEXT PRIMARY KEY,webhook TEXT NOT NULL,digest TEXT NOT NULL)`;
  yield* sql`CREATE TABLE IF NOT EXISTS discord_links(thread TEXT PRIMARY KEY,channel TEXT UNIQUE,project TEXT,bot TEXT,since TEXT,inbound_after TEXT)`;
  yield* sql`CREATE TABLE IF NOT EXISTS discord_deliveries(thread TEXT,id TEXT,at TEXT,parts INTEGER,done INTEGER,failed INTEGER,PRIMARY KEY(thread,id))`;
  yield* sql`CREATE TABLE IF NOT EXISTS discord_cards(key TEXT PRIMARY KEY,thread TEXT,request TEXT,message TEXT,question INTEGER,draft TEXT,answered TEXT,shown INTEGER,closed INTEGER,UNIQUE(thread,request))`;
  const settings = sql<{
    enabled: number;
    user: string | null;
  }>`SELECT enabled,user FROM discord_settings WHERE id=1`.pipe(Effect.map((rows) => rows[0]!));
  const channels = sql<Channel>`SELECT * FROM discord_channels`;
  const links = sql<Binding>`SELECT * FROM discord_links`;
  const unlink = Effect.fn("DiscordStore.unlink")(function* (thread: ThreadId) {
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`DELETE FROM discord_cards WHERE thread=${thread}`;
        yield* sql`DELETE FROM discord_deliveries WHERE thread=${thread}`;
        yield* sql`DELETE FROM discord_links WHERE thread=${thread}`;
      }),
    );
  });
  const deliveries = Effect.fn("DiscordStore.deliveries")(function* (thread: ThreadId) {
    // A steer receipt can replace completedAt and updatedAt. startedAt survives
    // those updates and a queued item gets it only when the queue advances.
    return yield* sql<Delivery>`
   WITH link AS (SELECT since FROM discord_links WHERE thread=${thread}),
   pending(kind,id,at,body) AS (
     SELECT 'user','user:'||m.message_id,min(json_extract(i.payload_json,'$.startedAt')),
       CASE WHEN max(i.status='completed') THEN m.payload_json END
     FROM orchestration_v2_projection_turn_items i
     JOIN orchestration_v2_projection_messages m
       ON m.message_id=json_extract(i.payload_json,'$.messageId') AND m.thread_id=i.thread_id
     CROSS JOIN link
     WHERE i.thread_id=${thread} AND i.type='user_message' AND i.status IN ('pending','completed')
       AND m.role='user' AND m.streaming=0
       AND substr(m.message_id,1,8)<>'discord:'
       AND json_extract(m.payload_json,'$.createdBy')='user'
       AND json_extract(m.payload_json,'$.creationSource') IN ('web','mobile')
       AND json_extract(m.payload_json,'$.maintenance') IS NULL
       AND json_extract(m.payload_json,'$.notification') IS NULL
       AND json_extract(m.payload_json,'$.delegatedCompletion') IS NULL
       AND json_extract(m.payload_json,'$.idleCompaction') IS NULL
       AND json_extract(m.payload_json,'$.scheduledTaskId') IS NULL
       AND json_extract(m.payload_json,'$.senderThreadId') IS NULL
       AND json_extract(m.payload_json,'$.linkedSender') IS NULL
       AND NOT EXISTS (SELECT 1 FROM discord_cards WHERE thread=${thread} AND answered IS NOT NULL AND m.message_id='async-answer:'||request)
     GROUP BY m.message_id HAVING min(json_extract(i.payload_json,'$.startedAt'))>=since
       OR EXISTS (SELECT 1 FROM discord_deliveries WHERE thread=${thread} AND id='user:'||m.message_id AND done=0)
     UNION ALL
     SELECT 'reply','reply:'||r.run_id||':'||r.completed_at,r.completed_at,r.run_id
     FROM orchestration_v2_projection_runs r,link
     WHERE r.thread_id=${thread} AND r.status='completed' AND r.completed_at>=since
       AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_messages m WHERE m.run_id=r.run_id AND m.role='user' AND json_extract(m.payload_json,'$.maintenance') IS NOT NULL)
     UNION ALL
     SELECT 'failure','failure:'||r.run_id||':'||r.completed_at,r.completed_at,r.run_id
     FROM orchestration_v2_projection_runs r,link
     WHERE r.thread_id=${thread} AND r.status IN ('failed','interrupted','cancelled')
       AND (r.completed_at>=since OR EXISTS (
         SELECT 1 FROM discord_deliveries WHERE thread=${thread} AND id='failure:'||r.run_id||':'||r.completed_at AND done=0
       ))
     UNION ALL
     SELECT 'request','request:'||runtime_request_id,created_at,runtime_request_id
     FROM orchestration_v2_projection_runtime_requests,link
     WHERE thread_id=${thread} AND status='pending'
       AND (created_at>=since OR EXISTS (
         SELECT 1 FROM discord_deliveries WHERE thread=${thread} AND id='request:'||runtime_request_id AND done=0
       ))
       AND json_extract(payload_json,'$.responseCapability.type') IN ('live','message')
   )
   SELECT pending.*,coalesce(d.parts,0) AS parts FROM pending
   LEFT JOIN discord_deliveries d ON d.thread=${thread} AND pending.id=d.id
   WHERE coalesce(d.done,0)=0 AND (pending.body IS NOT NULL OR d.id IS NULL)
   ORDER BY pending.at,pending.id`.pipe(NodeSqliteClient.readOnly);
  });
  const terminal = Effect.fn("DiscordStore.terminal")(function* (run: string) {
    const rows = yield* sql<{ text: string }>`SELECT json_extract(payload_json,'$.text') AS text
     FROM orchestration_v2_projection_turn_items
     WHERE run_id=${run} AND type='assistant_message' AND json_extract(payload_json,'$.delivery') IS NOT 'async'
     ORDER BY ordinal DESC,turn_item_id DESC`.pipe(NodeSqliteClient.readOnly);
    return rows.find((row) => row.text?.trim())?.text ?? "";
  });
  const mark = (thread: ThreadId, item: Delivery, parts: number, done: boolean) =>
    sql`INSERT OR REPLACE INTO discord_deliveries VALUES(${thread},${item.id},${item.at},${parts},${Number(done)},0)`;
  const fail = Effect.fn("DiscordStore.fail")(function* (
    thread: ThreadId,
    id: string,
    parts: number,
  ) {
    const at = DateTime.formatIso(yield* DateTime.now);
    yield* sql`INSERT OR REPLACE INTO discord_deliveries VALUES(${thread},${id},${at},${parts},1,1)`;
  });
  const cards = (thread: ThreadId) =>
    sql<Card>`SELECT * FROM discord_cards WHERE thread=${thread} AND closed=0 ORDER BY length(message),message`;
  const advance = (thread: ThreadId, id: string) =>
    sql`UPDATE discord_links SET inbound_after=${id} WHERE thread=${thread}`;
  const prune = Effect.fn("DiscordStore.prune")(function* (thread: ThreadId, cutoff: string) {
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`UPDATE discord_links SET since=max(since,${cutoff}) WHERE thread=${thread}`;
        yield* sql`DELETE FROM discord_deliveries WHERE thread=${thread} AND at<${cutoff}
          AND (done=1 OR (id LIKE 'request:%' AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_runtime_requests
            WHERE runtime_request_id=substr(discord_deliveries.id,9) AND status='pending'
          )) OR (id LIKE 'user:%' AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_turn_items i
            WHERE i.thread_id=${thread} AND i.type='user_message' AND i.status IN ('pending','completed')
              AND json_extract(i.payload_json,'$.messageId')=substr(discord_deliveries.id,6)
          )) OR (id LIKE 'failure:%' AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_runs
            WHERE thread_id=${thread} AND 'failure:'||run_id||':'||completed_at=discord_deliveries.id
              AND status IN ('failed','interrupted','cancelled')
          )))`;
        yield* sql`DELETE FROM discord_cards WHERE thread=${thread} AND closed=1 AND NOT EXISTS
       (SELECT 1 FROM orchestration_v2_projection_messages m WHERE m.message_id='async-answer:'||request
         AND (m.created_at>=${cutoff} OR EXISTS (
            SELECT 1 FROM orchestration_v2_projection_runs r WHERE r.run_id=m.run_id AND r.status='queued'
         ) OR EXISTS (
            SELECT 1 FROM orchestration_v2_projection_turn_items i WHERE i.thread_id=${thread} AND i.type='user_message'
              AND json_extract(i.payload_json,'$.messageId')=m.message_id
              AND (i.status='pending' OR json_extract(i.payload_json,'$.startedAt')>=${cutoff})
         )))`;
      }),
    );
    const [last] = yield* sql<{ at: string }>`SELECT at FROM discord_deliveries
      WHERE thread=${thread} AND failed=1 AND at>${cutoff} ORDER BY at DESC LIMIT 1`;
    return last?.at;
  });
  return {
    sql,
    settings,
    channels,
    links,
    unlink,
    deliveries,
    terminal,
    mark,
    fail,
    cards,
    advance,
    prune,
  };
});
