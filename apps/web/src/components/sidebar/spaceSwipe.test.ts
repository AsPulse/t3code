import { describe, expect, it } from "vite-plus/test";

import {
  advanceSpaceSpring,
  advanceSpaceSwipe,
  createSpaceSwipe,
  dragPosition,
  dragVelocity,
  isPreciseWheel,
  releasePage,
  releaseSpaceSwipe,
  rubberBand,
  spaceSwipeReleaseDelay,
  springAt,
  springAtRest,
  switchSpacePage,
  type SpaceSwipe,
} from "./spaceSwipe";

const width = 292;
const trackball = [
  [0, 1, 0],
  [16, 1, 0],
  [49, 6, 0],
  [82, 15, 0],
  [116, 6, 0],
  [148, 5, 0],
  [182, 3, 0],
  [215, 1, 0],
  [249, 1, 0],
] as const;
const trackpad = [
  [0, 1, 0],
  [41, 9, -1],
  [76, 33, -2],
  [116, 72, -5],
  [116, 54, 0],
  [116, 61, 0],
  [141, 63, 0],
  [174, 124, 0],
  [208, 120, 0],
  [241, 113, 0],
  [274, 98, 0],
  [308, 83, 0],
  [341, 71, 0],
  [374, 59, 0],
  [408, 50, 0],
  [441, 42, 0],
  [475, 36, 0],
  [508, 30, 0],
  [541, 25, 0],
  [576, 21, 0],
  [608, 17, 0],
  [641, 15, 0],
  [674, 12, 0],
  [708, 10, 0],
  [741, 9, 0],
  [774, 8, 0],
  [808, 6, 0],
  [841, 6, 0],
  [874, 4, 0],
  [908, 4, 0],
  [941, 2, 0],
  [974, 2, 0],
  [1008, 2, 0],
  [1041, 2, 0],
  [1074, 1, 0],
] as const;
const trackballWorkToBots = [
  [0, 1],
  [18, 3],
  [51, 24],
  [85, 36],
  [118, 28],
  [150, 21],
  [183, 11],
  [218, 6],
  [253, 3],
  [284, 1],
  [317, 1],
] as const;
const trackpadBotsToWork = [
  [0, -1],
  [23, -1],
  [56, -33],
  [89, -57],
  [123, -48],
  [156, -25],
  [189, -40],
  [222, -35],
  [256, -47],
  [289, -25],
  [323, -14],
  [356, -14],
  [389, -6],
  [423, -3],
  [459, -2],
  [490, -1],
  [523, -1],
] as const;
const latestTrackballWorkToBots = [
  [0, 1],
  [34, 11],
  [67, 14],
  [101, 13],
  [134, 4],
  [167, 2],
  [201, 1],
  [235, 1],
] as const;
const latestTrackpadBotsToWork = [
  [0, -1],
  [33, -9],
  [66, -34],
  [99, -63],
  [133, -41],
  [166, -24],
  [199, -37],
  [233, -36],
  [266, -27],
  [299, -19],
  [332, -6],
  [342, -13],
  [366, -3],
  [399, -3],
  [433, -1],
  [466, -1],
] as const;

const longTrackball = [
  [0, 1],
  [13, 1],
  [46, 2],
  [80, 2],
  [113, 6],
  [146, 38],
  [180, 44],
  [213, 28],
  [247, 23],
  [280, 38],
  [314, 34],
  [346, 25],
  [380, 14],
  [413, 15],
  [446, 6],
  [479, 4],
  [514, 3],
  [580, 1],
] as const;

const longTrackpad = [
  [0, -1],
  [39, -14],
  [71, -82],
  [107, -183],
  [138, -159],
  [139, -163],
  [173, -306],
  [205, -275],
  [239, -240],
  [273, -217],
  [305, -200],
  [339, -182],
  [371, -163],
  [405, -144],
  [438, -124],
  [471, -110],
  [504, -94],
  [538, -80],
  [572, -68],
  [605, -58],
  [639, -48],
  [671, -40],
  [705, -33],
  [738, -27],
  [771, -23],
  [805, -19],
  [838, -17],
  [872, -14],
  [905, -12],
  [938, -10],
  [971, -9],
  [1005, -8],
  [1038, -6],
  [1072, -6],
  [1105, -4],
  [1138, -4],
  [1175, -2],
  [1206, -2],
  [1238, -1],
  [1271, -2],
  [1305, -1],
] as const;

