import type { ScrollInputKind } from "@t3tools/contracts/ipc";

// Wheel recognition follows Ardia v0.2.49: https://github.com/ardia-browser/ardia/blob/2763e843ef099bfe511a3278ace3142fe7924e13/packages/demo/src/shims/web/motion/swipe.ts
const MAX_RELEASE_GAP_MS = 60;
const MIN_RELEASE_GAP_MS = 25;
const CADENCE_MULTIPLIER = 2.5;
const MOMENTUM_GAP_MS = 100;
const MOMENTUM_JUMP = 1.35;

// Discrete wheel timing follows Ardia v0.2.49: https://github.com/ardia-browser/ardia/blob/2763e843ef099bfe511a3278ace3142fe7924e13/apps/browser/src/state/windows/profilePager.ts
const WHEEL_BURST_MS = 49;
const WHEEL_COOLDOWN_MS = 250;

// Page motion follows Ardia v0.2.49: https://github.com/ardia-browser/ardia/blob/2763e843ef099bfe511a3278ace3142fe7924e13/packages/ardiacore/ios/Pager.swift
const TRACKING_SCALE = 0.5;
const RUBBER_DIMENSION = 255;
const RUBBER_RESISTANCE = 0.15;
const VELOCITY_WINDOW_MS = 100;
const FLICK_SPEED = 5;
const SPRING_OMEGA = (2 * Math.PI) / 0.25;
const REST_DISTANCE = 0.003;
const REST_SPEED = 0.1;

type Page = 0 | 1;
type WheelSample = {
  timeStamp: number;
  deltaMode: number;
  deltaX: number;
  deltaY: number;
  wheelDeltaX?: unknown;
  wheelDeltaY?: unknown;
};
type Magnitude = { time: number; value: number };
type Magnitudes = readonly [Magnitude, ...Magnitude[]];
type Gesture =
  | { kind: "idle" }
  | ((
      | { kind: "swallowing"; last: Magnitude }
      | { kind: "pending"; x: number; y: number; samples: Magnitudes }
      | { kind: "tracking"; x: number; samples: Magnitudes }
      | { kind: "ignored"; samples: Magnitudes }
    ) & { phaseless: boolean });
type PositionSample = { time: number; position: number };
type Spring = { start: number; from: number; target: Page; velocity: number };
type Motion =
  | { kind: "idle" | "holding"; position: number }
  | {
      kind: "dragging";
      position: number;
      start: number;
      history: readonly [PositionSample, ...PositionSample[]];
    }
  | { kind: "settling"; position: number; velocity: number; spring: Spring };
type DiscreteWheel = { sum: number; last: number; triggered: number };

export type SpaceSwipe = {
  page: Page;
  gesture: Gesture;
  motion: Motion;
  wheel: DiscreteWheel;
};

export function isPreciseWheel({
  deltaMode,
  deltaX,
  deltaY,
  wheelDeltaX,
  wheelDeltaY,
}: WheelSample) {
  if (deltaMode !== 0) return false;
  if (typeof wheelDeltaX !== "number" || typeof wheelDeltaY !== "number") return true;
  const discrete = [wheelDeltaX, wheelDeltaY].some((delta) => delta !== 0 && delta % 120 === 0);
  const hasPreciseRatio = (delta: number, legacy: number) =>
    delta === 0 || Math.abs(Math.abs(legacy / delta) - 3) < 0.05;

  return (
    !discrete ||
    (Math.abs(deltaX) + Math.abs(deltaY) < 120 &&
      hasPreciseRatio(deltaX, wheelDeltaX) &&
      hasPreciseRatio(deltaY, wheelDeltaY))
  );
}

function releaseGap(samples: Magnitudes) {
  if (samples.length < 4) return MAX_RELEASE_GAP_MS;
  const intervals: number[] = [];
  let newer = samples[0];
  for (const older of samples.slice(1)) {
    intervals.push(newer.time - older.time);
    newer = older;
  }
  intervals.sort((a, b) => a - b);
  const median = intervals.at(Math.floor(intervals.length / 2)) ?? 0;
  return Math.min(MAX_RELEASE_GAP_MS, Math.max(MIN_RELEASE_GAP_MS, median * CADENCE_MULTIPLIER));
}

function looksLikeMomentum(samples: Magnitudes) {
  const [latest, previous, earlier, first] = samples;
  if (!previous || !earlier || !first) return false;
  const ratios = [
    latest.value / previous.value,
    previous.value / earlier.value,
    earlier.value / first.value,
  ];
  const peak = Math.max(...samples.slice(0, 8).map((sample) => sample.value));
  return (
    peak >= 3 &&
    latest.value <= peak * 0.85 &&
    ratios.every((ratio) => ratio >= 0.45 && ratio <= 0.985)
  );
}

