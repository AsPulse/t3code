import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import type { BotWorkspaceIndex } from "@t3tools/client-runtime/state/bot-workspace";
import {
  resolveThreadListRowStatus,
  threadHasUnseenCompletion,
} from "@t3tools/client-runtime/state/thread-list";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotEntry, BotLatestMessage } from "@t3tools/contracts/botWorkspace";
import type { EnvironmentMachineKind, ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useMessages } from "gt-react-native";
import { View } from "react-native";

import { EnvironmentMachineSymbol } from "../../components/EnvironmentMachineSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { RowPressable } from "../../components/ui/RowPressable";
import { cn } from "../../lib/cn";
import { projectIconColorClassNames, resolveProjectIconSymbol } from "../../lib/projectIcon";
import { botLatestMessagesAtom, emptyBotLatestMessagesAtom } from "../../state/botWorkspace";
import { useThreadShell } from "../../state/entities";
import { ThreadRowStatus, threadRowStatusLabel } from "./thread-list-items";

function ResidentBotAvatar(props: { readonly icon: BotEntry["icon"]; readonly primary: boolean }) {
  const { icon, primary } = props;
  const symbol = resolveProjectIconSymbol(icon);
  const colors = icon && icon.kind !== "emoji" ? projectIconColorClassNames(icon.color) : null;
  return (
    <View
      className={cn(
        "shrink-0 items-center justify-center rounded-full",
        primary ? "size-14" : "size-10",
        colors?.background ?? "bg-subtle-strong",
      )}
    >
      {icon?.kind === "emoji" ? (
        <Text className={primary ? "text-2xl" : "text-xl"}>{icon.emoji}</Text>
      ) : (
        <SymbolView
          name={symbol?.name ?? "robot"}
          size={primary ? 28 : 20}
          tintColorClassName={colors?.tint ?? "accent-foreground-muted"}
        />
      )}
    </View>
  );
}

