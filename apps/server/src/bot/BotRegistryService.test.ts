import { expect, it } from "@effect/vitest";
import { CommandId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { BotId } from "@t3tools/contracts/botWorkspace";
import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "@t3tools/shared/composerContextReferences";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as SqlClient from "effect/sql/SqlClient";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as Settings from "../serverSettings.ts";
import * as Bots from "./BotRegistryService.ts";
import {
  layer,
  modelSelection,
  otherId,
  projectId,
  projectOverrides,
} from "./BotRegistryService.testkit.ts";

it.effect("keeps saved bots and other overrides while enabling only one workspace at a time", () =>
  Effect.gen(function* () {
    const bots = yield* Bots.BotRegistryService;
    const settings = yield* Settings.ServerSettingsService;
    yield* bots.setWorkspace({ projectId, enabled: true });
    const contextRotation = {
      enabled: true,
      flushPrompt: "Save a handoff",
      bootstrapPrompt: "Read the handoff",
      bootstrapCommand: "node scripts/bootstrap.mjs",
      tokenThreshold: 100,
    };
    const added = yield* bots.upsert({ projectId, name: "Resident", contextRotation });
    const botId = added.bots[0]!.id;
    const created = yield* bots.upsert({ projectId, botId, name: "Renamed resident" });
    expect(created.bots[0]?.contextRotation).toEqual(contextRotation);
    yield* bots.setWorkspace({ projectId: otherId, enabled: true });
    expect(yield* bots.list()).toEqual([
      { ...created, enabled: false },
      { projectId: otherId, enabled: true, bots: [] },
    ]);
    expect((yield* settings.getSettings).projectSettingsOverrides[projectId]).toEqual({
      ...projectOverrides,
      botWorkspace: { enabled: false, bots: created.bots },
    });
    yield* bots.setWorkspace({ projectId, enabled: true });
    const cleared = yield* bots.upsert({ projectId, botId, contextRotation: null });
    expect(cleared.bots[0]).not.toHaveProperty("contextRotation");
    yield* Effect.all(
      [
        bots.setWorkspace({ projectId: otherId, enabled: true }),
        bots.setWorkspace({ projectId, enabled: true }),
      ],
      { concurrency: "unbounded" },
    );
    expect((yield* bots.list()).filter((workspace) => workspace.enabled)).toHaveLength(1);
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "creating a Primary demotes the previous one and deletion leaves the resident thread untouched",
  () =>
    Effect.gen(function* () {
      const bots = yield* Bots.BotRegistryService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      yield* bots.setWorkspace({ projectId, enabled: true });
      const first = (yield* bots.upsert({ projectId, name: "Build", role: "primary" })).bots[0]!;
      const updated = yield* bots.upsert({ projectId, name: "Review", role: "primary" });
      const resident = updated.bots.find((bot) => bot.role === "primary")!;
      expect(updated.bots.find(({ id }) => id === first.id)?.role).toBe("secondary");
      expect(resident.name).toBe("Review");
      const before = yield* threads.getThreadShell(resident.threadId);
      expect(before).toMatchObject({
        title: "Review",
        projectId,
        modelSelection,
        runtimeMode: "approval-required",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        deletedAt: null,
      });
      expect(before?.autoSettleDisabledAt).toBeDefined();
      expect(before?.autoSettleDisabledAt).not.toBeNull();
      const remaining = yield* bots.delete({ projectId, botId: resident.id });
      expect(remaining.bots.map(({ id }) => id)).toEqual([first.id]);
      expect(yield* threads.getThreadShell(resident.threadId)).toEqual(before);
    }).pipe(Effect.provide(layer)),
);

it.effect("rejects absent projects and bots and writes into disabled workspaces", () =>
  Effect.gen(function* () {
    const bots = yield* Bots.BotRegistryService;
    const absent = yield* bots
      .setWorkspace({ projectId: ProjectId.make("absent"), enabled: true })
      .pipe(Effect.result);
    const disabled = yield* bots.upsert({ projectId, name: "Resident" }).pipe(Effect.result);
    const unknown = yield* bots
      .delete({ projectId, botId: BotId.make("absent") })
      .pipe(Effect.result);
    expect(
      [absent, disabled, unknown].map((result) => Result.isFailure(result) && result.failure.code),
    ).toEqual(["project_not_found", "workspace_disabled", "bot_not_found"]);
  }).pipe(Effect.provide(layer)),
);

it.effect("reads only the latest visible message of each enabled resident bot", () =>
  Effect.gen(function* () {
    const bots = yield* Bots.BotRegistryService;
    const sql = yield* SqlClient.SqlClient;
    const threads = yield* ThreadManagement.ThreadManagementService;
    yield* bots.setWorkspace({ projectId: otherId, enabled: true });
    const disabled = (yield* bots.upsert({ projectId: otherId, name: "Disabled" })).bots[0]!;
    yield* bots.setWorkspace({ projectId, enabled: true });
    const resident = (yield* bots.upsert({ projectId, name: "Resident" })).bots[0]!;
    const assistant = (yield* bots.upsert({ projectId, name: "Assistant" })).bots.find(
      (bot) => bot.name === "Assistant",
    )!;
    const deleted = (yield* bots.upsert({ projectId, name: "Deleted" })).bots.find(
      (bot) => bot.name === "Deleted",
    )!;
    yield* bots.upsert({ projectId, name: "Empty" });

    const older = "2026-01-01T00:00:00.000Z";
    const latest = "2026-01-01T00:00:01.000Z";
    const hidden = "2026-01-01T00:00:02.000Z";
    const updated = "2026-01-01T00:00:03.000Z";
    const long = "😀".repeat(210);
    yield* sql`
      INSERT INTO orchestration_v2_projection_messages
        (message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json, search_text)
      VALUES
        ('old', ${resident.threadId}, NULL, 'assistant', 0, ${older}, ${updated}, '{"text":"Older reply"}', NULL),
        ('tie-a', ${resident.threadId}, NULL, 'assistant', 0, ${latest}, ${latest}, '{"text":"Tie loser"}', NULL),
        ('tie-b', ${resident.threadId}, NULL, 'user', 0, ${latest}, ${updated}, '{"text":"Stored text"}', ${` \nQuoted\t  ${long} `}),
        ('maintenance-prompt', ${resident.threadId}, 'rotation', 'user', 0, ${hidden}, ${hidden}, '{"text":"Rotate","maintenance":"bot_context_rotation"}', NULL),
        ('maintenance-reply', ${resident.threadId}, 'rotation', 'assistant', 0, ${hidden}, ${hidden}, '{"text":"Summary for rotation"}', NULL),
        ('streaming', ${resident.threadId}, 'live', 'assistant', 1, ${hidden}, ${hidden}, '{"text":"Unfinished reply"}', NULL),
        ('agent', ${resident.threadId}, NULL, 'user', 0, ${hidden}, ${hidden}, '{"text":"Agent wake","createdBy":"agent"}', NULL),
        ('attachment', ${resident.threadId}, NULL, 'user', 0, ${hidden}, ${hidden}, ${JSON.stringify({ text: ATTACHMENT_ONLY_BOOTSTRAP_PROMPT })}, NULL),
        ('blank', ${resident.threadId}, NULL, 'assistant', 0, ${hidden}, ${hidden}, ${JSON.stringify({ text: " \n\t\u3000" })}, NULL),
        ('reply', ${assistant.threadId}, 'done', 'assistant', 0, ${latest}, ${latest}, ${JSON.stringify({ text: "## Done\n- **Finished** `[reply](https://example.com/reply)`" })}, NULL),
        ('deleted', ${deleted.threadId}, NULL, 'assistant', 0, ${hidden}, ${hidden}, '{"text":"Deleted thread"}', NULL),
        ('disabled', ${disabled.threadId}, NULL, 'assistant', 0, ${hidden}, ${hidden}, '{"text":"Other workspace"}', NULL)
    `;
    yield* threads.dispatch({
      type: "thread.delete",
      commandId: CommandId.make("delete-resident-thread"),
      threadId: deleted.threadId,
    });

    expect(yield* bots.latestMessages()).toEqual([
      {
        threadId: resident.threadId,
        role: "user",
        text: `Quoted ${"😀".repeat(193)}…`,
        updatedAt: DateTime.makeUnsafe(updated),
      },
      {
        threadId: assistant.threadId,
        role: "assistant",
        text: "Done Finished reply",
        updatedAt: DateTime.makeUnsafe(latest),
      },
    ]);
  }).pipe(Effect.provide(layer)),
);
