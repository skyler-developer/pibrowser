export type CompanionTransport = "relay" | "tailscale";
export type CompanionRelayState = "connecting" | "online" | "offline" | "unauthorized" | "storage";

export interface CompanionSettingsView {
  enabled: boolean;
  endpoint: string;
  transport: CompanionTransport;
  relayState?: CompanionRelayState;
  relayKeySaved?: boolean;
  development: boolean;
  devices: Array<{ id: string; name: string }>;
  invitation?: { link: string; expiresAt: number; pending?: { name: string; comparison: string } };
}

export interface CompanionSettingsApi {
  get(): Promise<CompanionSettingsView>;
  enable(endpoint: string, transport?: CompanionTransport, accessKey?: string): Promise<CompanionSettingsView>;
  disable(): Promise<CompanionSettingsView>;
  invite(): Promise<CompanionSettingsView>;
  copyInvitation(): Promise<void>;
  decide(comparison: string, allow: boolean): Promise<CompanionSettingsView>;
  revoke(id: string): Promise<CompanionSettingsView>;
  onChanged(listener: (view: CompanionSettingsView) => void): () => void;
}
