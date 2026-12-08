import type { ForwardRefExoticComponent, RefAttributes } from "react";
import type Svg from "react-native-svg";
import type { LucideProps } from "lucide-react-native";

type LucideModule = typeof import("lucide-react-native");
type LucideIconExport = Exclude<keyof LucideModule, "Icon" | "createLucideIcon">;
// Lucide forwards its ref to Svg, but its declaration omits the ref.
type LucideIcon = ForwardRefExoticComponent<LucideProps & RefAttributes<Svg>>;

let lucide: LucideModule | undefined;

function loadLucideOnFirstUse(): LucideModule {
  return (lucide ??= require("lucide-react-native"));
}

export function lucideIconByName(name: string): LucideIcon | undefined {
  const exportName = name
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
  const icons = loadLucideOnFirstUse();
  if (exportName === "Icon" || !Object.hasOwn(icons, exportName)) return undefined;
  return icons[exportName as LucideIconExport];
}