function preciseSample(timeStamp: number, deltaX: number, deltaY = 0) {
  return {
    timeStamp,
    deltaX,
    deltaY,
    deltaMode: 0,
    wheelDeltaX: -3 * deltaX,
    wheelDeltaY: -3 * deltaY,
  };
}

function wheel(state: SpaceSwipe, time: number, dx: number, dy = 0) {
  return advanceSpaceSwipe(state, preciseSample(time, dx, dy), width, time);
}

type Recording = readonly (readonly [number, number, number?])[];
type Run = { start: number; target: number; finish?: number; interrupted?: number };

function replay(
  samples: Recording,
  initialPage: 0 | 1,
  inputKind: "phaseless" | "phased" | null = null,
) {
  const frameMs = 1000 / 60;
  let state = createSpaceSwipe(initialPage);
  let releaseAt = Infinity;
  let frame = 1;
  let running: Run | undefined;
  const runs: Run[] = [];
  const update = (next: SpaceSwipe, time: number) => {
    const previousSpring = state.motion.kind === "settling" ? state.motion.spring : null;
    state = next;
    const spring = state.motion.kind === "settling" ? state.motion.spring : null;
    if (spring === previousSpring) return;
    if (running) running.interrupted = time;
    running = spring ? { start: spring.start, target: spring.target } : undefined;
    if (running) {
      runs.push(running);
      frame = 1;
    }
  };
  const advance = (until: number) => {
    while (running && running.start + frame * frameMs <= until) {
      const time = running.start + frame * frameMs;
      state = advanceSpaceSpring(state, time);
      frame++;
      if (state.motion.kind === "idle") {
        running.finish = Number(time.toFixed(3));
        running = undefined;
      }
    }
  };
  for (const [index, [time, dx, dy]] of samples.entries()) {
    if (releaseAt <= time) {
      advance(releaseAt);
      update(releaseSpaceSwipe(state, width, releaseAt), releaseAt);
      releaseAt = Infinity;
    }
    advance(time);
    const gesture = state.gesture;
    const result = advanceSpaceSwipe(
      state,
      preciseSample(time, dx, dy),
      width,
      time,
      index === 0 ? inputKind : null,
    );
    update(result.state, time);
    if (gesture !== state.gesture) {
      releaseAt = time + (spaceSwipeReleaseDelay(state.gesture) ?? Infinity);
    }
  }
  if (Number.isFinite(releaseAt)) {
    advance(releaseAt);
    update(releaseSpaceSwipe(state, width, releaseAt), releaseAt);
  }
  const lastInput = samples.at(-1)?.[0] ?? 0;
  advance(Math.max(lastInput, Number.isFinite(releaseAt) ? releaseAt : 0) + 1000);
  return runs;
}

