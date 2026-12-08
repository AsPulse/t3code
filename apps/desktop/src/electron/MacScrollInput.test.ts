import { describe, expect, it } from "vite-plus/test";

import { classifyScrollInput } from "./MacScrollInput.ts";

describe("classifyScrollInput", () => {
  it.each([
    { event: null, kind: null },
    { event: { type: 5, phase: 1, momentumPhase: 0 }, kind: null },
    { event: { type: 22, phase: 0, momentumPhase: 0 }, kind: "phaseless" },
    { event: { type: 22, phase: 2, momentumPhase: 0 }, kind: "phased" },
    { event: { type: 22, phase: 0, momentumPhase: 4 }, kind: "phased" },
  ])("classifies $event as $kind", ({ event, kind }) => {
    expect(classifyScrollInput(event)).toBe(kind);
  });
});
