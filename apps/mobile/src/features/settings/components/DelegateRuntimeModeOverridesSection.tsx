import { useAtomValue } from "@effect/atom-react";
import type { MenuAction } from "@react-native-menu/menu";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { DelegateRuntimeModeOverride } from "@t3tools/contracts/settings";
import { useGT, useMessages } from "gt-react-native";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListRowLayout } from "../../../components/ui/ListRowLayout";
import { Menu } from "../../../components/ui/Menu";
import { environmentPresentations } from "../../../state/presentation";
import type { RuntimeModeChoice } from "../../threads/thread-settings-options";
import { SettingsSection } from "./SettingsSection";

export function DelegateRuntimeModeOverridesSection(props: {
  readonly environmentId: EnvironmentId | null;
  readonly rules: readonly DelegateRuntimeModeOverride[];
  readonly disabled: boolean;
  readonly managedReason: string | undefined;
  readonly runtimeModeChoices: readonly RuntimeModeChoice[];
  readonly onChange: (rules: readonly DelegateRuntimeModeOverride[]) => void;
}) {
  const gt = useGT();
  const providersByEnvironment = useAtomValue(environmentPresentations.providersByEnvironmentAtom);
  const { environmentId, rules, onChange } = props;
  const providers = environmentId === null ? [] : (providersByEnvironment.get(environmentId) ?? []);
  const firstProvider = providers[0];

  return (
    <SettingsSection
      title={gt`Delegation`}
      footer={
        environmentId === null
          ? gt`Select one environment to edit its overrides.`
          : (props.managedReason ??
            gt`Override permissions for delegated tasks per provider and model. A mode explicitly requested by the delegating agent takes precedence.`)
      }
    >
      {environmentId === null ? null : (
        <>
          {rules.map((rule, index) => (
            <OverrideRow
              // oxlint-disable-next-line react/no-array-index-key -- rules carry no id and every field is controlled
              key={index}
              rule={rule}
              providers={providers}
              disabled={props.disabled}
              runtimeModeChoices={props.runtimeModeChoices}
              onChange={(next) =>
                onChange(rules.map((entry, position) => (position === index ? next : entry)))
              }
              onRemove={() => onChange(rules.filter((_, position) => position !== index))}
            />
          ))}
          <ListActionRow
            icon="plus"
            label={gt`Add override`}
            disabled={props.disabled || firstProvider === undefined}
            onPress={() => {
              if (firstProvider === undefined) return;
              onChange([
                ...rules,
                {
                  providerInstanceId: firstProvider.instanceId,
                  runtimeMode: "approval-required",
                },
              ]);
            }}
          />
        </>
      )}
    </SettingsSection>
  );
}

function OverrideRow(props: {
  readonly rule: DelegateRuntimeModeOverride;
  readonly providers: readonly ServerProvider[];
  readonly disabled: boolean;
  readonly runtimeModeChoices: readonly RuntimeModeChoice[];
  readonly onChange: (rule: DelegateRuntimeModeOverride) => void;
  readonly onRemove: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { rule, providers, runtimeModeChoices, onChange } = props;
  const provider = providers.find(({ instanceId }) => instanceId === rule.providerInstanceId);
  const models = provider?.models ?? [];
  const model = models.find(({ slug }) => slug === rule.model);
  const modeChoice = runtimeModeChoices.find(({ mode }) => mode === rule.runtimeMode);
  const allModels = gt`All models`;
  const providerLabel = provider?.displayName ?? rule.providerInstanceId;
  const modelLabel = model?.name ?? rule.model ?? allModels;
  const modeLabel = modeChoice ? m(modeChoice.label) : rule.runtimeMode;
  const row = (
    <ListRowLayout
      label={providerLabel}
      description={`${modelLabel} · ${modeLabel}`}
      disabled={props.disabled}
      accessory={
        <SymbolView
          name="chevron.down"
          size={16}
          tintColorClassName="accent-chevron"
          type="monochrome"
          weight="semibold"
        />
      }
    />
  );
  if (props.disabled) return row;

  const handlers = new Map<string, () => void>();
  const action = (id: string, options: Omit<MenuAction, "id">, onPress: () => void): MenuAction => {
    handlers.set(id, onPress);
    return { id, ...options };
  };
  const providerActions = providers.map(({ instanceId, displayName }) =>
    action(
      `provider:${instanceId}`,
      {
        title: displayName ?? instanceId,
        state: instanceId === rule.providerInstanceId ? "on" : "off",
      },
      () => {
        if (instanceId !== rule.providerInstanceId) {
          onChange({ providerInstanceId: instanceId, runtimeMode: rule.runtimeMode });
        }
      },
    ),
  );
  if (provider === undefined) {
    providerActions.unshift({
      id: `provider:${rule.providerInstanceId}`,
      title: providerLabel,
      state: "on",
    });
  }
  const modelActions = [
    action(
      "all-models",
      { title: allModels, state: rule.model === undefined ? "on" : "off" },
      () => {
        if (rule.model !== undefined) {
          onChange({ providerInstanceId: rule.providerInstanceId, runtimeMode: rule.runtimeMode });
        }
      },
    ),
    ...(rule.model !== undefined && model === undefined
      ? [{ id: `model:${rule.model}`, title: rule.model, state: "on" } satisfies MenuAction]
      : []),
    ...models.map(({ slug, name }) =>
      action(`model:${slug}`, { title: name, state: slug === rule.model ? "on" : "off" }, () => {
        if (slug !== rule.model) onChange({ ...rule, model: slug });
      }),
    ),
  ];
  const modeActions = runtimeModeChoices.map(({ mode, label, disabledReason }) =>
    action(
      `mode:${mode}`,
      {
        title: m(label),
        subtitle: disabledReason,
        state: mode === rule.runtimeMode ? "on" : "off",
        attributes: { disabled: disabledReason !== undefined },
      },
      () => {
        if (mode !== rule.runtimeMode) onChange({ ...rule, runtimeMode: mode });
      },
    ),
  );

  return (
    <Menu
      accessible
      accessibilityRole="button"
      accessibilityLabel={[providerLabel, modelLabel, modeLabel].join(", ")}
      actions={[
        { id: "provider", title: gt`Provider`, subactions: providerActions },
        { id: "model", title: gt`Model`, subactions: modelActions },
        {
          id: "permissions",
          title: gt({ context: "menu for a delegated task's runtime mode" })`Permissions`,
          subactions: modeActions,
        },
        action(
          "remove",
          { title: gt`Remove override`, attributes: { destructive: true } },
          props.onRemove,
        ),
      ]}
      onPressAction={({ nativeEvent }) => handlers.get(nativeEvent.event)?.()}
    >
      {row}
    </Menu>
  );
}