describe("space swipe", () => {
  it.each([
    {
      name: "original trackball",
      samples: trackball,
      page: 0,
      landings: [{ start: 309, target: 1, finish: 625.667 }],
    },
    {
      name: "original trackball reversed",
      samples: trackball.map(([time, dx, dy]) => [time, -dx, dy] as const),
      page: 1,
      landings: [{ start: 309, target: 0, finish: 625.667 }],
    },
    {
      name: "original trackpad (discrete input at 208 ms)",
      samples: trackpad,
      page: 0,
      landings: [{ start: 208, target: 1, finish: 474.667 }],
    },
    {
      name: "Work to Bots trackball",
      samples: trackballWorkToBots,
      page: 0,
      landings: [{ start: 183, target: 1, finish: 499.667 }],
    },
    {
      name: "Bots to Work trackpad",
      samples: trackpadBotsToWork,
      page: 1,
      landings: [{ start: 490, target: 0, finish: 773.333 }],
    },
    {
      name: "latest Work to Bots trackball",
      samples: latestTrackballWorkToBots,
      page: 0,
      landings: [{ start: 295, target: 1, finish: 611.667 }],
    },
    {
      name: "latest Bots to Work trackpad, with a renewed drag",
      samples: latestTrackpadBotsToWork,
      page: 1,
      landings: [
        { start: 299, target: 0, interrupted: 342 },
        { start: 526, target: 0, finish: 809.333 },
      ],
    },
    {
      name: "long Work to Bots trackball",
      samples: longTrackball,
      page: 0,
      landings: [{ start: 380, target: 1, finish: 680 }],
    },
    {
      name: "long Bots to Work trackpad (discrete input at 239 ms)",
      samples: longTrackpad,
      page: 1,
      landings: [{ start: 239, target: 0, finish: 472.333 }],
    },
  ] as const)("replays the $name recording", ({ samples, page, landings }) => {
    expect(replay(samples, page)).toEqual(landings);
  });

  it.each([
    { kind: "phaseless", start: 34, finish: 367.333 },
    { kind: "phased", start: 295, finish: 611.667 },
    { kind: null, start: 295, finish: 611.667 },
  ] as const)(
    "replays the latest trackball with native classification $kind",
    ({ kind, start, finish }) => {
      expect(replay(latestTrackballWorkToBots, 0, kind)).toEqual([{ start, target: 1, finish }]);
    },
  );

  it("classifies pixel, line and page wheel input from the reported legacy deltas", () => {
    const sample = preciseSample(0, 40);
    expect(isPreciseWheel(sample)).toBe(true);
    expect(isPreciseWheel({ ...sample, deltaX: 20 })).toBe(false);
    expect(isPreciseWheel(preciseSample(0, 120))).toBe(false);
    expect(isPreciseWheel({ ...sample, wheelDeltaY: undefined })).toBe(true);
    expect(isPreciseWheel({ ...sample, deltaMode: 1 })).toBe(false);
    expect(isPreciseWheel({ ...sample, deltaMode: 2 })).toBe(false);
    expect(isPreciseWheel({ ...sample, deltaY: 10, wheelDeltaY: -120 })).toBe(false);
  });

  it("accumulates discrete input for 49 ms, consumes 250 ms of cooldown and stops at the ends", () => {
    const step = (state: SpaceSwipe, time: number, dx: number, dy = 0) =>
      advanceSpaceSwipe(state, { ...preciseSample(time, dx, dy), deltaMode: 1 }, width, time);
    const initial = createSpaceSwipe(0);
    expect(step(initial, 0, 1, 2)).toEqual({ state: initial, handled: false });
    const { state: first, handled } = step(initial, 0, 1);
    expect(handled).toBe(true);
    expect(first.page).toBe(0);
    const second = step(first, 50, 1).state;
    expect(second.motion.kind).toBe("idle");

    const toBots = step(second, 99, 1).state;
    expect(toBots.page).toBe(1);
    expect(toBots.motion).toMatchObject({ kind: "settling", position: 0 });
    expect(step(toBots, 349, -2)).toEqual({ state: toBots, handled: true });
    const atEdge = step(toBots, 350, 2).state;
    expect(atEdge.motion).toBe(toBots.motion);
    expect(step(atEdge, 600, -2).state.page).toBe(1);
    expect(step(atEdge, 601, -2).state.page).toBe(0);
  });

  it.each([
    { times: [0, 4, 14, 34], delay: 25 },
    { times: [0, 18, 38, 80], delay: 50 },
    { times: [0, 27, 55, 85], delay: 60 },
  ])("releases after a cadence-dependent gap of $delay ms", ({ times, delay }) => {
    let state = createSpaceSwipe(0);
    for (const time of times) state = wheel(state, time, 6).state;
    expect(state.page).toBe(0);
    expect(spaceSwipeReleaseDelay(state.gesture)).toBe(delay);
    const released = releaseSpaceSwipe(state, width, Math.max(...times) + delay);
    expect(released.page).toBe(1);
    expect(released.gesture.kind).toBe("swallowing");
    expect(spaceSwipeReleaseDelay(released.gesture)).toBeNull();
  });

  it("waits for horizontal intent and passes the rest of a rejected vertical gesture through", () => {
    const pending = wheel(createSpaceSwipe(0), 0, 1, 2);
    expect(pending.handled).toBe(false);
    expect(pending.state.gesture.kind).toBe("pending");
    const ignored = wheel(pending.state, 16, 2, 20);
    expect(ignored.handled).toBe(false);
    const next = wheel(ignored.state, 32, 90);
    expect(next.handled).toBe(false);
    expect(next.state.motion.position).toBe(0);
    expect(wheel(releaseSpaceSwipe(next.state, width, 92), 93, 90).handled).toBe(true);
  });

  it("excludes detected momentum from the drag and accepts only an input jump or a long gap", () => {
    let state = createSpaceSwipe(0);
    for (const [index, dx] of [20, 18, 16, 14].entries())
      state = wheel(state, index * 16, dx).state;
    expect(state.gesture.kind).toBe("swallowing");
    expect(state.motion.position).toBeCloseTo(27 / width);
    const tail = wheel(state, 64, 12);
    expect(tail.handled).toBe(true);
    expect(tail.state.motion).toBe(state.motion);
    expect(wheel(tail.state, 164, 12 * 1.35).state.gesture.kind).toBe("swallowing");
    expect(wheel(tail.state, 164, 17).state.gesture.kind).toBe("tracking");
    expect(wheel(tail.state, 165, 1).state.gesture.kind).toBe("tracking");
  });

  it("grabs the displayed spring position and can retarget the spring with its current speed", () => {
    const moving = advanceSpaceSpring(switchSpacePage(createSpaceSwipe(0), 1, 0), 80);
    if (moving.motion.kind !== "settling") throw new Error("Expected a moving spring.");
    expect(moving.motion.velocity).toBeGreaterThan(0);
    expect(switchSpacePage(moving, 1, 90).motion).toMatchObject({
      spring: { from: moving.motion.position, velocity: moving.motion.velocity },
    });
    expect(switchSpacePage(moving, 0, 90).motion).toMatchObject({ spring: { velocity: 0 } });

    const { state } = wheel(moving, 100, -30);
    expect(state.page).toBe(1);
    expect(state.motion).toMatchObject({
      kind: "dragging",
      position: moving.motion.position - 15 / width,
      start: moving.motion.position,
    });
    expect(advanceSpaceSpring(state, 200)).toBe(state);
  });

  it("returns a single non-flick drag to the nearest page", () => {
    const { state } = wheel(createSpaceSwipe(0), 0, 20);
    expect(releaseSpaceSwipe(state, width, 60).page).toBe(0);
  });
});

