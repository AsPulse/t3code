import { ArrowLeftIcon, ArrowRightIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { cn } from "../lib/utils";
import { canNavigateHistory, navigateHistory } from "../navigationHistory";
import {
  listenForTrackpadSwipes,
  SWIPE_TRIGGER_DISTANCE,
  type SwipeDirection,
} from "./trackpadSwipe";

type SwipeBounds = { left: number; top: number; width: number; height: number };
type SwipeIndicatorState = {
  direction: SwipeDirection;
  progress: number;
  y: number;
  bounds: SwipeBounds;
  tracking: boolean;
};

function readMainContentBounds(): SwipeBounds {
  const main = document.querySelector('[data-slot="sidebar-inset"]');
  if (!main) return { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
  const { left, top, width, height } = main.getBoundingClientRect();
  return { left, top, width, height };
}

/** Two-finger horizontal trackpad swipes go back and forward, like a browser. */
export function HistorySwipeNavigation() {
  const [swipe, setSwipe] = useState<SwipeIndicatorState | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the indicator follows wheel gestures claimed by history
  useEffect(() => {
    const hideIndicator = () =>
      setSwipe((current) => (current === null ? null : { ...current, tracking: false }));
    return listenForTrackpadSwipes(({ path, direction, clientY }) => {
      if (
        path.some(
          (node) => node instanceof Element && node.hasAttribute("data-sidebar-space-swipe"),
        ) ||
        !canNavigateHistory(direction)
      ) {
        return null;
      }
      const bounds = readMainContentBounds();
      return {
        update(distance) {
          setSwipe({
            direction,
            progress: Math.min(1, distance / SWIPE_TRIGGER_DISTANCE),
            y: clientY,
            bounds,
            tracking: true,
          });
        },
        release(distance) {
          if (distance >= SWIPE_TRIGGER_DISTANCE) navigateHistory(direction);
          hideIndicator();
        },
        cancel: hideIndicator,
      };
    });
  }, []);

  return swipe === null ? null : <SwipeIndicator {...swipe} />;
}

// A circle pinned to the edge of the main content that peeks in up to half its width.
function SwipeIndicator({ direction, progress, y, bounds, tracking }: SwipeIndicatorState) {
  const armed = progress >= 1;
  const Icon = direction === "back" ? ArrowLeftIcon : ArrowRightIcon;
  const hidden = 100 - progress * 50;
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed z-100 overflow-hidden"
      style={bounds}
    >
      <div
        className={cn(
          "absolute flex size-14 items-center rounded-full bg-muted text-foreground dark:bg-black dark:text-white",
          direction === "back" ? "left-0 justify-end pr-2" : "right-0 justify-start pl-2",
          !tracking && "transition-[opacity,transform] duration-200 ease-out",
        )}
        style={{
          top: `clamp(0px, calc(${y - bounds.top}px - 1.75rem), calc(100% - 3.5rem))`,
          opacity: tracking ? 1 : 0,
          transform: `translateX(${direction === "back" ? -hidden : hidden}%)`,
        }}
      >
        <Icon
          className={cn(
            "size-4 transition-opacity duration-100",
            armed ? "opacity-100" : "opacity-40",
          )}
        />
      </div>
    </div>
  );
}
