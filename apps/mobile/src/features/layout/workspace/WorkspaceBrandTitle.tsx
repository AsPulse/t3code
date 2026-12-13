import { AppText } from "../../../components/ui/AppText";
import { WorkspaceConnectionTitle } from "../../home/WorkspaceConnectionTitle";

export function WorkspaceBrandTitle(props: {
  readonly title: string;
  readonly accessibilityLabel: string;
  readonly onOpenEnvironments: () => void;
}) {
  return (
    <WorkspaceConnectionTitle
      grow
      onPress={props.onOpenEnvironments}
      brand={
        <AppText
          accessibilityLabel={props.accessibilityLabel}
          className="text-xl font-semibold"
          numberOfLines={1}
        >
          {props.title}
        </AppText>
      }
    />
  );
}
