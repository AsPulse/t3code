import type {
  OrchestrationV2TurnItem,
  OrchestrationV2UserInputQuestion,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderApprovalOption } from "@t3tools/contracts/providerPolicy";
import type { Card } from "./Store.ts";

export function clip(text: string, size: number) {
  const end = text.charCodeAt(size - 1);
  return text.slice(0, end >= 0xd800 && end <= 0xdbff ? size - 1 : size);
}
export function username(name: string, fallback: string) {
  const value = clip(name.trim(), 80);
  return value.length < 2 || /discord|clyde|[@#:]|```|^(everyone|here)$/i.test(value)
    ? fallback
    : value;
}
export function splitMessage(text: string): { content: string; file?: string }[] {
  if (!text.trim()) return [];
  const parts = [];
  let rest = text;
  let prefix = "";
  while (rest && parts.length < 4) {
    if (prefix.length + rest.length <= 2000) {
      parts.push({ content: prefix + rest });
      return parts;
    }
    const chunk = clip(rest, 1996 - prefix.length);
    const line = chunk.lastIndexOf("\n");
    const piece = line > chunk.length / 2 ? chunk.slice(0, line + 1) : chunk;
    const body = prefix + piece;
    const fences = body.match(/^```[^\n]*/gm) ?? [];
    const open = fences.length % 2 === 1;
    parts.push({ content: body + (open ? "\n```" : "") });
    prefix = open ? clip(fences.at(-1)!, 80) + "\n" : "";
    rest = rest.slice(piece.length);
  }
  return [{ content: parts[0]!.content, file: text }];
}
type RequestItem = Extract<
  OrchestrationV2TurnItem,
  { type: "user_input_request" | "approval_request" }
>;
const approvalKinds = {
  command: "Command",
  "file-read": "File read",
  "file-change": "File change",
  "mcp-elicitation": "App access",
  permission: "Permission",
};
const defaults: readonly ProviderApprovalOption[] = [
  { decision: "cancel", label: "Cancel" },
  { decision: "decline", label: "Decline" },
  { decision: "acceptForSession", label: "Always allow this session" },
  { decision: "accept", label: "Approve" },
];
export function choices(item: Extract<RequestItem, { type: "approval_request" }>) {
  return (item.options ?? defaults).filter(
    (option) => !(option.decision === "acceptAlways" && option.scope === "project"),
  );
}
export function custom(q: OrchestrationV2UserInputQuestion) {
  return (
    q.allowCustomAnswer !== false && !(q.multiSelect && q.required && q.minSelections !== undefined)
  );
}
export function skipAnswer(q: OrchestrationV2UserInputQuestion, needsReply: boolean) {
  if (q.required === false && q.options.length === 0) return needsReply ? undefined : "";
  if (q.multiSelect && !q.required) return [];
  if (!needsReply && q.required === false) return null;
  return undefined;
}
export function cardBody(
  user: string,
  card: Pick<Card, "key" | "question">,
  item: RequestItem,
  needsReply: boolean,
) {
  const id = "t3:" + card.key + ":" + card.question + ":";
  const rows: { type: number; components: object[] }[] = [];
  const buttons: object[] = [];
  const button = (action: string, label: string, style = 2) =>
    buttons.push({ type: 2, custom_id: id + action, label: clip(label, 80), style });
  const lines: string[] = [];
  if (item.type === "approval_request") {
    lines.push(
      "**Approval needed · " + approvalKinds[item.requestKind] + "**",
      item.prompt ?? "",
      item.reason ?? "",
    );
    for (const [i, option] of choices(item).entries()) {
      if (option.warning) lines.push(option.label + " · " + option.warning);
      if (i < 25) button(String(i), option.label, option.decision === "accept" ? 3 : 2);
    }
  } else if (item.questions[card.question]) {
    const q = item.questions[card.question]!;
    lines.push(
      "**" + (card.question + 1) + "/" + item.questions.length + " · " + q.header + "**",
      q.question,
    );
    const options = q.options.slice(0, q.multiSelect ? 25 : 20);
    for (const option of q.options) lines.push(option.label + " · " + option.description);
    if (q.multiSelect) {
      const min = q.minSelections ?? 1;
      if (options.length >= min)
        rows.push({
          type: 1,
          components: [
            {
              type: 3,
              custom_id: id + "select",
              min_values: min,
              max_values: options.length,
              options: options.map((o, i) => ({
                label: clip(o.label, 100),
                description: clip(o.description, 100),
                value: String(i),
              })),
            },
          ],
        });
    } else options.forEach((o, i) => button(String(i), o.label));
    if (custom(q)) button("write", "Write an answer", 1);
    if (skipAnswer(q, needsReply) !== undefined) button("skip", "Skip");
  }
  while (buttons.length) rows.push({ type: 1, components: buttons.splice(0, 5) });
  const prompt = lines.filter(Boolean).join("\n");
  const text = "<@" + user + ">\n" + (rows.length ? "" : "Please answer in T3 Code.\n") + prompt;
  return {
    prompt,
    body: {
      content: clip(text, 2000),
      allowed_mentions: { parse: [], users: [user] },
      components: rows,
      ...(text.length <= 2000 ? { attachments: [] } : {}),
    },
    file: text.length > 2000 ? text : undefined,
  };
}
export function answer(
  q: OrchestrationV2UserInputQuestion,
  action: string,
  values: readonly string[],
  text?: string,
) {
  if (action === "text" && custom(q) && text?.trim())
    return q.initialAnswer === undefined ? text.trim() : text;
  if (!q.multiSelect && /^\d+$/.test(action) && Number(action) < 20) {
    const option = q.options[Number(action)];
    return option?.value ?? option?.label;
  }
  if (q.multiSelect && action === "select") {
    const selected = [...new Set(values)].map((v) =>
      /^\d+$/.test(v) && Number(v) < 25 ? q.options[Number(v)] : undefined,
    );
    if (selected.length >= (q.minSelections ?? 1) && selected.every((o) => o !== undefined))
      return selected.map((o) => o.value ?? o.label);
  }
  return undefined;
}