function wheelMagnitude(input: WheelSample): Magnitude {
  return { time: input.timeStamp, value: Math.hypot(input.deltaX, input.deltaY) };
}

function swallowsMomentum(last: Magnitude, sample: Magnitude) {
  return (
    sample.time - last.time <= MOMENTUM_GAP_MS &&
    sample.value <= Math.max(2, last.value * MOMENTUM_JUMP)
  );
}

function hasReleaseGap(samples: Magnitudes, time: number) {
  return time - samples[0].time > releaseGap(samples);
}

export function startsPreciseSpaceSwipe(gesture: Gesture, input: WheelSample) {
  if (!isPreciseWheel(input)) return false;
  if (gesture.kind === "idle") return true;
  if (gesture.kind === "swallowing") return !swallowsMomentum(gesture.last, wheelMagnitude(input));
  return hasReleaseGap(gesture.samples, input.timeStamp);
}

export function spaceSwipeReleaseDelay(gesture: Gesture) {
  return "samples" in gesture ? releaseGap(gesture.samples) : null;
}

export function rubberBand(distance: number) {
  return RUBBER_DIMENSION * (1 - 1 / (1 + (RUBBER_RESISTANCE * distance) / RUBBER_DIMENSION));
}

export function dragPosition(start: number, scrollingX: number, width: number) {
  const position = start - (scrollingX * TRACKING_SCALE) / width;
  if (position < 0) return -rubberBand(-position * width) / width;
  if (position > 1) return 1 + rubberBand((position - 1) * width) / width;
  return position;
}

export function dragVelocity(history: readonly PositionSample[], releasedAt: number) {
  const latest = history[0];
  const oldest = history.findLast((sample) => releasedAt - sample.time <= VELOCITY_WINDOW_MS);
  if (!latest || !oldest || latest.time <= oldest.time) return 0;
  return ((latest.position - oldest.position) * 1000) / (latest.time - oldest.time);
}

export function releasePage(position: number, velocity: number, width: number): Page {
  const nearest = Math.round(position);
  const flick = velocity > 0 ? Math.floor(position) + 1 : Math.ceil(position) - 1;
  return (Math.abs(velocity * width) >= FLICK_SPEED ? flick : nearest) > 0 ? 1 : 0;
}

export function springAt(spring: Spring, time: number) {
  const seconds = (time - spring.start) / 1000;
  const displacement = spring.from - spring.target;
  const linear = spring.velocity + SPRING_OMEGA * displacement;
  const decay = Math.exp(-SPRING_OMEGA * seconds);
  return {
    position: spring.target + (displacement + linear * seconds) * decay,
    velocity: (spring.velocity - SPRING_OMEGA * linear * seconds) * decay,
  };
}

export function springAtRest(position: number, velocity: number, target: Page) {
  return Math.abs(position - target) < REST_DISTANCE && Math.abs(velocity) < REST_SPEED;
}

export function createSpaceSwipe(page: Page): SpaceSwipe {
  return {
    page,
    gesture: { kind: "idle" },
    motion: { kind: "idle", position: page },
    wheel: { sum: 0, last: -Infinity, triggered: -Infinity },
  };
}

export function finishSpaceSpring(state: SpaceSwipe): SpaceSwipe {
  return { ...state, motion: { kind: "idle", position: state.page } };
}

export function advanceSpaceSpring(state: SpaceSwipe, time: number): SpaceSwipe {
  if (state.motion.kind !== "settling") return state;
  const { spring } = state.motion;
  const { position, velocity } = springAt(spring, time);
  return springAtRest(position, velocity, spring.target)
    ? finishSpaceSpring(state)
    : { ...state, motion: { kind: "settling", position, velocity, spring } };
}

function settle(state: SpaceSwipe, page: Page, time: number, speed: number): SpaceSwipe {
  const { position } = state.motion;
  const velocity = (page - position) * speed > 0 ? speed : 0;
  return {
    ...state,
    page,
    motion: {
      kind: "settling",
      position,
      velocity,
      spring: { start: time, from: position, target: page, velocity },
    },
  };
}

export function switchSpacePage(state: SpaceSwipe, page: Page, time: number) {
  const velocity = state.motion.kind === "settling" ? state.motion.velocity : 0;
  return settle(state, page, time, velocity);
}

function releaseMotion(state: SpaceSwipe, width: number, now: number) {
  const { motion } = state;
  if (motion.kind === "holding") return settle(state, state.page, now, 0);
  if (motion.kind !== "dragging") return state;

  // The DOM heuristic discovers the release later than the last position it tracked.
  const velocity = dragVelocity(motion.history, motion.history[0].time);
  return settle(state, releasePage(motion.position, velocity, width), now, velocity);
}

