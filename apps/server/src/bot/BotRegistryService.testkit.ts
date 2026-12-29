import { EventId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProjectSettingsOverrides } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { makeMcpTestBaseLayer } from "../../testkit/McpToolkitSupport.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as Bots from "./BotRegistryService.ts";

export const projectId = ProjectId.make("project:bots");
export const otherId = ProjectId.make("project:other");
export const residentProjectId = ProjectId.make("project:resident");
export const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" };
export const projectOverrides = {
  defaultRuntimeMode: "approval-required",
  defaultModelSelection: modelSelection,
  defaultAutoPull: true,
  futureSetting: { value: 42 },
} satisfies ProjectSettingsOverrides & { futureSetting: unknown };

export const layerAdapter = ProviderAdapterRegistry.layerSingle({
  instanceId: modelSelection.instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("Bot metadata tests must not start a provider session"),
});

const base = (adapterRegistry: typeof layerAdapter) =>
  makeMcpTestBaseLayer({
    name: "bot-registry",
    adapterRegistry,
    settings: {
      projectSettingsFolded: true,
      projectSettingsOverrides: { [projectId]: projectOverrides },
      defaultModelSelection: { ...modelSelection, model: "global-default" },
    },
  });
const seed = Layer.effectDiscard(
  Effect.gen(function* () {
    const projects = yield* ProjectStore.ProjectStoreV2;
    const now = "2026-01-01T00:00:00.000Z";
    for (const [index, id] of [projectId, otherId, residentProjectId].entries()) {
      yield* projects.apply({
        sequence: index + 1,
        eventId: EventId.make(`seed:${id}`),
        aggregateKind: "project",
        aggregateId: id,
        occurredAt: now,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "project.created",
        payload: {
          projectId: id,
          title: id,
          workspaceRoot: `/not-used/${id}`,
          defaultModelSelection: null,
          scripts: [],
          createdAt: now,
          updatedAt: now,
        },
      });
    }
  }),
);
export const withAdapter = (adapter: typeof layerAdapter) =>
  Bots.layer.pipe(Layer.provideMerge(seed.pipe(Layer.provideMerge(base(adapter)))));
export const layer = withAdapter(layerAdapter);
