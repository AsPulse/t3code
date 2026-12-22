// oxlint-disable effecttsgo/node-builtin-import -- Uses the host delimiter for Chromium extension paths.
import * as Function from "effect/Function";
import * as NodePath from "node:path";
import type { BrowserContext } from "playwright-core";

export const extensionPaths = (env: NodeJS.ProcessEnv) =>
  (env.T3CODE_SERVER_BROWSER_EXTENSIONS ?? "").split(NodePath.delimiter).filter(Boolean);

export const isExtensionUrl = (url: string) =>
  /^(?:(?:blob|filesystem):)?chrome-extension:/i.test(url);

export const loadExtensions = async (context: BrowserContext, paths: readonly string[]) => {
  const session = await context.browser()!.newBrowserCDPSession();
  try {
    for (const path of paths) {
      try {
        await session.send("Extensions.loadUnpacked", { path });
      } catch (cause) {
        throw new Error(`Could not load browser extension at ${path}`, { cause });
      }
    }
  } finally {
    await session.detach().catch(Function.constVoid);
  }
};