export function releaseSpaceSwipe(state: SpaceSwipe, width: number, now: number): SpaceSwipe {
  const { gesture } = state;
  if (!("samples" in gesture)) return state;
  return {
    ...releaseMotion(state, width, now),
    gesture:
      gesture.kind === "tracking"
        ? { kind: "swallowing", last: gesture.samples[0], phaseless: gesture.phaseless }
        : { kind: "idle" },
  };
}

function stepWheel(state: SpaceSwipe, delta: number, time: number, now: number): SpaceSwipe {
  const { wheel } = state;
  if (time - wheel.triggered <= WHEEL_COOLDOWN_MS) return state;
  const sum = (time - wheel.last <= WHEEL_BURST_MS ? wheel.sum : 0) + delta;
  if (Math.abs(sum) <= 1) return { ...state, wheel: { ...wheel, sum, last: time } };

  const page = sum > 0 ? 1 : 0;
  const next = { ...state, wheel: { sum: 0, last: time, triggered: time } };
  return page === state.page ? next : switchSpacePage(next, page, now);
}

function advanceDiscreteWheel(
  state: SpaceSwipe,
  { deltaX, deltaY, timeStamp }: WheelSample,
  now: number,
) {
  const handled = Math.abs(deltaX) > Math.abs(deltaY);
  return { state: handled ? stepWheel(state, deltaX, timeStamp, now) : state, handled };
}

export function advanceSpaceSwipe(
  previous: SpaceSwipe,
  input: WheelSample,
  width: number,
  now: number,
  inputKind: ScrollInputKind = null,
): { state: SpaceSwipe; handled: boolean } {
  if (!isPreciseWheel(input)) return advanceDiscreteWheel(previous, input, now);
  const next = advancePreciseSwipe(previous, input, width, now, inputKind === "phaseless");
  return "phaseless" in next.state.gesture && next.state.gesture.phaseless
    ? advanceDiscreteWheel(next.state, input, now)
    : next;
}

function advancePreciseSwipe(
  previous: SpaceSwipe,
  input: WheelSample,
  width: number,
  now: number,
  phaseless: boolean,
): { state: SpaceSwipe; handled: boolean } {
  const { timeStamp: time, deltaX, deltaY } = input;
  const scrollingX = -deltaX;

  const sample = wheelMagnitude(input);
  let state = previous;
  let { gesture } = previous;
  if (gesture.kind === "swallowing" && swallowsMomentum(gesture.last, sample)) {
    return { state: { ...state, gesture: { ...gesture, last: sample } }, handled: true };
  }
  if ("samples" in gesture && hasReleaseGap(gesture.samples, time)) {
    state = releaseSpaceSwipe(state, width, now);
    gesture = { kind: "idle" };
  }
  if (gesture.kind === "idle" || gesture.kind === "swallowing") {
    if (!phaseless && state.motion.kind === "settling") {
      state = { ...state, motion: { kind: "holding", position: state.motion.position } };
    }
    gesture = { kind: "pending", x: 0, y: 0, samples: [sample], phaseless };
  } else {
    gesture = { ...gesture, samples: [sample, ...gesture.samples.slice(0, 11)] };
  }
  state = { ...state, gesture };
  if (gesture.kind === "ignored") return { state, handled: false };
  if (gesture.kind === "tracking" && looksLikeMomentum(gesture.samples)) {
    return { state: releaseSpaceSwipe(state, width, now), handled: true };
  }

  const x = gesture.x + scrollingX;
  let motion = state.motion;
  if (gesture.kind === "pending") {
    const y = gesture.y - deltaY;
    const horizontal = Math.abs(x);
    const vertical = Math.abs(y);
    if (vertical >= 12 && 2 * horizontal < vertical) {
      return {
        state: {
          ...releaseMotion(state, width, now),
          gesture: { kind: "ignored", samples: gesture.samples, phaseless: gesture.phaseless },
        },
        handled: false,
      };
    }
    if (x === 0 || 1.5 * horizontal < vertical) {
      return { state: { ...state, gesture: { ...gesture, x, y } }, handled: false };
    }
    if (!gesture.phaseless) {
      const start = motion.position;
      const position = dragPosition(start, x, width);
      motion = { kind: "dragging", position, start, history: [{ time, position }] };
    }
  } else if (!gesture.phaseless && motion.kind === "dragging") {
    const position = dragPosition(motion.start, x, width);
    const sampleTime = Math.max(time, motion.history[0].time);
    const recent = motion.history.filter((point) => sampleTime - point.time <= VELOCITY_WINDOW_MS);
    motion = { ...motion, position, history: [{ time: sampleTime, position }, ...recent] };
  }
  return {
    state: {
      ...state,
      motion,
      gesture: { kind: "tracking", x, samples: gesture.samples, phaseless: gesture.phaseless },
    },
    handled: true,
  };
}
