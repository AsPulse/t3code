import {
  partitionThreads,
  type BotWorkspaceIndex,
} from "@t3tools/client-runtime/state/bot-workspace";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef, ScrollInputKind } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { useLayoutEffect, useRef, type ComponentType } from "react";

import { isElectron } from "../../env";
import { useSidebarProjectGroups } from "../../hooks/useSidebarProjectGroups";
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
  advanceSpaceSpring,
  createSpaceSwipe,
  finishSpaceSpring,
  releaseSpaceSwipe,
  spaceSwipeReleaseDelay,
  startsPreciseSpaceSwipe,
  switchSpacePage,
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
const SCROLL_INPUT_TIMEOUT_MS = 50;

type BufferedWheel = { event: WheelEvent; width: number; receivedAt: number };
type ScrollInputQuery = {
  wheels: BufferedWheel[];
  timeout: number;
  kind: ScrollInputKind | undefined;
};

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
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the pager owns its transform and needs a non-passive wheel listener
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const track = trackRef.current;
    if (!hasBotWorkspace || viewport === null || track === null) return;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const getScrollInputKind = window.desktopBridge?.getScrollInputKind;
    let state = createSpaceSwipe(useSidebarBotMode.getState().mode === "bots" ? 1 : 0);
    let pending: { preview: SpaceSwipe; queries: ScrollInputQuery[] } | undefined;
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

    const applyWheel = (next: SpaceSwipe, bufferedFor = 0) => {
      if (next.gesture !== state.gesture) {
        window.clearTimeout(timer);
        const delay = spaceSwipeReleaseDelay(next.gesture);
        timer =
          delay === null
            ? undefined
            : window.setTimeout(
                () => {
                  timer = undefined;
                  update(releaseSpaceSwipe(state, viewport.clientWidth, performance.now()));
                },
                Math.max(0, delay - bufferedFor),
              );
      }
      update(next);
    };

    const completeQuery = (query: ScrollInputQuery, kind: ScrollInputKind) => {
      if (!pending?.queries.includes(query) || query.kind !== undefined) return;
      query.kind = kind;
      window.clearTimeout(query.timeout);
      // IPC replies may arrive out of order when a new gesture begins before the first reply.
      while (true) {
        const first = pending.queries[0];
        if (first?.kind === undefined) break;
        pending.queries.shift();
        let classification = first.kind;
        for (const wheel of first.wheels) {
          const { event, width, receivedAt } = wheel;
          const next = advanceSpaceSwipe(state, event, width, receivedAt, classification);
          applyWheel(next.state, performance.now() - receivedAt);
          classification = null;
        }
      }
      if (pending.queries.length === 0) {
        pending = undefined;
      } else {
        window.clearTimeout(timer);
        timer = undefined;
      }
    };

    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      const width = viewport.clientWidth;
      if (width === 0) return;
      const receivedAt = performance.now();
      if (
        getScrollInputKind &&
        startsPreciseSpaceSwipe(pending?.preview.gesture ?? state.gesture, event)
      ) {
        window.clearTimeout(timer);
        timer = undefined;
        const query: ScrollInputQuery = {
          wheels: [],
          timeout: window.setTimeout(() => completeQuery(query, null), SCROLL_INPUT_TIMEOUT_MS),
          kind: undefined,
        };
        pending = pending ?? { preview: state, queries: [] };
        pending.queries.push(query);
        const classify = async () => getScrollInputKind();
        void classify().then(
          (kind) => completeQuery(query, kind),
          () => completeQuery(query, null),
        );
      }

      const { state: next, handled } = advanceSpaceSwipe(
        pending?.preview ?? state,
        event,
        width,
        receivedAt,
      );
      if (handled) event.preventDefault();
      const query = pending?.queries.at(-1);
      if (pending && query) {
        // Default scrolling must be cancelled during dispatch, before IPC can answer.
        pending.preview = next;
        query.wheels.push({ event, width, receivedAt });
      } else {
        applyWheel(next);
      }
    };

    const cancelQueries = () => {
      for (const query of pending?.queries ?? []) window.clearTimeout(query.timeout);
      pending = undefined;
    };
    const onMotionPreferenceChange = () => {
      if (reducedMotion.matches && state.motion.kind === "settling")
        update(finishSpaceSpring(state));
    };
    const unsubscribe = useSidebarBotMode.subscribe(({ mode }) => {
      const page = mode === "bots" ? 1 : 0;
      if (page === state.page) return;
      // A manual selection supersedes wheel events that arrived before it.
      cancelQueries();
      update(switchSpacePage(state, page, performance.now()));
    });

    viewport.addEventListener("wheel", onWheel, { passive: false });
    reducedMotion.addEventListener("change", onMotionPreferenceChange);
    return () => {
      unsubscribe();
      viewport.removeEventListener("wheel", onWheel);
      reducedMotion.removeEventListener("change", onMotionPreferenceChange);
      window.clearTimeout(timer);
      cancelQueries();
      if (frame !== undefined) window.cancelAnimationFrame(frame);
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
            <div ref={trackRef} data-sidebar-spaces-track="" className="flex w-[200%] shrink-0">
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
