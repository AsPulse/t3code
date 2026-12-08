import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { BotWorkspaceIndex } from "@t3tools/client-runtime/state/bot-workspace";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";
import type { BotEntry, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { ProjectFavicon } from "../../components/ProjectFavicon";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { RowPressable } from "../../components/ui/RowPressable";
import { cn } from "../../lib/cn";
import { useThreadShell } from "../../state/entities";

function ResidentBotRow(props: {
  readonly bot: BotEntry;
  readonly threadRef: ScopedThreadRef;
  readonly onOpen: (ref: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const { bot, threadRef } = props;
  const thread = useThreadShell(threadRef);
  const working = thread !== null && isThreadWorking(thread);
  const unread = thread !== null && hasUnseenCompletion(thread);
  const name = bot.name;
  return (
    <RowPressable
      className="min-h-11 flex-row items-center gap-3 rounded-lg px-3 py-2"
      accessibilityRole="button"
      accessibilityLabel={
        working ? gt`${{ name }}, working` : unread ? gt`${{ name }}, unread` : name
      }
      onPress={() => props.onOpen(threadRef)}
    >
      {bot.icon === undefined ? (
        <SymbolView name="robot" size={20} tintColorClassName="accent-foreground-muted" />
      ) : (
        <ProjectFavicon
          environmentId={threadRef.environmentId}
          projectTitle={name}
          projectIcon={bot.icon}
          size={20}
        />
      )}
      <Text className="flex-1 font-medium" numberOfLines={1}>
        {name}
      </Text>
      {working || unread ? (
        <View
          className={cn(
            "size-2 rounded-full",
            working ? "bg-adaptive-sky-600-400" : "bg-adaptive-emerald-600-400",
          )}
        />
      ) : null}
    </RowPressable>
  );
}

export function ResidentBots(props: {
  readonly index: BotWorkspaceIndex;
  readonly onOpen: (ref: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const bots = props.index.workspaces.flatMap(({ environmentId, bots }) =>
    bots.map((bot) => ({ bot, ref: scopeThreadRef(environmentId, bot.threadId) })),
  );
  if (bots.length === 0) return null;
  return (
    <View className="gap-1 px-3 pb-3 pt-1">
      <Text accessibilityRole="header" className="px-3 text-xs font-semibold text-foreground-muted">
        {gt`Resident bots`}
      </Text>
      {[
        ...bots.filter(({ bot }) => bot.role === "primary"),
        ...bots.filter(({ bot }) => bot.role !== "primary"),
      ].map(({ bot, ref }) => (
        <ResidentBotRow
          key={scopedThreadKey(ref)}
          bot={bot}
          threadRef={ref}
          onOpen={props.onOpen}
        />
      ))}
    </View>
  );
}
