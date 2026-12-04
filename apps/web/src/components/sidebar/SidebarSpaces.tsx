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
const PANE_SWITCH_THRESHOLD = 0.15;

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

  function syncModeFromSettledScroll(viewport: HTMLDivElement) {
    const width = viewport.clientWidth;
    if (width === 0) return;
    const progress = (viewport.scrollLeft - (mode === "bots" ? width : 0)) / width;
    const direction = progress > 0 ? "bots" : "work";
    const nextMode = Math.abs(progress) >= PANE_SWITCH_THRESHOLD ? direction : mode;
    if (nextMode === mode) scrollToPane(viewport, mode);
    else setSidebarBotMode(nextMode);
  }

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
            className="flex min-h-0 min-w-0 flex-1 overflow-x-auto overflow-y-hidden overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            onScrollEnd={(event) => syncModeFromSettledScroll(event.currentTarget)}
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
