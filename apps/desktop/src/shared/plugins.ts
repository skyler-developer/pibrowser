export interface PluginAction {
  pluginId: string;
  command: string;
}

export interface PluginToolbarItem extends PluginAction {
  label: string;
  needsTab: boolean;
}

export interface PluginInfo {
  id: string;
  name: string;
  version: string;
  capabilities: string[];
  status: "disabled" | "enabled" | "failed";
  error?: string | undefined;
}

export interface PluginView {
  installed: PluginInfo[];
  toolbar: PluginToolbarItem[];
  managementAvailable: boolean;
}

export type PluginResult = { ok: true } | { ok: false; error: string };

export interface PluginsApi {
  view(): Promise<PluginView>;
  install(): Promise<PluginResult | null>;
  setEnabled(id: string, enabled: boolean): Promise<PluginResult>;
  uninstall(id: string): Promise<PluginResult>;
  run(action: PluginAction, target?: { tabId?: string }): Promise<PluginResult>;
  onChanged(listener: (view: PluginView) => void): () => void;
  onError(listener: (error: string) => void): () => void;
}
