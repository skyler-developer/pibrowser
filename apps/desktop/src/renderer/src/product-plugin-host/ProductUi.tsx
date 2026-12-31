import type { ComponentType, CSSProperties } from "react";
import type { ProductUiPlugin, ProductUiRegions, Region } from "@pibrowser/plugin-sdk";
import type { InternalPage } from "../../../shared/ipc";
import type { PanelIconName } from "../PanelIcon";
import type { ComposerReference } from "../Composer";

/** The current-page row accepts actions from trusted bundled contributions. */
export interface PageContextActionProps {
  tab: { id: string; url: string };
  active: boolean;
  begin(status: string): boolean;
  finish(reference?: ComposerReference, restoreFocus?: boolean): void;
  reportError(message: string): void;
}

export interface PageContextActionContribution {
  id: string;
  matches(url: string): boolean;
  View: ComponentType<PageContextActionProps>;
}

/** Full workbench pages are available to statically bundled providers with host-injected tools. */
export interface WorkbenchPageProps {
  tabId: string;
  visible: boolean;
  temporary: boolean;
  navigationOpen: boolean;
  navigationWidth: number;
  onOpenNavigation(trigger: HTMLButtonElement): void;
  onOpenConversation(id: string): Promise<void>;
}

export interface WorkspacePageContribution {
  page: InternalPage;
  label: string;
  icon: PanelIconName;
  open(): Promise<string>;
  View: ComponentType<WorkbenchPageProps>;
  workspaceNavigation?: true;
  /** The sidebar entry keeps the navigation column open and undimmed on this page, like Tabbit's
   * 项目 entry: the left panel stays beside the page instead of closing over it. */
  keepNavigationOnOpen?: boolean;
}

export interface StandalonePageContribution {
  page: InternalPage;
  aliases?: readonly InternalPage[];
  /** Standalone utilities mount in browser tabs and have no Agent history destination. */
  workspaceNavigation: false;
  View: ComponentType<Pick<WorkbenchPageProps, "tabId" | "visible"> & { url: string }>;
}

export type WorkbenchPageContribution = WorkspacePageContribution | StandalonePageContribution;

export type ProductUiRegistry = {
  readonly [K in Region]?: { pluginId: string; View: ComponentType<ProductUiRegions[K]> };
};

/** Only statically imported PI 浏览器 modules are registered here. External plugins use the sandboxed host. */
export function createProductUiRegistry(plugins: readonly ProductUiPlugin[], enabled: ReadonlySet<string>): ProductUiRegistry {
  const registry: { -readonly [K in keyof ProductUiRegistry]: ProductUiRegistry[K] } = {};
  const ids = new Set<string>();
  const used = new Set<Region>();
  const install = (plugin: ProductUiPlugin) => {
    for (const { region, View } of plugin.ui) {
      if (used.has(region)) throw new Error(`Duplicate bundled provider for ${region}`);
      used.add(region);
      // The contribution union pairs each region with its own view props.
      Object.assign(registry, { [region]: { pluginId: plugin.id, View } });
    }
  };
  for (const plugin of plugins) {
    if (ids.has(plugin.id)) throw new Error(`Duplicate bundled product plugin: ${plugin.id}`);
    ids.add(plugin.id);
    if (!plugin.optional) install(plugin);
  }
  used.clear();
  for (const plugin of plugins) {
    // A provider owns all its regions or none, so its state cannot be split across layouts.
    if (plugin.optional && enabled.has(plugin.id) && plugin.ui.every(({ region }) => !used.has(region))) install(plugin);
  }
  return registry;
}

export function ProductUiSlot<K extends Region>({ registry, region, className, style, viewProps }: {
  registry: ProductUiRegistry;
  region: K;
  className: string;
  style?: CSSProperties;
  viewProps: NoInfer<ProductUiRegions[K]>;
}) {
  const contribution = registry[region];
  if (!contribution) return null;
  const { pluginId, View } = contribution;
  return (
    <div className={className} style={style} data-product-region={region} data-product-plugin={pluginId}>
      <View key={pluginId} {...viewProps} />
    </div>
  );
}
