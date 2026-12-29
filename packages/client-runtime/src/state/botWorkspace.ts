import type { EnvironmentServerConfig } from "../connection/presentation.ts";
import { ProjectId, type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  botWorkspaceThreadIndex,
  classifyBotWorkspaceThread,
  type BotEntry,
} from "@t3tools/contracts/botWorkspace";
import type { ServerSettings } from "@t3tools/contracts/settings";

import { sameData } from "./sameData.ts";

interface BotWorkspace {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly bots: readonly BotEntry[];
}

interface EnvironmentOverrides {
  readonly environmentId: EnvironmentId;
  readonly projectSettingsOverrides: ServerSettings["projectSettingsOverrides"];
}

interface ScopedBot {
  readonly environmentId: EnvironmentId;
  readonly bot: BotEntry;
}

export interface BotWorkspaceIndex {
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly workspaces: readonly BotWorkspace[];
  readonly primary: ScopedBot | null;
  readonly primaryWorkspace: BotWorkspace | null;
  readonly projects: ReadonlyMap<EnvironmentId, ReadonlySet<ProjectId>>;
  readonly residents: ReadonlyMap<EnvironmentId, ReadonlySet<ThreadId>>;
}

const disabledIndex: BotWorkspaceIndex = {
  primaryEnvironmentId: null,
  workspaces: [],
  primary: null,
  primaryWorkspace: null,
  projects: new Map(),
  residents: new Map(),
};

interface Thread {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly projectId: ProjectId;
  readonly tags?: readonly string[];
}

export function buildBotWorkspaceIndex(
  environments: Iterable<EnvironmentOverrides>,
  primaryEnvironmentId: EnvironmentId | null,
): BotWorkspaceIndex {
  const workspaces: BotWorkspace[] = [];
  const projects = new Map<EnvironmentId, ReadonlySet<ProjectId>>();
  const residents = new Map<EnvironmentId, ReadonlySet<ThreadId>>();

  for (const { environmentId, projectSettingsOverrides } of environments) {
    const threadIndex = botWorkspaceThreadIndex(projectSettingsOverrides);
    if (threadIndex.projects.size === 0) continue;
    projects.set(environmentId, threadIndex.projects);
    residents.set(environmentId, threadIndex.residents);
    for (const [id, entry] of Object.entries(projectSettingsOverrides)) {
      if (!entry.botWorkspace?.enabled) continue;
      const projectId = ProjectId.make(id);
      const bots = [...entry.botWorkspace.bots].sort((left, right) => left.order - right.order);
      workspaces.push({ environmentId, projectId, bots });
    }
  }

  return workspaceIndex(workspaces, primaryEnvironmentId, projects, residents);
}

function workspaceIndex(
  workspaces: readonly BotWorkspace[],
  primaryEnvironmentId: EnvironmentId | null,
  projects: BotWorkspaceIndex["projects"],
  residents: BotWorkspaceIndex["residents"],
): BotWorkspaceIndex {
  if (workspaces.length === 0) return disabledIndex;
  const primaryWorkspace =
    workspaces.find(({ environmentId }) => environmentId === primaryEnvironmentId) ??
    workspaces[0] ??
    null;
  const bots = workspaces.flatMap(({ environmentId, bots }) =>
    bots.map((bot) => ({ environmentId, bot })),
  );
  const primary =
    bots.find(
      ({ environmentId, bot }) => environmentId === primaryEnvironmentId && bot.role === "primary",
    ) ??
    bots.find(({ bot }) => bot.role === "primary") ??
    bots.reduce<ScopedBot | null>(
      (first, candidate) =>
        first === null || candidate.bot.order < first.bot.order ? candidate : first,
      null,
    );
  return { workspaces, primaryEnvironmentId, primary, primaryWorkspace, projects, residents };
}

export function buildBotWorkspaceIndexFromServerConfigs(
  configs: ReadonlyMap<EnvironmentId, EnvironmentServerConfig>,
  primary: EnvironmentId | null,
  previous?: BotWorkspaceIndex | null,
) {
  const next = buildBotWorkspaceIndex(
    Array.from(configs, ([environmentId, config]) => ({
      environmentId,
      projectSettingsOverrides: config.settings.projectSettingsOverrides,
    })),
    primary,
  );
  return previous &&
    previous.primaryEnvironmentId === next.primaryEnvironmentId &&
    sameData(previous.workspaces, next.workspaces)
    ? previous
    : next;
}

export function visibleBotWorkspaceIndex(
  index: BotWorkspaceIndex,
  excluded: ReadonlySet<EnvironmentId>,
): BotWorkspaceIndex {
  if (excluded.size === 0 || index.workspaces.length === 0) return index;
  const workspaces = index.workspaces.filter(({ environmentId }) => !excluded.has(environmentId));
  if (workspaces.length === index.workspaces.length) return index;
  return workspaceIndex(
    workspaces,
    index.primaryEnvironmentId,
    new Map([...index.projects].filter(([id]) => !excluded.has(id))),
    new Map([...index.residents].filter(([id]) => !excluded.has(id))),
  );
}

export function classifyThread(index: BotWorkspaceIndex, thread: Thread) {
  if (index.workspaces.length === 0) return "work";
  return classifyBotWorkspaceThread(
    thread,
    index.projects.get(thread.environmentId),
    index.residents.get(thread.environmentId),
  );
}

export function workProjects<
  P extends { readonly environmentId: EnvironmentId; readonly id: ProjectId },
>(index: BotWorkspaceIndex, projects: readonly P[]): readonly P[] {
  return index.workspaces.length === 0
    ? projects
    : projects.filter((project) => !index.projects.get(project.environmentId)?.has(project.id));
}

const EMPTY_THREADS: readonly never[] = [];

export function partitionThreads<T extends Thread>(
  index: BotWorkspaceIndex,
  threads: readonly T[],
): { readonly work: readonly T[]; readonly botTasks: readonly T[] } {
  if (index.workspaces.length === 0) return { work: threads, botTasks: EMPTY_THREADS };
  const work: T[] = [];
  const botTasks: T[] = [];
  for (const thread of threads) {
    switch (classifyThread(index, thread)) {
      case "work":
        work.push(thread);
        break;
      case "bot-workspace":
      case "bot-task":
        botTasks.push(thread);
        break;
    }
  }
  return { work, botTasks };
}

export function resolveBotMove(botsMode: boolean, kind: ReturnType<typeof classifyThread>) {
  if (botsMode && kind === "bot-task") return "move-to-work";
  if (!botsMode && kind === "work") return "move-to-bots";
  return null;
}
