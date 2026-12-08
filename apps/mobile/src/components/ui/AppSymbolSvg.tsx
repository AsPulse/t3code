import type { Icon } from "@tabler/icons-react-native/types";
import type { SymbolViewProps } from "expo-symbols";
import { StyleSheet, View } from "react-native";
import type { lucideIconByName } from "../../lib/lucideIconByName";

export function renderAppSymbolSvg(
  Icon: Icon | ReturnType<typeof lucideIconByName>,
  props: Omit<SymbolViewProps, "name">,
) {
  if (!Icon) return props.fallback ?? null;

  // react-native-svg applies style.transform to its inner path around (0,0), so a
  // rotated icon draws outside its box. Transform a wrapping View instead.
  const transformed = StyleSheet.flatten(props.style)?.transform !== undefined;
  const icon = (
    <Icon
      accessibilityLabel={props.accessibilityLabel}
      color={props.tintColor}
      size={props.size}
      strokeWidth={2}
      style={transformed ? undefined : props.style}
      testID={props.testID}
    />
  );
  return transformed ? <View style={props.style}>{icon}</View> : icon;
}
