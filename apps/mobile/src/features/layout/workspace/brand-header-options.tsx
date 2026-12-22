import type { NativeStackNavigationOptions } from "@react-navigation/native-stack";
import { mSource, msg } from "gt-react-native";
import { Platform } from "react-native";

import { AppText } from "../../../components/ui/AppText";
import { CompactBrandTitle } from "../../../components/CompactBrandTitle";
import { WorkspaceConnectionTitle } from "../../home/WorkspaceConnectionTitle";
import type { MessageResolver } from "../../../i18n/messages";

function renderCompactBrandTitle() {
  return <CompactBrandTitle allowFontScaling={Platform.OS === "ios"} />;
}

export function getCompactBrandHeaderOptions(
  fallbackTitleStyle?: NativeStackNavigationOptions["headerTitleStyle"],
  resolve: MessageResolver = mSource,
): NativeStackNavigationOptions {
  return {
    headerTitle: renderCompactBrandTitle,
    headerTitleStyle: fallbackTitleStyle,
    title: resolve(msg({ context: "screen title, list of chat threads" })`Threads`),
    unstable_headerLeftItems: undefined,
  };
}

export function getConnectionAwareBrandHeaderOptions(opts: {
  readonly title: string;
  readonly accessibilityLabel: string;
  readonly headerWidth: number;
  readonly trailingItemCount?: number;
  readonly onOpenEnvironments: () => void;
  readonly fallbackTitleStyle?: NativeStackNavigationOptions["headerTitleStyle"];
}): NativeStackNavigationOptions {
  const maxWidth = Math.max(0, opts.headerWidth - 64 - 44 * (opts.trailingItemCount ?? 1));

  return {
    title: opts.title,
    headerTitleStyle: opts.fallbackTitleStyle,
    unstable_headerLeftItems: undefined,
    headerTitle: () => (
      <WorkspaceConnectionTitle
        brand={
          <AppText
            accessibilityLabel={opts.accessibilityLabel}
            className="text-xl font-semibold"
            numberOfLines={1}
          >
            {opts.title}
          </AppText>
        }
        maxWidth={maxWidth}
        onPress={opts.onOpenEnvironments}
      />
    ),
  };
}
