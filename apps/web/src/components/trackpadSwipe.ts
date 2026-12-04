import { isMacPlatform } from "../lib/utils";

export const SWIPE_TRIGGER_DISTANCE = 120;
// Movement needed before the gesture picks an axis; first events are often diagonal.
const SWIPE_AXIS_LOCK_DISTANCE = 8;
// Vertical scrolls drift sideways, so a swipe's horizontal travel must clearly dominate once
// it has moved far enough for its direction to be more than noise.
const SWIPE_HORIZONTAL_DOMINANCE = 2;
const SWIPE_DOMINANCE_DISTANCE = 30;
const MOMENTUM_SAMPLE_SIZE = 5;
const WHEEL_IDLE_MS = 150;

export type SwipeDirection = "back" | "forward";
export type SwipeStart = {
  path: readonly EventTarget[];
  direction: SwipeDirection;
  clientY: number;
};
export interface SwipeSession {
  update(distance: number): void;
  release(distance: number): void;
  cancel(): void;
}
type SwipeClaim = (start: SwipeStart) => SwipeSession | null;
type SwipeGesture =
  | { kind: "pending"; path: EventTarget[]; clientY: number; sumX: number; sumY: number }
  | {
      kind: "tracking";
      claim: SwipeClaim;
      session: SwipeSession;
      direction: SwipeDirection;
      distance: number;
      deltas: number[];
      travelX: number;
      travelY: number;
    }
  // Not a swipe, or one already decided: the rest of its events are ignored.
  | { kind: "ignored" };

// The composed path reaches scrollers whose shadow host retargets the wheel event.
function hasHorizontalScroller(path: readonly EventTarget[]): boolean {
  for (const element of path) {
    if (!(element instanceof Element) || element.scrollWidth <= element.clientWidth) continue;
    const { overflowX } = getComputedStyle(element);
    if (overflowX !== "auto" && overflowX !== "scroll") continue;
    return true;
  }
  return false;
}

function isVerticalScroll(travelX: number, travelY: number): boolean {
  return (
    travelX + travelY >= SWIPE_DOMINANCE_DISTANCE && travelX <= SWIPE_HORIZONTAL_DOMINANCE * travelY
  );
}

function lockSwipeAxis(
  { path, sumX, sumY, clientY }: Extract<SwipeGesture, { kind: "pending" }>,
  claims: ReadonlySet<SwipeClaim>,
): Exclude<SwipeGesture, { kind: "pending" }> {
  const travelX = Math.abs(sumX);
  const travelY = Math.abs(sumY);
  if (travelX <= travelY || isVerticalScroll(travelX, travelY)) return { kind: "ignored" };
  // Preview contents can scroll in another document or on the server, outside this DOM.
  if (
    path.some(
      (node) =>
        node instanceof Element &&
        node.matches(
          '[role="dialog"], [role="alertdialog"], [data-preview-panel-mode], [data-preview-viewport], [data-server-browser-surface]',
        ),
    ) ||
    hasHorizontalScroller(path)
  ) {
    return { kind: "ignored" };
  }
  const direction = sumX < 0 ? "back" : "forward";
  for (const claim of claims) {
    const session = claim({ path, direction, clientY });
    if (session) {
      return {
        kind: "tracking",
        claim,
        session,
        direction,
        distance: travelX,
        deltas: [],
        travelX,
        travelY,
      };
    }
  }
  return { kind: "ignored" };
}

/**
 * macOS momentum after the fingers lift decays by a near-constant ratio per
 * event; finger movement is noisier. Deltas are signed along the swipe.
 */
export function isMomentumTail(deltas: readonly number[]): boolean {
  if (deltas.length < MOMENTUM_SAMPLE_SIZE) return false;
  const recent = deltas.slice(-MOMENTUM_SAMPLE_SIZE);
  if (recent.some((delta) => delta <= 0)) return false;
  const ratios = recent.slice(1).map((delta, index) => delta / recent[index]!);
  return (
    ratios.every((ratio) => ratio >= 0.7 && ratio < 1) &&
    Math.max(...ratios) - Math.min(...ratios) < 0.1
  );
}

let subscribe: ReturnType<typeof attachTrackpadListener> | undefined;

export function listenForTrackpadSwipes(claim: SwipeClaim): () => void {
  // On Windows and Linux a mouse tilt wheel is indistinguishable from a trackpad swipe.
  if (!isMacPlatform(navigator.platform)) return () => {};
  subscribe ??= attachTrackpadListener();
  return subscribe(claim);
}

function attachTrackpadListener() {
  const claims = new Set<SwipeClaim>();
  let gesture: SwipeGesture | null = null;
  let idleTimer: number | undefined;
  const bridge = window.desktopBridge;
  const cancel = () => {
    const active = gesture;
    gesture = { kind: "ignored" };
    if (active?.kind === "tracking") active.session.cancel();
  };
  const release = () => {
    const active = gesture;
    gesture = { kind: "ignored" };
    if (active?.kind === "tracking") active.session.release(active.distance);
  };
  const endScroll = () => {
    if (gesture?.kind === "tracking") release();
    gesture = null;
  };
  // Chromium brackets each trackpad scroll, momentum included, with these.
  const unsubscribeScrollBegin = bridge?.onTrackpadScrollBegin(() => {
    if (gesture?.kind === "ignored") gesture = null;
  });
  const unsubscribeScrollEnd = bridge?.onTrackpadScrollEnd(endScroll);
  const onWheel = (event: WheelEvent) => {
    // Regular browser WheelEvents expose no scroll phase, including when there is no inertia.
    if (!bridge) {
      window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(endScroll, WHEEL_IDLE_MS);
    }
    if (event.shiftKey) return cancel();
    if (gesture === null) {
      gesture =
        event.ctrlKey || event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL
          ? { kind: "ignored" }
          : {
              kind: "pending",
              path: event.composedPath(),
              clientY: event.clientY,
              sumX: 0,
              sumY: 0,
            };
    }
    if (gesture.kind === "ignored") return;
    if (gesture.kind === "pending") {
      gesture.sumX += event.deltaX;
      gesture.sumY += event.deltaY;
      if (Math.abs(gesture.sumX) + Math.abs(gesture.sumY) < SWIPE_AXIS_LOCK_DISTANCE) return;
      gesture = lockSwipeAxis(
        { ...gesture, path: [...gesture.path, ...event.composedPath()] },
        claims,
      );
      if (gesture.kind === "ignored") return;
    } else {
      const delta = gesture.direction === "back" ? -event.deltaX : event.deltaX;
      if (event.deltaX === 0 && event.deltaY === 0) return release();
      gesture.travelX += Math.abs(event.deltaX);
      gesture.travelY += Math.abs(event.deltaY);
      if (isVerticalScroll(gesture.travelX, gesture.travelY)) return cancel();
      gesture.deltas = [...gesture.deltas.slice(1 - MOMENTUM_SAMPLE_SIZE), delta];
      if (isMomentumTail(gesture.deltas)) return release();
      gesture.distance = Math.max(0, gesture.distance + delta);
    }
    gesture.session.update(gesture.distance);
  };
  window.addEventListener("wheel", onWheel, { capture: true, passive: true });

  return (claim: SwipeClaim) => {
    claims.add(claim);
    return () => {
      claims.delete(claim);
      if (gesture?.kind === "tracking" && gesture.claim === claim) cancel();
      if (claims.size > 0) return;
      window.clearTimeout(idleTimer);
      unsubscribeScrollBegin?.();
      unsubscribeScrollEnd?.();
      window.removeEventListener("wheel", onWheel, { capture: true });
      subscribe = undefined;
    };
  };
}
