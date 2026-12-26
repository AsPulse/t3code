import {
  buildBotWorkspaceIndexFromServerConfigs,
  type BotWorkspaceIndex,
} from "@t3tools/client-runtime/state/bot-workspace";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { environmentPresentations } from "./presentation";
import { primaryEnvironmentIdAtom } from "./primaryEnvironment";

export const botWorkspaceIndexAtom = Atom.make((get) =>
  buildBotWorkspaceIndexFromServerConfigs(
    get(environmentPresentations.serverConfigsAtom),
    get(primaryEnvironmentIdAtom),
    Option.getOrNull(get.self<BotWorkspaceIndex>()),
  ),
).pipe(Atom.withLabel("web-bot-workspace-index"));

export function workSidebarProjectGroups(
  groups: readonly SidebarProjectSnapshot[],
  index: BotWorkspaceIndex,
) {
  if (index.workspaces.length === 0) return groups;
  return groups.filter(
    (group) =>
      !group.memberProjectRefs.some(({ environmentId, projectId }) =>
        index.projects.get(environmentId)?.has(projectId),
      ),
  );
}
