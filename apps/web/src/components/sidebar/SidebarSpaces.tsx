import {
  partitionThreads,
  type BotWorkspaceIndex,
} from "@t3tools/client-runtime/state/bot-workspace";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { type HistoryState, useRouter } from "@tanstack/react-router";
import { useLayoutEffect, useRef, useState, type ComponentType } from "react";

import { isElectron } from "../../env";
import { useSidebarProjectGroups } from "../../hooks/useSidebarProjectGroups";
import { useStableCallback } from "../../hooks/useStableCallback";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { useQuietThreadShells } from "../../state/entities";
import { useUiStateStore } from "../../uiStateStore";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useThreadSelectionStore } from "../../threadSelectionStore";
import { useSidebarMobile } from "../ui/sidebar";
import type { SidebarRouteReveal } from "./routeReveal";
import { SidebarBotBar } from "./SidebarBotBar";
import {
  openBotWorkspaceSettings,
  setSidebarBotMode,
  useBotWorkspaceIndex,
  useSidebarBotMode,
  type SidebarBotMode,
} from "./sidebarBots";
import { SidebarChromeFooter, SidebarChromeHeader } from "./SidebarChrome";
import { SidebarFolderDrop } from "./SidebarFolderDrop";
import {
  advanceSpaceSwipe,
  advanceSpaceSpring,
  createSpaceSwipe,
  finishSpaceSpring,
  releaseSpaceSwipe,
  spaceSwipeReleaseDelay,
  switchSpacePage,
  type SpaceSwipe,
} from "./spaceSwipe";

export interface SidebarPaneProps {
  readonly routeReveal: SidebarRouteReveal;
  readonly pane: SidebarBotMode;
  readonly active: boolean;
  readonly botIndex: BotWorkspaceIndex;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly projectGroups: readonly SidebarProjectSnapshot[];
  readonly navigateToThread: (threadRef: ScopedThreadRef, state?: HistoryState) => Promise<void>;
  readonly threadSearchQuery: string;
  readonly setThreadSearchQuery: (query: string) => void;
}

const panes = ["work", "bots"] as const;

