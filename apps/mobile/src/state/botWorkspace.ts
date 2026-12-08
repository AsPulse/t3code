import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  buildBotWorkspaceIndexFromServerConfigs,
  partitionThreads,
  type BotWorkspaceIndex,
} from "@t3tools/client-runtime/state/bot-workspace";
import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { type BotLatestMessage, WS_METHODS } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { AsyncResult, Atom } from "effect/reactivity";
import { useMemo } from "react";

import { connectionAtomRuntime } from "../connection/runtime";
import type { PendingNewTask } from "./pending-new-tasks-model";
import { environmentPresentations } from "./presentation";
import { environmentThreadShells } from "./threads";

export type ThreadListSpace = "work" | "bots";

export const botWorkspaceIndexAtom = Atom.make((get) =>
  buildBotWorkspaceIndexFromServerConfigs(get(environmentPresentations.serverConfigsAtom), null),
).pipe(Atom.withLabel("mobile-bot-workspace-index"));

const botLatestMessages = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile-bot-latest-messages",
  tag: WS_METHODS.botsLatestMessages,
  idleTtlMs: 0,
  refreshTrigger: ({ environmentId }) =>
    Atom.make((get) => {
      const residents = get(botWorkspaceIndexAtom).residents.get(environmentId);
      return JSON.stringify(
        [...(residents ?? [])].sort().map((threadId) => {
          const shell = get(
            environmentThreadShells.threadShellAtom(scopeThreadRef(environmentId, threadId)),
          );
          const completedAt = shell?.source.latestRunCompletedAt;
          return [
            threadId,
            shell !== null,
            shell?.latestUserAuthoredMessageAt ?? null,
            completedAt == null ? null : DateTime.toEpochMillis(completedAt),
          ];
        }),
      );
    }),
});

export const botLatestMessagesAtom = Atom.make((get) => {
  const previews = new Map<string, BotLatestMessage>();
  for (const [environmentId, residents] of get(botWorkspaceIndexAtom).residents) {
    if (residents.size === 0) continue;
    const result = get(botLatestMessages({ environmentId, input: {} }));
    if (!AsyncResult.isSuccess(result)) continue;
    for (const message of result.value) {
      previews.set(scopedThreadKey(scopeThreadRef(environmentId, message.threadId)), message);
    }
  }
  return previews;
}).pipe(Atom.withLabel("mobile-bot-latest-message-previews"));

export const emptyBotLatestMessagesAtom = Atom.make<ReadonlyMap<string, BotLatestMessage>>(
  new Map(),
);

export function workProjects(index: BotWorkspaceIndex, projects: readonly EnvironmentProject[]) {
  return index.workspaces.length === 0
    ? projects
    : projects.filter((project) => !index.projects.get(project.environmentId)?.has(project.id));
}

export function useThreadListSpace(
  index: BotWorkspaceIndex,
  space: ThreadListSpace,
  threads: readonly EnvironmentThreadShell[],
) {
  return useMemo(() => {
    const { work, botTasks } = partitionThreads(index, threads);
    return space === "work" ? work : botTasks;
  }, [index, space, threads]);
}

export function usePendingTasksInSpace(
  index: BotWorkspaceIndex,
  space: ThreadListSpace,
  tasks: readonly PendingNewTask[],
) {
  return useMemo(() => {
    if (index.workspaces.length === 0) return space === "work" ? tasks : [];
    return tasks.filter(({ environmentId, projectId }) => {
      const inBotWorkspace = index.projects.get(environmentId)?.has(projectId) === true;
      return inBotWorkspace === (space === "bots");
    });
  }, [index, space, tasks]);
}
