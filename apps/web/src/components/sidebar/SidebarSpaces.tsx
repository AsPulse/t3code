import {
  partitionThreads,
  type BotWorkspaceIndex,
} from "@t3tools/client-runtime/state/bot-workspace";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { useLayoutEffect, useRef, type ComponentType } from "react";

import { isElectron } from "../../env";
import { useSidebarProjectGroups } from "../../hooks/useSidebarProjectGroups";
import { observeResize } from "../../lib/observeResize";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { useQuietThreadShells } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useThreadSelectionStore } from "../../threadSelectionStore";
import { useSidebar } from "../ui/sidebar";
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
import { advanceSpaceSwipe, GAP_MS, type SpaceSwipe } from "./spaceSwipe";

export interface SidebarPaneProps {
  readonly routeReveal: SidebarRouteReveal;
  readonly pane: SidebarBotMode;
  readonly active: boolean;
  readonly botIndex: BotWorkspaceIndex;
  readonly allThreads: readonly EnvironmentThreadShell[];
  readonly threads: readonly EnvironmentThreadShell[];
  readonly projectGroups: readonly SidebarProjectSnapshot[];
  readonly navigateToThread: (threadRef: ScopedThreadRef) => Promise<void>;
}

const panes = ["work", "bots"] as const;

function scrollToPane(viewport: HTMLDivElement, mode: SidebarBotMode, behavior?: ScrollBehavior) {
  const left = mode === "bots" ? viewport.clientWidth : 0;
  if (Math.abs(viewport.scrollLeft - left) < 1) return;
  viewport.scrollTo({
    left,
    behavior:
      behavior ??
      (window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth"),
  });
}

export function SidebarSpaces({
  routeReveal,
  Pane,
}: {
  routeReveal: SidebarRouteReveal;
  Pane: ComponentType<SidebarPaneProps>;
}) {
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebar();
  const botIndex = useBotWorkspaceIndex();
  const allThreads = useQuietThreadShells();
  const botPartition = partitionThreads(botIndex, allThreads);
  const projectGroups = useSidebarProjectGroups();
  const mode = useSidebarBotMode((state) => state.mode);
  const hasBotWorkspace = botIndex.workspaces.length > 0;
  const viewportRef = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the pane offset depends on layout and must match before paint
  useLayoutEffect(() => {
    const viewport = hasBotWorkspace ? viewportRef.current : null;
    if (viewport === null) return;
    const align = () => scrollToPane(viewport, useSidebarBotMode.getState().mode, "instant");
    align();
    return observeResize(viewport, align);
  }, [hasBotWorkspace]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sidebar commands can change the mode independently of the scrollport
  useLayoutEffect(() => {
    const viewport = hasBotWorkspace ? viewportRef.current : null;
    if (viewport !== null) scrollToPane(viewport, mode);
  }, [hasBotWorkspace, mode]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- horizontal wheel input needs a non-passive listener to prevent native navigation
  useLayoutEffect(() => {
    const viewport = hasBotWorkspace ? viewportRef.current : null;
    if (viewport === null) return;
    let swipe: SpaceSwipe = { kind: "idle" };
    let timer: number | undefined;

    const updateSwipe = (input: Parameters<typeof advanceSpaceSwipe>[1], width: number) => {
      const mode = useSidebarBotMode.getState().mode;
      const update = advanceSpaceSwipe(swipe, input, width, mode);
      swipe = update.swipe;
      if (update.release === null) return;
      if (update.release.mode === mode) scrollToPane(viewport, mode);
      else setSidebarBotMode(update.release.mode);
    };

    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      const width = viewport.clientWidth;
      if (width === 0) return;
      const { deltaMode, timeStamp: time } = event;
      const unit =
        deltaMode === WheelEvent.DOM_DELTA_LINE
          ? 16
          : deltaMode === WheelEvent.DOM_DELTA_PAGE
            ? width
            : 1;
      updateSwipe({ time, deltaX: event.deltaX * unit, deltaY: event.deltaY * unit }, width);
      if (swipe.kind === "tracking" || swipe.kind === "released") event.preventDefault();
      if (swipe.kind === "tracking") {
        viewport.scrollLeft = (swipe.mode === "bots" ? width : 0) + swipe.offset;
      }
      window.clearTimeout(timer);
      timer = window.setTimeout(
        () => updateSwipe({ time: time + GAP_MS }, viewport.clientWidth),
        GAP_MS,
      );
    };

    viewport.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      viewport.removeEventListener("wheel", onWheel);
      window.clearTimeout(timer);
    };
  }, [hasBotWorkspace]);

  const navigateToThread = (threadRef: ScopedThreadRef) => {
    const selection = useThreadSelectionStore.getState();
    if (selection.selectedThreadKeys.size > 0) selection.clearSelection();
    if (isMobile) setOpenMobile(false);
    return router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(threadRef),
    });
  };
  const paneProps = { routeReveal, botIndex, allThreads, projectGroups, navigateToThread };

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
            onAddBot={(workspace) =>
              openBotWorkspaceSettings(router, projectGroups, workspace, () => {
                if (isMobile) setOpenMobile(false);
              })
            }
          />
          <div
            ref={viewportRef}
            data-sidebar-spaces=""
            className="flex min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-hidden overscroll-x-contain"
          >
            {panes.map((pane) => (
              <div
                key={pane}
                data-sidebar-pane={pane}
                inert={pane !== mode}
                className="flex w-full min-w-0 shrink-0 flex-col"
              >
                <Pane
                  {...paneProps}
                  pane={pane}
                  active={pane === mode}
                  threads={pane === "work" ? botPartition.work : botPartition.botTasks}
                />
              </div>
            ))}
          </div>
        </>
      ) : (
        <Pane {...paneProps} pane="work" active threads={botPartition.work} />
      )}
      <SidebarChromeFooter />
    </SidebarFolderDrop>
  );
}
