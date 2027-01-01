import type { ComponentType } from "react";
import type { ProductTabs } from "./tabs.js";

interface TabViewProps {
  tabs: ProductTabs;
}

export type ProductUiLanguage = "zh" | "en";

/** A string in the host's UI language, with both translations supplied by the product plugin. */
export function t(language: ProductUiLanguage | undefined, zh: string, en: string): string {
  return language === "en" ? en : zh;
}

export interface ProductUiRegions {
  "window.topTabs": TabViewProps & { orientation: "horizontal" };
  "window.verticalTabs": TabViewProps & { orientation: "vertical"; collapsed: boolean };
}

export type Region = keyof ProductUiRegions;

type ProductUiContribution = {
  [K in Region]: { region: K; View: ComponentType<ProductUiRegions[K]> };
}[Region];

export interface ProductUiPlugin {
  id: string;
  /** Optional providers can replace the default providers for their regions. */
  optional?: { label: string; description: string } | ((language: ProductUiLanguage) => { label: string; description: string });
  ui: readonly ProductUiContribution[];
}