export function SidebarSpaces({
  routeReveal,
  Pane,
}: {
  routeReveal: SidebarRouteReveal;
  Pane: ComponentType<SidebarPaneProps>;
}) {
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const excludedIds = useUiStateStore((store) => store.sidebarExcludedEnvironmentIds);
  const excludedEnvironmentIds = new Set(excludedIds);
  const botIndex = useBotWorkspaceIndex(excludedEnvironmentIds);
  const projectGroups = useSidebarProjectGroups(excludedEnvironmentIds);
  const mode = useSidebarBotMode((state) => state.mode);
  const hasBotWorkspace = botIndex.workspaces.length > 0;
  const activePane = hasBotWorkspace ? mode : "work";
  const [searchQueries, setSearchQueries] = useState({ work: "", bots: "" });
  const threads = useQuietThreadShells(searchQueries[activePane].trim().length > 0);
  const allThreads =
    excludedEnvironmentIds.size === 0
      ? threads
      : threads.filter((thread) => !excludedEnvironmentIds.has(thread.environmentId));
  const botPartition = partitionThreads(botIndex, allThreads);
  const viewportRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the pager owns its transform and needs a non-passive wheel listener
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const track = trackRef.current;
    if (!hasBotWorkspace || viewport === null || track === null) return;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let state = createSpaceSwipe(useSidebarBotMode.getState().mode === "bots" ? 1 : 0);
    let timer: number | undefined;
    let frame: number | undefined;

    const paint = (position: number) => {
      track.style.transform = `translateX(${-50 * position}%)`;
    };
    paint(state.motion.position);

    const update = (next: SpaceSwipe) => {
      const previous = state;
      state =
        next.motion.kind === "settling" && reducedMotion.matches ? finishSpaceSpring(next) : next;
      if (state.motion.position !== previous.motion.position) paint(state.motion.position);
      if (state.motion.kind === "settling") {
        if (frame === undefined) {
          frame = window.requestAnimationFrame(() => {
            frame = undefined;
            update(advanceSpaceSpring(state, performance.now()));
          });
        }
      } else if (frame !== undefined) {
        window.cancelAnimationFrame(frame);
        frame = undefined;
      }
      if (state.page !== previous.page) {
        const target = panes[state.page];
        if (useSidebarBotMode.getState().mode !== target) setSidebarBotMode(target);
      }
    };

    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      const width = viewport.clientWidth;
      if (width === 0) return;
      const { state: next, handled } = advanceSpaceSwipe(state, event, width, performance.now());
      if (handled) event.preventDefault();
      if (next.gesture !== state.gesture) {
        window.clearTimeout(timer);
        const delay = spaceSwipeReleaseDelay(next.gesture);
        timer =
          delay === null
            ? undefined
            : window.setTimeout(() => {
                timer = undefined;
                update(releaseSpaceSwipe(state, viewport.clientWidth, performance.now()));
              }, delay);
      }
      update(next);
    };

    const onMotionPreferenceChange = () => {
      if (reducedMotion.matches && state.motion.kind === "settling")
        update(finishSpaceSpring(state));
    };
    const unsubscribe = useSidebarBotMode.subscribe(({ mode }) => {
      const page = mode === "bots" ? 1 : 0;
      if (page !== state.page) update(switchSpacePage(state, page, performance.now()));
    });

    viewport.addEventListener("wheel", onWheel, { passive: false });
    reducedMotion.addEventListener("change", onMotionPreferenceChange);
    return () => {
      unsubscribe();
      viewport.removeEventListener("wheel", onWheel);
      reducedMotion.removeEventListener("change", onMotionPreferenceChange);
      window.clearTimeout(timer);
      if (frame !== undefined) window.cancelAnimationFrame(frame);
    };
  }, [hasBotWorkspace]);

  const navigateToThread = useStableCallback((threadRef: ScopedThreadRef, state?: HistoryState) => {
    const selection = useThreadSelectionStore.getState();
    if (selection.selectedThreadKeys.size > 0) selection.clearSelection();
    if (isMobile) setOpenMobile(false);
    return router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(threadRef),
      ...(state ? { state } : {}),
    });
  });
  const addBot = useStableCallback((workspace: BotWorkspaceIndex["workspaces"][number]) =>
    openBotWorkspaceSettings(router, projectGroups, workspace, () => {
      if (isMobile) setOpenMobile(false);
    }),
  );
  const renderPane = (pane: SidebarBotMode) => (
    <Pane
      routeReveal={routeReveal}
      pane={pane}
      active={pane === activePane}
      botIndex={botIndex}
      threads={pane === "work" ? botPartition.work : botPartition.botTasks}
      projectGroups={projectGroups}
      navigateToThread={navigateToThread}
      threadSearchQuery={searchQueries[pane]}
      setThreadSearchQuery={(query) =>
        setSearchQueries((queries) => ({ ...queries, [pane]: query }))
      }
    />
  );

  return (
    <SidebarFolderDrop>
      <SidebarChromeHeader isElectron={isElectron} />
      {hasBotWorkspace ? (
        <>
          <SidebarBotBar
            index={botIndex}
            mode={mode}
            threads={allThreads}
            botTasks={botPartition.botTasks}
            onModeChange={setSidebarBotMode}
            onOpenBot={navigateToThread}
            onAddBot={addBot}
          />
          <div
            ref={viewportRef}
            data-sidebar-spaces=""
            className="flex min-h-0 min-w-0 flex-1 overflow-clip overscroll-x-contain"
          >
            <div ref={trackRef} data-sidebar-spaces-track="" className="flex w-[200%] shrink-0">
              {panes.map((pane) => (
                <div
                  key={pane}
                  data-sidebar-pane={pane}
                  inert={pane !== mode}
                  className="flex w-1/2 min-w-0 shrink-0 flex-col"
                >
                  {renderPane(pane)}
                </div>
              ))}
            </div>
          </div>
        </>
      ) : (
        renderPane("work")
      )}
      <SidebarChromeFooter isElectron={isElectron} />
    </SidebarFolderDrop>
  );
}
