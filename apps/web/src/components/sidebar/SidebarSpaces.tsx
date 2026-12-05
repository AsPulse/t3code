import {
  partitionThreads,
  type BotWorkspaceIndex,
} from "@t3tools/client-runtime/state/bot-workspace";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { useLayoutEffect, useRef, type ComponentType, type CSSProperties } from "react";

import { isElectron } from "../../env";
import { useSidebarProjectGroups } from "../../hooks/useSidebarProjectGroups";
import { cn } from "../../lib/utils";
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
import {
  advanceSpaceSwipe,
  GAP_MS,
  SPACE_TRANSITION_MS,
  spaceSwipeEasing,
  type SpaceSwipe,
} from "./spaceSwipe";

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
const trackTiming: CSSProperties & Record<`--${string}`, string> = {
  "--sidebar-space-duration": `${SPACE_TRANSITION_MS}ms`,
  "--sidebar-space-easing": spaceSwipeEasing({
    distance: 1,
    velocity: 0,
    duration: SPACE_TRANSITION_MS,
  }),
};

function clearSwipeTransform(track: HTMLDivElement) {
  track.style.transform = "";
  if (track.style.transition === "none") {
    // A full-width input can already be at the destination before its class commits.
    track.getBoundingClientRect();
    track.style.transition = "";
  }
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
  const trackRef = useRef<HTMLDivElement>(null);
  const swipeRef = useRef<SpaceSwipe>({ kind: "idle" });
  const swipeDestinationRef = useRef<SidebarBotMode | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the inline transform must survive until the destination class commits
  useLayoutEffect(() => {
    const track = trackRef.current;
    const swipe = swipeRef.current;
    if (track !== null && (swipe.kind !== "tracking" || swipe.mode !== mode)) {
      if (swipeDestinationRef.current !== mode) track.style.transition = "";
      swipeDestinationRef.current = null;
      clearSwipeTransform(track);
    }
  }, [mode]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- horizontal wheel input needs a non-passive listener to prevent native navigation
  useLayoutEffect(() => {
    const viewport = hasBotWorkspace ? viewportRef.current : null;
    const track = trackRef.current;
    if (viewport === null || track === null) return;
    let timer: number | undefined;

    const updateSwipe = (input: Parameters<typeof advanceSpaceSwipe>[1], width: number) => {
      const mode = useSidebarBotMode.getState().mode;
      const { swipe, release } = advanceSpaceSwipe(swipeRef.current, input, width, mode);
      swipeRef.current = swipe;
      const position = swipe.kind === "tracking" ? swipe : release;
      if (position === null) return;

      const left = (mode === "bots" ? width : 0) + position.offset;
      track.style.transition = "none";
      track.style.transform = `translateX(${-left}px)`;
      if (swipe.kind === "tracking" || release === null) return;

      const destination = release.mode === "bots" ? width : 0;
      const distance = Math.abs(destination - left);
      if (distance > 0 && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        // Without a layout read, Chromium can start the transition at the previous wheel position.
        track.getBoundingClientRect();
        const easing = spaceSwipeEasing({
          distance,
          velocity: release.velocity,
          duration: SPACE_TRANSITION_MS,
        });
        track.style.transition = `transform ${SPACE_TRANSITION_MS}ms ${easing}`;
      }
      if (release.mode === mode) {
        clearSwipeTransform(track);
      } else {
        swipeDestinationRef.current = release.mode;
        setSidebarBotMode(release.mode);
      }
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
      const swipe = swipeRef.current;
      if (swipe.kind === "tracking" || swipe.kind === "released") event.preventDefault();
      window.clearTimeout(timer);
      timer = window.setTimeout(
        () => updateSwipe({ time: time + GAP_MS }, viewport.clientWidth),
        GAP_MS,
      );
    };

    const clearSwipeTransition = (event: TransitionEvent) => {
      // A queued cancellation from an earlier gesture can arrive during a newer transition.
      if (
        event.target === track &&
        event.propertyName === "transform" &&
        track.style.transitionProperty === "transform" &&
        !track
          .getAnimations()
          .some(
            (animation) =>
              animation instanceof CSSTransition &&
              animation.transitionProperty === "transform" &&
              animation.playState !== "finished",
          )
      ) {
        track.style.transition = "";
      }
    };

    viewport.addEventListener("wheel", onWheel, { passive: false });
    track.addEventListener("transitionend", clearSwipeTransition);
    track.addEventListener("transitioncancel", clearSwipeTransition);
    return () => {
      viewport.removeEventListener("wheel", onWheel);
      track.removeEventListener("transitionend", clearSwipeTransition);
      track.removeEventListener("transitioncancel", clearSwipeTransition);
      window.clearTimeout(timer);
      swipeRef.current = { kind: "idle" };
      swipeDestinationRef.current = null;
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
            className="flex min-h-0 min-w-0 flex-1 overflow-hidden overscroll-x-contain"
          >
            <div
              ref={trackRef}
              data-sidebar-spaces-track=""
              style={trackTiming}
              className={cn(
                "flex w-[200%] shrink-0 transition-transform duration-(--sidebar-space-duration) ease-(--sidebar-space-easing) motion-reduce:transition-none!",
                mode === "bots" ? "transform-[translateX(-50%)]" : "transform-[translateX(0)]",
              )}
            >
              {panes.map((pane) => (
                <div
                  key={pane}
                  data-sidebar-pane={pane}
                  inert={pane !== mode}
                  className="flex w-1/2 min-w-0 shrink-0 flex-col"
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
          </div>
        </>
      ) : (
        <Pane {...paneProps} pane="work" active threads={botPartition.work} />
      )}
      <SidebarChromeFooter />
    </SidebarFolderDrop>
  );
}
