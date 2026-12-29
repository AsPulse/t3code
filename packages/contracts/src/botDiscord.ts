import * as Schema from "effect/Schema";
import { ProjectId } from "./baseSchemas.ts";
import { BotId } from "./botWorkspace.ts";

export const DiscordConfigure = Schema.Struct({
  token: Schema.optionalKey(Schema.NullOr(Schema.RedactedFromValue(Schema.String))),
  allowedUserId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  enabled: Schema.optionalKey(Schema.Boolean),
});
export type DiscordConfigure = typeof DiscordConfigure.Type;

export const DiscordChannel = Schema.Struct({
  projectId: ProjectId,
  botId: BotId,
  channelId: Schema.NullOr(Schema.String),
  avatar: Schema.optionalKey(Schema.String),
});
export type DiscordChannel = typeof DiscordChannel.Type;

const problem = Schema.Literals([
  "invalid_token",
  "unreachable",
  "invalid_id",
  "invalid_avatar",
  "channel_in_use",
  "bot_not_found",
  "storage",
]);
export class DiscordError extends Schema.TaggedError<DiscordError>()("DiscordError", {
  code: problem,
}) {
  override get message() {
    return "Discord settings could not be saved.";
  }
}
export const DiscordStatus = Schema.Struct({
  enabled: Schema.Boolean,
  hasToken: Schema.Boolean,
  allowedUserId: Schema.NullOr(Schema.String),
  botName: Schema.NullOr(Schema.String),
  applicationId: Schema.NullOr(Schema.String),
  connection: Schema.Literals(["off", "connecting", "connected", "error"]),
  reason: Schema.NullOr(
    Schema.Literals([
      "token_missing",
      "user_missing",
      "invalid_token",
      "message_content_intent",
      "gateway_configuration",
      "unreachable",
    ]),
  ),
  links: Schema.Array(
    Schema.Struct({
      projectId: ProjectId,
      botId: BotId,
      channelId: Schema.String,
      state: Schema.Literals([
        "ok",
        "channel_not_found",
        "missing_permissions",
        "delivery_failed",
        "unreachable",
      ]),
    }),
  ),
});
export type DiscordStatus = typeof DiscordStatus.Type;
