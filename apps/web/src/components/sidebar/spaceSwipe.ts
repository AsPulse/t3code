import { isMomentumTail } from "../HistorySwipeNavigation";
import type { SidebarBotMode } from "./sidebarBots";

export const GAP_MS = 60;
const AXIS_LOCK_DISTANCE = 8;
const SWITCH_THRESHOLD = 0.1;
const DECELERATION_RATIO = 0.25;

type WheelSample = { time: number; deltaX: number; deltaY: number };
type Tracking = {
  kind: "tracking";
  time: number;
  mode: SidebarBotMode;
  offset: number;
  peak: number;
  deltas: number[];
};
export type SpaceSwipe =
  | { kind: "idle" }
  | { kind: "pending"; time: number; sumX: number; sumY: number }
  | Tracking
  | { kind: "released" | "ignored"; time: number };

type Release = { time: number; offset: number; mode: SidebarBotMode };

function releaseSwipe(swipe: Tracking, time: number, width: number): Release {
  const { mode, offset } = swipe;
  const destination =
    width > 0 && Math.abs(offset) >= width * SWITCH_THRESHOLD
      ? mode === "work"
        ? "bots"
        : "work"
      : mode;
  return { time, offset, mode: destination };
}

export function advanceSpaceSwipe(
  previous: SpaceSwipe,
  input: WheelSample | { time: number },
  width: number,
  currentMode: SidebarBotMode,
): { swipe: SpaceSwipe; release: Release | null } {
  const { time } = input;
  const gap = previous.kind !== "idle" && time >= previous.time + GAP_MS;
  const release =
    gap && previous.kind === "tracking" && previous.mode === currentMode
      ? releaseSwipe(previous, previous.time + GAP_MS, width)
      : null;
  const swipe: SpaceSwipe = gap ? { kind: "idle" } : previous;
  if (!("deltaX" in input)) return { swipe, release };
  if (swipe.kind === "released" || swipe.kind === "ignored") {
    return { swipe: { kind: swipe.kind, time }, release };
  }

  const mode = release?.mode ?? currentMode;
  const direction = mode === "work" ? 1 : -1;
  const delta = direction * input.deltaX;
  let peak = Math.max(0, delta);
  let deltas: number[] = [];
  let nextOffset: number;
  if (swipe.kind === "tracking") {
    if (swipe.mode !== mode) return { swipe: { kind: "ignored", time }, release };
    deltas = [...swipe.deltas.slice(-4), delta];
    if (isMomentumTail(deltas)) {
      return { swipe: { kind: "released", time }, release: releaseSwipe(swipe, time, width) };
    }
    peak = Math.max(swipe.peak, delta);
    nextOffset = swipe.offset + input.deltaX;
  } else {
    const sumX = input.deltaX + (swipe.kind === "pending" ? swipe.sumX : 0);
    const sumY = input.deltaY + (swipe.kind === "pending" ? swipe.sumY : 0);
    const x = Math.abs(sumX);
    const y = Math.abs(sumY);
    if (x + y < AXIS_LOCK_DISTANCE) {
      return { swipe: { kind: "pending", time, sumX, sumY }, release };
    }
    if (x <= y || (x + y >= 30 && x <= 2 * y)) {
      return { swipe: { kind: "ignored", time }, release };
    }
    nextOffset = sumX;
  }

  const distance = Math.min(width, Math.max(0, direction * nextOffset));
  const offset = distance === 0 ? 0 : direction * distance;
  const tracking: Tracking = { kind: "tracking", time, mode, offset, peak, deltas };
  if (swipe.kind === "tracking" && Math.abs(delta) <= swipe.peak * DECELERATION_RATIO) {
    const slowed = releaseSwipe(tracking, time, width);
    if (slowed.mode !== mode) return { swipe: { kind: "released", time }, release: slowed };
  }
  return { swipe: tracking, release };
}
