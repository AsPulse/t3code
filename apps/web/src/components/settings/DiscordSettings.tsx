import { useAtomValue } from "@effect/atom-react";
import {
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { BotEntry } from "@t3tools/contracts/botWorkspace";
import { DiscordError, type DiscordConfigure } from "@t3tools/contracts/botDiscord";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Schema from "effect/Schema";
import * as Redacted from "effect/Redacted";
import { useGT } from "gt-react";
import { useState } from "react";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { discordAvatar } from "./DiscordAvatar";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const product = "Discord";
const isDiscordError = Schema.is(DiscordError);
const commands = serverEnvironment.bots;
function channelId(text: string) {
  const trimmed = text.trim();
  return /^https:\/\/discord\.com\/channels\/\d+\/(\d+)\/?$/.exec(trimmed)?.[1] ?? trimmed;
}
export function useDiscordSettings(environmentId: EnvironmentId, projectId: ProjectId) {
  const gt = useGT();
  const state = useAtomValue(commands.discord({ environmentId, input: {} }));
  const status = AsyncResult.getOrElse(state, () => null);
  const allowed = useAtomValue(commands.configureDiscord.permissionAtom(environmentId));
  const configure = useAtomCommand(commands.configureDiscord, {
    reportFailure: false,
    reportDefect: false,
  });
  const setChannel = useAtomCommand(commands.setDiscordChannel, { reportFailure: false });
  const [saving, setSaving] = useState(false);
  const links = status?.links.filter((link) => link.projectId === projectId) ?? [];
  const hints = {
    token_missing: gt`Save a bot token.`,
    user_missing: gt`Enter your Discord user ID.`,
    invalid_token: gt`Replace the bot token.`,
    message_content_intent: gt`Enable Message Content Intent in the Developer Portal, then reconnect.`,
    gateway_configuration: gt`Check the app’s Gateway settings, then reconnect.`,
    unreachable: gt`Check the server’s connection to Discord.`,
    channel_not_found: gt`Check the channel ID.`,
    missing_permissions: gt`Allow the bot to view the channel, read history and manage webhooks.`,
    delivery_failed: gt`Delivery failed. Check the conversation in T3 Code.`,
    channel_in_use: gt`Another bot already uses this channel.`,
    invalid_id: gt`Enter a valid Discord ID.`,
  };
  const failure = gt`Could not save Discord settings.`;
  const finish = (result: AtomCommandResult<unknown, unknown>) => {
    setSaving(false);
    if (result._tag === "Success") return true;
    const error = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title:
        isDiscordError(error) &&
        error.code !== "bot_not_found" &&
        error.code !== "invalid_avatar" &&
        error.code !== "storage"
          ? hints[error.code]
          : failure,
    });
    return false;
  };
  const save = async (input: DiscordConfigure) => {
    setSaving(true);
    return finish(await configure({ environmentId, input }));
  };
  const saveChannel = async (
    bot: BotEntry,
    channel: string | null,
    icon?: BotEntry["icon"] | null,
  ) => {
    setSaving(true);
    const avatar = channel
      ? await discordAvatar(icon === undefined ? bot.icon : (icon ?? undefined)).catch(() => null)
      : undefined;
    if (avatar === null) {
      setSaving(false);
      toastManager.add({ type: "error", title: failure });
      return false;
    }
    return finish(
      await setChannel({
        environmentId,
        input: { projectId, botId: bot.id, channelId: channel, ...(avatar ? { avatar } : {}) },
      }),
    );
  };
  const updateIcon = async (bot: BotEntry, icon: BotEntry["icon"] | null) => {
    const link = links.find((l) => l.botId === bot.id);
    if (link && allowed) await saveChannel(bot, link.channelId, icon ?? null);
  };
  return {
    status,
    links,
    hints,
    save,
    saveChannel,
    updateIcon,
    disabled: !allowed || saving || !status,
  };
}
type Settings = ReturnType<typeof useDiscordSettings>;
function ChannelRow({ bot, settings }: { bot: BotEntry; settings: Settings }) {
  const gt = useGT();
  const link = settings.links.find((l) => l.botId === bot.id);
  const [draft, setDraft] = useState<string | null>(null);
  const title = gt`Channel ID or link`;
  const value = draft ?? link?.channelId ?? "";
  const id = channelId(value);
  return (
    <SettingsRow
      title={<bdi>{bot.name}</bdi>}
      description={link && link.state !== "ok" ? settings.hints[link.state] : title}
      control={
        <div className="flex items-center gap-2">
          <Input
            dir="ltr"
            aria-label={title}
            placeholder={title}
            value={value}
            disabled={settings.disabled}
            onChange={(e) => setDraft(e.target.value)}
          />
          <Button
            size="sm"
            disabled={settings.disabled || !id || id === link?.channelId}
            onClick={async () => {
              if (await settings.saveChannel(bot, id)) setDraft(null);
            }}
          >{gt`Save`}</Button>
          {link ? (
            <Button
              size="sm"
              variant="outline"
              disabled={settings.disabled}
              onClick={async () => {
                if (await settings.saveChannel(bot, null)) setDraft(null);
              }}
            >{gt`Remove`}</Button>
          ) : null}
        </div>
      }
    />
  );
}
export function DiscordSettings({
  bots,
  settings,
}: {
  bots: readonly BotEntry[];
  settings: Settings;
}) {
  const gt = useGT();
  const { status, disabled, save, hints } = settings;
  const [token, setToken] = useState("");
  const [user, setUser] = useState<string | null>(null);
  const id = user ?? status?.allowedUserId ?? "";
  const connection = status?.reason
    ? hints[status.reason]
    : status?.connection === "connected"
      ? gt`Connected`
      : status?.connection === "connecting"
        ? gt`Connecting…`
        : gt`Off`;
  const tokenLabel = gt`Bot token`;
  const userLabel = gt`Allowed user ID`;
  return (
    <SettingsSection
      title={product}
      description={gt`This account can send messages and approve actions on this host. Use private channels.`}
    >
      <SettingsRow
        title={status?.botName ?? product}
        description={connection}
        control={
          <div className="flex items-center gap-3">
            {status?.applicationId ? (
              <a
                className="text-sm underline"
                href={
                  "https://discord.com/oauth2/authorize?scope=bot&permissions=536939520&client_id=" +
                  status.applicationId
                }
                target="_blank"
                rel="noopener noreferrer"
              >{gt`Invite bot`}</a>
            ) : null}
            <Switch
              aria-label={product}
              checked={status?.enabled ?? false}
              disabled={disabled}
              onCheckedChange={(enabled) => void save({ enabled })}
            />
          </div>
        }
      />
      <SettingsRow
        title={tokenLabel}
        control={
          <div className="flex items-center gap-2">
            <Input
              type="password"
              autoComplete="new-password"
              aria-label={tokenLabel}
              placeholder={status?.hasToken ? gt`Saved` : tokenLabel}
              value={token}
              disabled={disabled}
              onChange={(e) => setToken(e.target.value)}
            />
            <Button
              size="sm"
              disabled={disabled || !token.trim()}
              onClick={async () => {
                if (await save({ token: Redacted.make(token.trim()) })) setToken("");
              }}
            >
              {status?.hasToken ? gt`Replace` : gt`Save`}
            </Button>
            {status?.hasToken ? (
              <Button
                size="sm"
                variant="outline"
                disabled={disabled}
                onClick={() => void save({ token: null })}
              >{gt`Delete`}</Button>
            ) : null}
          </div>
        }
      />
      <SettingsRow
        title={userLabel}
        control={
          <div className="flex items-center gap-2">
            <Input
              dir="ltr"
              aria-label={userLabel}
              value={id}
              disabled={disabled}
              onChange={(e) => setUser(e.target.value)}
            />
            <Button
              size="sm"
              disabled={disabled || user === null}
              onClick={async () => {
                if (await save({ allowedUserId: id.trim() || null })) setUser(null);
              }}
            >{gt`Save`}</Button>
          </div>
        }
      />
      {bots.map((bot) => (
        <ChannelRow key={bot.id} bot={bot} settings={settings} />
      ))}
    </SettingsSection>
  );
}