function ResidentBotRow(props: {
  readonly bot: BotEntry;
  readonly environment:
    | {
        readonly label: string;
        readonly machine: EnvironmentMachineKind | undefined;
      }
    | undefined;
  readonly threadRef: ScopedThreadRef;
  readonly latestMessage: BotLatestMessage | undefined;
  readonly nowMs: number;
  readonly onOpen: (ref: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { bot, environment, threadRef, latestMessage } = props;
  const primary = bot.role === "primary";
  const preview =
    latestMessage?.role === "user"
      ? gt`You: ${{ message: latestMessage.text }}`
      : latestMessage?.text;
  const previewNode =
    preview === undefined ? null : (
      <Text className="text-sm text-foreground-muted" numberOfLines={primary ? 3 : 1}>
        {preview}
      </Text>
    );
  const thread = useThreadShell(threadRef);
  const status = thread ? resolveThreadListRowStatus(thread) : null;
  const label =
    thread && status
      ? threadRowStatusLabel(status, {
          goalActive: thread.goal?.status === "active",
          unread: status === "ready" && threadHasUnseenCompletion(thread),
        })
      : undefined;
  const time = thread
    ? formatCompactRelativeTime(
        resolveThreadActivityTimestamp(thread) ?? thread.createdAt,
        m,
        props.nowMs,
      )
    : null;
  const timeNode = time ? (
    <Text className="shrink-0 text-xs tabular-nums text-foreground-muted">{time}</Text>
  ) : null;
  const statusNode = label ? (
    <ThreadRowStatus
      environmentId={threadRef.environmentId}
      selected={false}
      value={{ kind: "run", label, timerStartedAt: null }}
    />
  ) : null;
  const nameNode = (
    <View className={cn("flex-row items-center gap-2", primary && "min-w-0 flex-1")}>
      <Text
        className={cn("min-w-0 shrink", primary ? "font-t3-bold text-xl" : "font-t3-medium")}
        numberOfLines={1}
      >
        {bot.name}
      </Text>
      {environment ? (
        <View className="min-w-0 flex-1 flex-row items-center gap-1 overflow-hidden">
          {environment.machine ? (
            <EnvironmentMachineSymbol
              kind={environment.machine}
              size={13}
              tintColorClassName="accent-foreground-muted"
            />
          ) : null}
          <Text className="shrink text-xs text-foreground-muted" numberOfLines={1}>
            {environment.label}
          </Text>
        </View>
      ) : null}
    </View>
  );

  return (
    <RowPressable
      className={cn(
        "flex-row items-center gap-3",
        primary ? "rounded-2xl bg-subtle-strong p-4" : "min-h-14 rounded-lg px-1 py-2",
      )}
      accessibilityRole="button"
      accessibilityLabel={[
        bot.name,
        environment?.label,
        label?.label ? m(label.label) : undefined,
        preview,
      ]
        .filter((part) => part !== undefined)
        .join(", ")}
      onPress={() => props.onOpen(threadRef)}
    >
      <ResidentBotAvatar icon={bot.icon} primary={primary} />
      {primary ? (
        <>
          <View className="min-w-0 flex-1 gap-1">
            <View className="flex-row items-center gap-3">
              {nameNode}
              {statusNode || timeNode ? (
                <View className="shrink-0 flex-row items-center gap-3">
                  {statusNode}
                  {timeNode}
                </View>
              ) : null}
            </View>
            {previewNode}
          </View>
          <SymbolView name="chevron.right" size={16} tintColorClassName="accent-foreground-muted" />
        </>
      ) : (
        <>
          <View className="min-w-0 flex-1">
            {nameNode}
            {previewNode}
          </View>
          {statusNode}
          {timeNode}
        </>
      )}
    </RowPressable>
  );
}

export function BotListHeader(props: {
  readonly index: BotWorkspaceIndex;
  readonly environmentLabelsById: ReadonlyMap<EnvironmentId, string>;
  readonly machineByEnvironmentId: ReadonlyMap<EnvironmentId, EnvironmentMachineKind>;
  readonly visible: boolean;
  readonly now: string;
  readonly taskCount: number;
  readonly onOpen: (ref: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const previews = useAtomValue(props.visible ? botLatestMessagesAtom : emptyBotLatestMessagesAtom);
  const bots = props.index.workspaces.flatMap(({ environmentId, bots }) =>
    bots.map((bot) => ({ bot, ref: scopeThreadRef(environmentId, bot.threadId) })),
  );
  if (bots.length === 0 && props.taskCount === 0) return null;
  const nowMs = Date.parse(props.now);
  const showEnvironment =
    new Set(props.index.workspaces.map(({ environmentId }) => environmentId)).size > 1;
  const secondary = bots.filter(({ bot }) => bot.role === "secondary");
  const renderBot = ({ bot, ref }: (typeof bots)[number]) => {
    const environmentLabel = showEnvironment
      ? props.environmentLabelsById.get(ref.environmentId)
      : undefined;
    return (
      <ResidentBotRow
        key={scopedThreadKey(ref)}
        bot={bot}
        environment={
          environmentLabel
            ? {
                label: environmentLabel,
                machine: props.machineByEnvironmentId.get(ref.environmentId),
              }
            : undefined
        }
        threadRef={ref}
        latestMessage={previews.get(scopedThreadKey(ref))}
        nowMs={nowMs}
        onOpen={props.onOpen}
      />
    );
  };
  return (
    <View className="px-3">
      {bots.length > 0 ? (
        <View className="gap-3 pb-3 pt-1">
          {bots.filter(({ bot }) => bot.role === "primary").map(renderBot)}
          {secondary.length > 0 ? (
            <View>
              <Text
                accessibilityRole="header"
                className="px-1 pb-1 font-t3-bold text-xs text-foreground-muted"
              >
                {gt({ context: "resident bots with the secondary role" })`Secondary`}
              </Text>
              {secondary.map(renderBot)}
            </View>
          ) : null}
        </View>
      ) : null}
      {props.taskCount > 0 ? (
        <View className="border-t border-border-subtle px-1 pt-3 pb-1">
          <Text accessibilityRole="header" className="font-t3-bold text-xs text-foreground-muted">
            {gt`Bot tasks · ${{ count: props.taskCount }}`}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
