// Provider registry (ADR 0040 decision 13). Settings and the panel list providers from here, so a new
// adapter never touches UI code.

import type { ProviderAdapter } from "./contract.js";

const providers = new Map<string, ProviderAdapter>();

export function registerProvider(adapter: ProviderAdapter): void {
  providers.set(adapter.id, adapter);
}

export function getProvider(id: string): ProviderAdapter | undefined {
  return providers.get(id);
}

export function listProviders(): ProviderAdapter[] {
  return [...providers.values()];
}

export function unregisterProvider(id: string): void {
  providers.delete(id);
}