describe("space pager motion", () => {
  it("tracks half the input and applies the Ardia rubber band outside either page", () => {
    expect(rubberBand(100)).toBeCloseTo(14.1666666667, 8);
    expect(dragPosition(0, -80, 200)).toBe(0.2);
    expect(dragPosition(0, 200, 200)).toBeCloseTo(-14.1666666667 / 200, 8);
    expect(dragPosition(1, -200, 200)).toBeCloseTo(1 + 14.1666666667 / 200, 8);
  });

  it("measures velocity from the first and last positions in the last 100 ms", () => {
    const history = [
      { time: 100, position: 0.5 },
      { time: 20, position: 0.1 },
      { time: 19, position: 0 },
    ];
    expect(dragVelocity(history, 120)).toBe(5);
    expect(dragVelocity(history, 121)).toBe(0);
    expect(dragVelocity([history[0]!, { time: 100, position: 0 }], 100)).toBe(0);
  });

  it("chooses the next integer with a flick and rounds at lower speed", () => {
    expect(releasePage(0.2, 0.05, 100)).toBe(1);
    expect(releasePage(0.8, -0.05, 100)).toBe(0);
    expect(releasePage(0.2, 0.049, 100)).toBe(0);
    expect(releasePage(0.5, 0, 100)).toBe(1);
    expect(releasePage(1.2, 0.05, 100)).toBe(1);
    expect(releasePage(-0.2, -0.05, 100)).toBe(0);
  });

  it("uses the closed-form critical spring and crosses its rest thresholds at about 318.6 ms", () => {
    const spring = { start: 20, from: 0, target: 1, velocity: 0 } as const;
    const quarter = springAt(spring, 270);
    const decay = Math.exp(-2 * Math.PI);
    expect(quarter.position).toBeCloseTo(1 - (1 + 2 * Math.PI) * decay, 10);
    expect(quarter.velocity).toBeCloseTo(16 * Math.PI ** 2 * decay, 10);
    const before = springAt(spring, 338.5);
    const after = springAt(spring, 338.7);
    expect(springAtRest(before.position, before.velocity, 1)).toBe(false);
    expect(springAtRest(after.position, after.velocity, 1)).toBe(true);
    expect(springAtRest(0.999, 0.1, 1)).toBe(false);
  });
});
