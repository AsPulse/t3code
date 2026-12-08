import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { BotWorkspaceIndex } from "@t3tools/client-runtime/state/bot-workspace";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import type { BotEntry, ScopedThreadRef } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { RowPressable } from "../../components/ui/RowPressable";
import { cn } from "../../lib/cn";
import { projectIconColorClassNames, resolveProjectIconSymbol } from "../../lib/projectIcon";
import { relativeTime } from "../../lib/time";
import { useThreadShell } from "../../state/entities";
import { ThreadRowStatus, threadRowStatusLabel } from "./thread-list-v2-items";
import { resolveThreadListV2RowStatus, threadHasUnseenCompletion } from "./threadListV2";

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
  readonly threadRef: ScopedThreadRef;
  readonly nowMs: number;
  readonly onOpen: (ref: ScopedThreadRef) => void;
}) {
  const m = useMessages();
  const { bot, threadRef } = props;
  const primary = bot.role === "primary";
  const thread = useThreadShell(threadRef);
  const status = thread ? resolveThreadListV2RowStatus(thread) : null;
  const label =
    thread && status
      ? threadRowStatusLabel(status, {
          goalActive: thread.goal?.status === "active",
          unread: status === "ready" && threadHasUnseenCompletion(thread),
        })
      : undefined;
  const time = thread
    ? relativeTime(resolveThreadActivityTimestamp(thread) ?? thread.createdAt, props.nowMs, m)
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

  return (
    <RowPressable
      className={cn(
        "flex-row items-center gap-3",
        primary ? "rounded-2xl bg-subtle-strong p-4" : "min-h-14 rounded-lg px-1 py-2",
      )}
      accessibilityRole="button"
      accessibilityLabel={label?.label ? `${bot.name}, ${m(label.label)}` : bot.name}
      onPress={() => props.onOpen(threadRef)}
    >
      <ResidentBotAvatar icon={bot.icon} primary={primary} />
      {primary ? (
        <>
          <View className="min-w-0 flex-1 gap-1">
            <Text className="font-t3-bold text-xl" numberOfLines={1}>
              {bot.name}
            </Text>
            {statusNode || timeNode ? (
              <View className="flex-row flex-wrap items-center gap-x-2">
                {statusNode}
                {timeNode}
              </View>
            ) : null}
          </View>
          <SymbolView name="chevron.right" size={16} tintColorClassName="accent-foreground-muted" />
        </>
      ) : (
        <>
          <Text className="min-w-0 flex-1 font-t3-medium" numberOfLines={1}>
            {bot.name}
          </Text>
          {statusNode}
          {timeNode}
        </>
      )}
    </RowPressable>
  );
}

export function BotListHeader(props: {
  readonly index: BotWorkspaceIndex;
  readonly now: string;
  readonly taskCount: number;
  readonly onOpen: (ref: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const bots = props.index.workspaces.flatMap(({ environmentId, bots }) =>
    bots.map((bot) => ({ bot, ref: scopeThreadRef(environmentId, bot.threadId) })),
  );
  if (bots.length === 0 && props.taskCount === 0) return null;
  const nowMs = Date.parse(props.now);
  const secondary = bots.filter(({ bot }) => bot.role === "secondary");
  const renderBot = ({ bot, ref }: (typeof bots)[number]) => (
    <ResidentBotRow
      key={scopedThreadKey(ref)}
      bot={bot}
      threadRef={ref}
      nowMs={nowMs}
      onOpen={props.onOpen}
    />
  );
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
