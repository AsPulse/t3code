import {
  buildBotWorkspaceIndexFromServerConfigs,
  partitionThreads,
  type BotWorkspaceIndex,
} from "@t3tools/client-runtime/state/bot-workspace";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { Atom } from "effect/reactivity";
import { useMemo } from "react";

import type { PendingNewTask } from "./pending-new-tasks-model";
import { environmentPresentations } from "./presentation";

export type ThreadListSpace = "work" | "bots";

export const botWorkspaceIndexAtom = Atom.make((get) =>
  buildBotWorkspaceIndexFromServerConfigs(get(environmentPresentations.serverConfigsAtom), null),
).pipe(Atom.withLabel("mobile-bot-workspace-index"));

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
