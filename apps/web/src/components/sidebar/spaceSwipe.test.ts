import { describe, expect, it } from "vite-plus/test";

import type { SidebarBotMode } from "./sidebarBots";
import { advanceSpaceSwipe, type SpaceSwipe } from "./spaceSwipe";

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

describe("space swipe", () => {
  it.each([
    {
      name: "the original trackball recording",
      samples: trackball,
      initialMode: "work",
      reversal: 1,
      release: { time: 148, offset: 34, mode: "bots" },
      lastTime: 249,
    },
    {
      name: "the original trackball recording reversed",
      samples: trackball,
      initialMode: "bots",
      reversal: -1,
      release: { time: 148, offset: -34, mode: "work" },
      lastTime: 249,
    },
    {
      name: "the original trackpad recording with a momentum tail",
      samples: trackpad,
      initialMode: "work",
      reversal: 1,
      release: { time: 76, offset: 43, mode: "bots" },
      lastTime: 1074,
    },
    {
      name: "the Work to Bots trackball recording",
      samples: trackballWorkToBots,
      initialMode: "work",
      reversal: 1,
      release: { time: 85, offset: 64, mode: "bots" },
      lastTime: 317,
    },
    {
      name: "the Bots to Work trackpad recording",
      samples: trackpadBotsToWork,
      initialMode: "bots",
      reversal: 1,
      release: { time: 56, offset: -35, mode: "work" },
      lastTime: 523,
    },
    {
      name: "the latest Work to Bots trackball recording",
      samples: latestTrackballWorkToBots,
      initialMode: "work",
      reversal: 1,
      release: { time: 101, offset: 39, mode: "bots" },
      lastTime: 235,
    },
    {
      name: "the latest Bots to Work trackpad recording",
      samples: latestTrackpadBotsToWork,
      initialMode: "bots",
      reversal: 1,
      release: { time: 66, offset: -44, mode: "work" },
      lastTime: 466,
    },
  ] as const)(
    "switches once and ignores the remaining input for $name",
    ({ samples, initialMode, reversal, release, lastTime }) => {
      let swipe: SpaceSwipe = { kind: "idle" };
      let mode: SidebarBotMode = initialMode;
      const releases = [];
      for (const [time, deltaX, deltaY = 0] of samples) {
        const update = advanceSpaceSwipe(
          swipe,
          { time, deltaX: reversal * deltaX, deltaY },
          width,
          mode,
        );
        swipe = update.swipe;
        if (update.release) {
          releases.push(update.release);
          mode = update.release.mode;
        }
        if (time >= release.time) expect(swipe.kind).toBe("released");
      }
      expect(releases).toEqual([release]);
      expect(advanceSpaceSwipe(swipe, { time: lastTime + 59 }, width, mode).swipe.kind).toBe(
        "released",
      );
      expect(advanceSpaceSwipe(swipe, { time: lastTime + 60 }, width, mode).swipe.kind).toBe(
        "idle",
      );
      const deltaX = mode === "work" ? 10 : -10;
      expect(
        advanceSpaceSwipe(swipe, { time: lastTime + 60, deltaX, deltaY: 0 }, width, mode).swipe,
      ).toMatchObject({ kind: "tracking", offset: deltaX });
    },
  );

  it("returns to Work 60 ms after subthreshold travel stops", () => {
    const { swipe } = advanceSpaceSwipe(
      { kind: "idle" },
      { time: 0, deltaX: 12, deltaY: 0 },
      width,
      "work",
    );
    const update = advanceSpaceSwipe(swipe, { time: 32, deltaX: 3, deltaY: 0 }, width, "work");
    expect(update.release).toBeNull();
    expect(advanceSpaceSwipe(update.swipe, { time: 91 }, width, "work").release).toBeNull();
    expect(advanceSpaceSwipe(update.swipe, { time: 92 }, width, "work").release).toEqual({
      time: 92,
      offset: 15,
      mode: "work",
    });
  });

  it("returns to Work when a subthreshold momentum tail begins", () => {
    let swipe: SpaceSwipe = { kind: "idle" };
    for (const [index, deltaX] of [8, 5, 4, 3, 2.4].entries()) {
      const update = advanceSpaceSwipe(
        swipe,
        { time: index * 16, deltaX, deltaY: 0 },
        width,
        "work",
      );
      expect(update.release).toBeNull();
      swipe = update.swipe;
    }
    const update = advanceSpaceSwipe(swipe, { time: 80, deltaX: 1.8, deltaY: 0 }, width, "work");
    expect(update.swipe.kind).toBe("released");
    expect(update.release).toEqual({ time: 80, offset: 22.4, mode: "work" });
  });

  it.each([
    { deltaX: 10, offset: 10 },
    { deltaX: -80, offset: 0 },
  ])("keeps Work on a swipe of $deltaX px", ({ deltaX, offset }) => {
    const { swipe } = advanceSpaceSwipe(
      { kind: "idle" },
      { time: 0, deltaX, deltaY: 0 },
      width,
      "work",
    );
    expect(advanceSpaceSwipe(swipe, { time: 60 }, width, "work").release).toEqual({
      time: 60,
      offset,
      mode: "work",
    });
  });

  it("ignores a vertical gesture until its input stops", () => {
    const { swipe: pending } = advanceSpaceSwipe(
      { kind: "idle" },
      { time: 0, deltaX: 3, deltaY: 2 },
      width,
      "work",
    );
    expect(pending.kind).toBe("pending");
    const { swipe: ignored } = advanceSpaceSwipe(
      pending,
      { time: 16, deltaX: 2, deltaY: 20 },
      width,
      "work",
    );
    expect(ignored.kind).toBe("ignored");
    const swipe = advanceSpaceSwipe(ignored, { time: 32, deltaX: 130, deltaY: 0 }, width, "work");
    expect(swipe.swipe.kind).toBe("ignored");
    expect(swipe.release).toBeNull();
    expect(advanceSpaceSwipe(swipe.swipe, { time: 92 }, width, "work").swipe.kind).toBe("idle");
  });
});
