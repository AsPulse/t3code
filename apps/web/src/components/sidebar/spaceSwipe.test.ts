import { describe, expect, it } from "vite-plus/test";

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

describe("space swipe", () => {
  it.each([
    { mode: "work", direction: 1, destination: "bots" },
    { mode: "bots", direction: -1, destination: "work" },
  ] as const)(
    "switches from $mode after the trackball goes idle",
    ({ mode, direction, destination }) => {
      let swipe: SpaceSwipe = { kind: "idle" };
      for (const [time, deltaX, deltaY] of trackball) {
        const update = advanceSpaceSwipe(
          swipe,
          { time, deltaX: direction * deltaX, deltaY },
          width,
          mode,
        );
        expect(update.release).toBeNull();
        swipe = update.swipe;
      }
      expect(advanceSpaceSwipe(swipe, { time: 348 }, width, mode).release).toBeNull();
      expect(advanceSpaceSwipe(swipe, { time: 349 }, width, mode).release).toEqual({
        time: 349,
        offset: direction * 39,
        mode: destination,
      });
    },
  );

  it("clamps trackpad travel and switches when the momentum tail starts", () => {
    let swipe: SpaceSwipe = { kind: "idle" };
    let mode: "work" | "bots" = "work";
    let maxOffset = 0;
    const releases = [];
    for (const [time, deltaX, deltaY] of trackpad) {
      const update = advanceSpaceSwipe(swipe, { time, deltaX, deltaY }, width, mode);
      swipe = update.swipe;
      if (swipe.kind === "tracking") maxOffset = Math.max(maxOffset, swipe.offset);
      if (update.release) {
        releases.push(update.release);
        mode = update.release.mode;
      }
      if (time > 341) expect(swipe.kind).toBe("released");
    }
    expect(maxOffset).toBe(292);
    expect(releases).toEqual([{ time: 341, offset: 292, mode: "bots" }]);
    expect(advanceSpaceSwipe(swipe, { time: 1173 }, width, mode).swipe.kind).toBe("released");
    expect(advanceSpaceSwipe(swipe, { time: 1174 }, width, mode).swipe.kind).toBe("idle");
    expect(
      advanceSpaceSwipe(swipe, { time: 1174, deltaX: -30, deltaY: 0 }, width, mode).swipe,
    ).toMatchObject({ kind: "tracking", offset: -30 });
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
    expect(advanceSpaceSwipe(swipe, { time: 100 }, width, "work").release).toEqual({
      time: 100,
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
    expect(advanceSpaceSwipe(swipe.swipe, { time: 132 }, width, "work").swipe.kind).toBe("idle");
  });
});
