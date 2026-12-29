import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";

import type * as EnvironmentRegistry from "../connection/registry.ts";
import {
  type AtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createBotWorkspaceCommands<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, E>,
  scheduler: AtomCommandScheduler,
) {
  const concurrency = {
    mode: "serial" as const,
    key: ({ environmentId }: { readonly environmentId: EnvironmentId }) => environmentId,
  };
  return {
    discord: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:bots:discord",
      tag: WS_METHODS.botsDiscordSubscribe,
      idleTtlMs: 0,
    }),
    configureDiscord: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:bots:discord-configure",
      tag: WS_METHODS.botsDiscordConfigure,
      scheduler,
      concurrency,
    }),
    setDiscordChannel: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:bots:discord-channel",
      tag: WS_METHODS.botsDiscordSetChannel,
      scheduler,
      concurrency,
    }),
    setWorkspace: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:bots:set-workspace",
      tag: WS_METHODS.botsSetWorkspace,
      scheduler,
      concurrency,
    }),
    upsert: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:bots:upsert",
      tag: WS_METHODS.botsUpsert,
      scheduler,
      concurrency,
    }),
    delete: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:bots:delete",
      tag: WS_METHODS.botsDelete,
      scheduler,
      concurrency,
    }),
  };
}
