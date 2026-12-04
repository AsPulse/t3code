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

function whenLaidOut(element: HTMLElement, run: () => void): (() => void) | undefined {
  if (element.clientWidth > 0) {
    run();
    return undefined;
  }
  const stop = observeResize(element, () => {
    if (element.clientWidth === 0) return;
    stop();
    run();
  });
  return stop;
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
  const alignedViewport = useRef<HTMLDivElement | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aligns the scrollport before paint on mount and when a command changes spaces
  useLayoutEffect(() => {
    const viewport = hasBotWorkspace ? viewportRef.current : null;
    if (viewport === null) {
      alignedViewport.current = null;
      return;
    }
    const align = () => {
      const left = mode === "bots" ? viewport.clientWidth : 0;
      const instant =
        alignedViewport.current !== viewport ||
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      alignedViewport.current = viewport;
      if (Math.abs(viewport.scrollLeft - left) < 1) return;
      viewport.scrollTo({ left, behavior: instant ? "instant" : "smooth" });
    };

    if (viewport.clientWidth === 0) alignedViewport.current = null;
    return whenLaidOut(viewport, align);
  }, [hasBotWorkspace, mode]);

  function syncModeFromSettledScroll(viewport: HTMLDivElement) {
    if (viewport.clientWidth === 0) return;
    setSidebarBotMode(Math.round(viewport.scrollLeft / viewport.clientWidth) < 1 ? "work" : "bots");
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
            className="flex min-h-0 min-w-0 flex-1 snap-x snap-mandatory overflow-x-auto overflow-y-hidden overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            onScrollEnd={(event) => syncModeFromSettledScroll(event.currentTarget)}
          >
            {panes.map((pane) => (
              <div
                key={pane}
                data-sidebar-pane={pane}
                inert={pane !== mode}
                className="flex w-full min-w-0 shrink-0 snap-start snap-always flex-col"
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
