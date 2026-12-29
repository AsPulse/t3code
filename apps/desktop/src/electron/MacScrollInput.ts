import type { ScrollInputKind } from "@t3tools/contracts/ipc";
import type { JsExternal } from "ffi-rs";

const SCROLL_WHEEL_EVENT = 22;

export function classifyScrollInput(
  event: { type: number; phase: number; momentumPhase: number } | null,
): ScrollInputKind {
  if (event === null || event.type !== SCROLL_WHEEL_EVENT) return null;
  return event.phase !== 0 || event.momentumPhase !== 0 ? "phased" : "phaseless";
}

let readScrollInput: Promise<() => ScrollInputKind> | undefined;

export async function readMacScrollInputKind(): Promise<ScrollInputKind> {
  const read = await (readScrollInput ??= import("ffi-rs").then(
    ({ DataType, isNullPointer, load, open }) => {
      const library = "t3-macos-scroll-input";
      open({ library, path: "/usr/lib/libobjc.A.dylib" });
      const lookup = (funcName: "objc_getClass" | "sel_registerName", name: string) =>
        load({
          library,
          funcName,
          retType: DataType.External,
          paramsType: [DataType.String],
          paramsValue: [name],
        });
      // These selectors take only self and _cmd. Match each method's return ABI and stay on AppKit's thread.
      const send = <T extends typeof DataType.External | typeof DataType.U64>(
        receiver: JsExternal,
        selector: JsExternal,
        retType: T,
      ) =>
        load({
          library,
          funcName: "objc_msgSend",
          retType,
          paramsType: [DataType.External, DataType.External],
          paramsValue: [receiver, selector],
          runInNewThread: false,
        });
      const applicationClass = lookup("objc_getClass", "NSApplication");
      const sharedApplication = lookup("sel_registerName", "sharedApplication");
      const currentEvent = lookup("sel_registerName", "currentEvent");
      const eventType = lookup("sel_registerName", "type");
      const phase = lookup("sel_registerName", "phase");
      const momentumPhase = lookup("sel_registerName", "momentumPhase");

      return () => {
        const app = send(applicationClass, sharedApplication, DataType.External);
        const event = send(app, currentEvent, DataType.External);
        if (isNullPointer(event)) return null;
        const type = send(event, eventType, DataType.U64);
        if (type !== SCROLL_WHEEL_EVENT) return null;
        return classifyScrollInput({
          type,
          phase: send(event, phase, DataType.U64),
          momentumPhase: send(event, momentumPhase, DataType.U64),
        });
      };
    },
  ));
  return read();
}
