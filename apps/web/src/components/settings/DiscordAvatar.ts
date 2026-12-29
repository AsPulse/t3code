import type { ProjectIconOverride } from "@t3tools/contracts/project";
import { BotIcon } from "lucide-react";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { projectIconColorClassName } from "../../projectIconColors";

function color(icon: ProjectIconOverride | undefined) {
  if (!icon || icon.kind === "emoji") return "#334155";
  const sample = document.createElement("span");
  sample.className = projectIconColorClassName(icon.color);
  document.body.append(sample);
  const value = getComputedStyle(sample).color;
  sample.remove();
  return value;
}
export async function discordAvatar(icon: ProjectIconOverride | undefined) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable");
  ctx.fillStyle = color(icon);
  ctx.fillRect(0, 0, 256, 256);
  ctx.fillStyle = "white";
  if (icon?.kind === "monogram" || icon?.kind === "emoji") {
    ctx.font = icon.kind === "emoji" ? "156px sans-serif" : "bold 120px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(icon.kind === "emoji" ? icon.emoji : icon.text, 128, 134, 210);
  } else {
    const component = icon
      ? ((await import("../../lib/lucideIconByName")).lucideIconByName(icon.name) ?? BotIcon)
      : BotIcon;
    const container = document.createElement("div");
    const root = createRoot(container);
    flushSync(() => root.render(createElement(component, { size: 170, color: "white" })));
    const svg = new XMLSerializer().serializeToString(container.firstElementChild!);
    root.unmount();
    const image = new Image();
    image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
    await image.decode();
    ctx.drawImage(image, 43, 43);
  }
  return canvas.toDataURL("image/png");
}
