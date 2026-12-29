import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { BotId, BotRole } from "@t3tools/contracts/botWorkspace";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { windowsSystem32Path } from "@t3tools/shared/windowsSystem";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as ProcessRunner from "../processRunner.ts";

const BotBootstrapInput = Schema.Struct({
  trigger: Schema.Literals(["initial", "rotation"]),
  botId: BotId,
  botName: Schema.String,
  botRole: BotRole,
  projectId: ProjectId,
  threadId: ThreadId,
  bootstrapPrompt: Schema.String,
  flushSummary: Schema.NullOr(Schema.String),
});
const encodeStdin = Schema.encodeEffect(Schema.fromJsonString(BotBootstrapInput));

export const runBotBootstrapCommand = Effect.fn("BotBootstrapCommand.run")(function* ({
  command,
  cwd,
  input,
}: {
  readonly command: string;
  readonly cwd: string;
  readonly input: typeof BotBootstrapInput.Type;
}) {
  const processes = yield* ProcessRunner.ProcessRunner;
  const onWindows = (yield* HostProcess.Platform) === "win32";
  const result = yield* processes
    .run({
      command: onWindows ? windowsSystem32Path(yield* HostProcess.Environment, "cmd.exe") : "sh",
      args: onWindows ? ["/d", "/s", "/c", command] : ["-c", command],
      cwd,
      stdin: yield* encodeStdin(input).pipe(Effect.orDie),
      env: {
        T3_BOT_ID: input.botId,
        T3_BOT_NAME: input.botName,
        T3_BOT_ROLE: input.botRole,
        T3_PROJECT_ID: input.projectId,
        T3_THREAD_ID: input.threadId,
        T3_BOOTSTRAP_TRIGGER: input.trigger,
      },
      timeout: "10 seconds",
      timeoutBehavior: "timedOutResult",
      maxOutputBytes: 256 * 1024,
      outputMode: "error",
    })
    .pipe(Effect.result);

  let reason: string;
  if (result._tag === "Failure") {
    reason = result.failure._tag;
  } else if (result.success.timedOut) {
    reason = "timed_out";
  } else if (result.success.code !== 0) {
    reason = "nonzero_exit";
  } else {
    const stdout = result.success.stdout.trim();
    if (stdout !== "") return stdout;
    reason = "empty_stdout";
  }

  yield* Effect.logWarning("Bot bootstrap command failed").pipe(
    Effect.annotateLogs({
      botId: input.botId,
      threadId: input.threadId,
      trigger: input.trigger,
      reason,
      exitCode: result._tag === "Success" ? result.success.code : null,
    }),
  );
  return null;
});
