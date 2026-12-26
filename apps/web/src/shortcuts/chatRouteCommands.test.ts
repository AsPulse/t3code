import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type { AnyRouter } from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";

import * as commandPalette from "../commandPaletteBus";
import { useSidebarBotMode } from "../components/sidebar/sidebarBots";
import * as newThread from "../hooks/useHandleNewThread";
import * as settings from "../hooks/useSettings";
import * as storage from "../hooks/useLocalStorage";
import * as threadActions from "../lib/chatThreadActions";
import { buildBotWorkspaceIndex } from "@t3tools/client-runtime/state/bot-workspace";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { botWorkspaceIndexAtom } from "../state/botWorkspace";
import * as entities from "../state/entities";
import * as projectsState from "../state/projects";
import { useUiStateStore } from "../uiStateStore";
import * as Atom from "effect/reactivity/Atom";
import type { Project } from "../types";
import { buildSidebarProjectSnapshots } from "../sidebarProjectGrouping";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import { installChatRouteCommands } from "./chatRouteCommands";
import * as dispatcher from "./dispatcher";

function project(id: string): Project {
  return {
    id: ProjectId.make(id),
    environmentId: EnvironmentId.make("local"),
    title: id,
    workspaceRoot: `/projects/${id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
  };
}

describe("new thread commands", () => {
  it.each([
    { mode: "normal", count: 2, command: "chat.new", picker: true },
    { mode: "boring", count: 1, command: "chat.new", picker: false },
    { mode: "boring", count: 2, command: "chat.newLocal", picker: false },
  ] as const)("$mode sidebar, $count projects, $command: picker=$picker", (scenario) => {
    using _settings = vi.spyOn(settings, "getClientSettings").mockReturnValue({
      ...DEFAULT_CLIENT_SETTINGS,
      boringSidebarEnabled: scenario.mode === "boring",
    });
    using _projects = vi
      .spyOn(entities, "readProjects")
      .mockReturnValue([project("active"), project("idle")].slice(0, scenario.count));
    using _ready = vi
      .spyOn(projectsState, "defaultProjectFallbackReadyAtom")
      .mockReturnValue(Atom.make(true));
    using storedProject = vi.spyOn(storage, "getLocalStorageItem").mockReturnValue("local:active");
    using openPicker = vi.spyOn(commandPalette, "openCommandPalette").mockImplementation(() => {});
    using startLocal = vi.spyOn(threadActions, "startNewThreadFromContext").mockResolvedValue(true);
    using register = vi.spyOn(dispatcher, "registerCommands").mockReturnValue(() => {});
    const router = { state: { matches: [] } } as unknown as AnyRouter;
    using stack = new DisposableStack();
    stack.defer(installChatRouteCommands(router));
    const commands = register.mock.calls[0]![0];
    const event = {
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent;

    storedProject.mockReturnValue("local:idle");
    commands[scenario.command]!(event);

    if (scenario.picker) {
      expect(openPicker).toHaveBeenCalledWith({ open: "new-thread-in" });
      expect(startLocal).not.toHaveBeenCalled();
    } else {
      expect(openPicker).not.toHaveBeenCalled();
      expect(startLocal).toHaveBeenCalledOnce();
      expect(startLocal.mock.calls[0]![0].defaultProjectRef).toEqual({
        environmentId: "local",
        projectId: scenario.count === 1 ? "active" : "idle",
      });
    }
  });

  it("uses the selected Work project only while its filter is visible", () => {
    using _settings = vi
      .spyOn(settings, "getClientSettings")
      .mockReturnValue(DEFAULT_CLIENT_SETTINGS);
    using _projects = vi
      .spyOn(entities, "readProjects")
      .mockReturnValue([project("active"), project("idle")]);
    using openPicker = vi.spyOn(commandPalette, "openCommandPalette").mockImplementation(() => {});
    const handleNewThread = vi.fn(async () => {});
    using _handler = vi
      .spyOn(newThread, "createNewThreadHandler")
      .mockReturnValue(handleNewThread as never);
    using register = vi.spyOn(dispatcher, "registerCommands").mockReturnValue(() => {});
    const router = { state: { matches: [] } } as unknown as AnyRouter;
    using stack = new DisposableStack();
    stack.defer(installChatRouteCommands(router));
    const projectKey = (id: string, environmentId = EnvironmentId.make("local")) =>
      buildSidebarProjectSnapshots({
        projects: [{ ...project(id), environmentId }],
        groupScratchProjects: true,
        settings: selectProjectGroupingSettings(DEFAULT_CLIENT_SETTINGS),
        primaryEnvironmentId: null,
        resolveEnvironmentLabel: () => null,
      })[0]!.projectKey;
    const previous = useUiStateStore.getState();
    stack.defer(() => useUiStateStore.setState(previous, true));
    useUiStateStore.setState({ sidebarProjectScopeKeys: [projectKey("idle")] });

    const previousMode = useSidebarBotMode.getState();
    stack.defer(() => useSidebarBotMode.setState(previousMode));
    useSidebarBotMode.setState({ mode: "bots" });

    const start = () =>
      register.mock.calls[0]![0]["chat.new"]!({
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
      } as unknown as KeyboardEvent);

    start();
    expect(openPicker).not.toHaveBeenCalled();
    expect(handleNewThread).toHaveBeenCalledWith({ environmentId: "local", projectId: "idle" });

    const local = EnvironmentId.make("local");
    const index = buildBotWorkspaceIndex(
      [
        {
          environmentId: local,
          projectSettingsOverrides: {
            [ProjectId.make("idle")]: { botWorkspace: { enabled: true, bots: [] } },
          },
        },
      ],
      local,
    );
    const get = appAtomRegistry.get.bind(appAtomRegistry);
    using _bots = vi
      .spyOn(appAtomRegistry, "get")
      .mockImplementation(((atom: Parameters<typeof get>[0]) =>
        atom === botWorkspaceIndexAtom ? index : get(atom)) as typeof get);
    useSidebarBotMode.setState({ mode: "work" });
    start();
    expect(handleNewThread).toHaveBeenCalledOnce();
    expect(openPicker).toHaveBeenCalledWith({ open: "new-thread-in" });

    useUiStateStore.setState({ sidebarProjectScopeKeys: [projectKey("active")] });
    useSidebarBotMode.setState({ mode: "bots" });
    start();
    expect(openPicker).toHaveBeenCalledTimes(2);
    expect(handleNewThread).toHaveBeenCalledOnce();

    useSidebarBotMode.setState({ mode: "work" });
    start();
    expect(handleNewThread).toHaveBeenLastCalledWith({
      environmentId: "local",
      projectId: "active",
    });

    const remote = { ...project("remote"), environmentId: EnvironmentId.make("studio") };
    _projects.mockReturnValue([project("idle"), remote]);
    useUiStateStore.setState({
      sidebarProjectScopeKeys: [],
      sidebarExcludedEnvironmentIds: [EnvironmentId.make("local")],
    });
    start();
    expect(handleNewThread).toHaveBeenLastCalledWith({
      environmentId: "studio",
      projectId: "remote",
    });

    const other = { ...project("other"), environmentId: remote.environmentId };
    _projects.mockReturnValue([project("idle"), remote, other]);
    useUiStateStore.setState({
      sidebarProjectScopeKeys: [projectKey("other", other.environmentId)],
    });
    useSidebarBotMode.setState({ mode: "bots" });
    start();
    expect(handleNewThread).toHaveBeenLastCalledWith({
      environmentId: "studio",
      projectId: "other",
    });
  });
});
