import { useLayoutEffect, useRef, type ComponentProps, type ReactNode } from "react";

import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useStableCallback } from "../../hooks/useStableCallback";
import {
  listenForTrackpadSwipes,
  SWIPE_TRIGGER_DISTANCE,
  type SwipeSession,
  type SwipeStart,
} from "../trackpadSwipe";
import { SidebarContent } from "../ui/sidebar";
import type { SidebarBotMode } from "./sidebarBots";

const motionOptions = { duration: 200, easing: "ease-out" };

type SpaceMotionProps = {
  mode: SidebarBotMode;
  onModeChange: (mode: SidebarBotMode) => void;
};

export function SidebarSpaceSwipe({
  enabled,
  mode,
  onModeChange,
  ...contentProps
}: ComponentProps<typeof SidebarContent> & SpaceMotionProps & { enabled: boolean }) {
  const content = <SidebarContent {...contentProps} />;
  return enabled ? (
    <SwipeContent mode={mode} onModeChange={onModeChange}>
      {content}
    </SwipeContent>
  ) : (
    content
  );
}

function SwipeContent({
  mode,
  onModeChange,
  children,
}: SpaceMotionProps & { children: ReactNode }) {
  const contentRef = useRef<HTMLDivElement>(null);
  const previousMode = useRef(mode);
  const activeSwipe = useRef<SwipeSession | null>(null);
  const animation = useRef<Animation | null>(null);
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const claim = useStableCallback(({ path, direction }: SwipeStart): SwipeSession | null => {
    const element = contentRef.current;
    const region = element?.closest("[data-sidebar-space-swipe]");
    if (!element || !region || !path.includes(region)) return null;

    const targetMode = direction === "forward" ? "bots" : "work";
    const canChangeMode = targetMode !== mode;
    const sign = direction === "forward" ? -1 : 1;
    const session: SwipeSession = {
      update(distance) {
        if (reducedMotion || activeSwipe.current !== session) return;
        const offset = canChangeMode ? distance : Math.min(24, distance * 0.2);
        element.style.transform = `translateX(${sign * offset}px)`;
      },
      release(distance) {
        if (activeSwipe.current !== session) return;
        if (!canChangeMode || distance < SWIPE_TRIGGER_DISTANCE) return session.cancel();
        activeSwipe.current = null;
        onModeChange(targetMode);
      },
      cancel() {
        if (activeSwipe.current !== session) return;
        activeSwipe.current = null;
        if (!element.style.transform) return;
        const settle = element.animate(
          [{ transform: element.style.transform }, { transform: "none" }],
          { ...motionOptions, fill: "forwards" },
        );
        animation.current = settle;
        settle.onfinish = () => {
          if (animation.current !== settle) return;
          element.style.removeProperty("transform");
          settle.cancel();
          animation.current = null;
        };
      },
    };
    animation.current?.cancel();
    animation.current = null;
    activeSwipe.current = session;
    return session;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- plays the new space's entrance before the browser paints it
  useLayoutEffect(() => {
    const element = contentRef.current;
    if (!element) return;
    if (previousMode.current !== mode && !reducedMotion) {
      animation.current = element.animate(
        [
          { transform: `translateX(${mode === "bots" ? 36 : -36}px)`, opacity: 0 },
          { transform: "none", opacity: 1 },
        ],
        motionOptions,
      );
    }
    previousMode.current = mode;
    return () => {
      activeSwipe.current = null;
      animation.current?.cancel();
      animation.current = null;
      element.style.removeProperty("transform");
    };
  }, [mode, reducedMotion]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the sidebar's gesture claim for the lifetime of its DOM
  useLayoutEffect(() => listenForTrackpadSwipes(claim), [claim]);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-x-clip">
      <div ref={contentRef} className="flex min-h-0 flex-1 flex-col">
        {children}
      </div>
    </div>
  );
}
