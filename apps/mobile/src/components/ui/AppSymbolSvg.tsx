import type { Icon } from "@tabler/icons-react-native/types";
import type { SymbolViewProps } from "expo-symbols";
import { StyleSheet, View } from "react-native";
import { SvgXml } from "react-native-svg";

export function renderAppSymbolSvg(
  Icon: Icon | string | undefined,
  props: Omit<SymbolViewProps, "name">,
) {
  if (!Icon) return props.fallback ?? null;

  // react-native-svg applies style.transform to its inner path around (0,0), so a
  // rotated icon draws outside its box. Transform a wrapping View instead.
  const transformed = StyleSheet.flatten(props.style)?.transform !== undefined;
  const shared = {
    accessibilityLabel: props.accessibilityLabel,
    style: transformed ? undefined : props.style,
    testID: props.testID,
  };
  const icon =
    typeof Icon === "string" ? (
      <SvgXml xml={Icon} width={props.size} height={props.size} {...shared} />
    ) : (
      <Icon color={props.tintColor} size={props.size} strokeWidth={2} {...shared} />
    );
  return transformed ? <View style={props.style}>{icon}</View> : icon;
}
