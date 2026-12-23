// Shared model-catalog client: one module-level cache of the offline built-in catalog plus the
// display-name resolver used by the settings page, the Agent panel's quick switcher and the shell.
// The main process caches the same DTO, so remounts must not refetch it.

import { useEffect, useState } from "react";
import { CUSTOM_MODEL_DEFAULTS, type CustomProviderConfig, type ModelCatalogProvider } from "../../shared/ipc";

let catalogCache: ModelCatalogProvider[] | null = null;

/** The offline built-in catalog, with a retry that flips back to loading before refetching. */
export function useModelCatalog(): { status: "loading" | "ready" | "error"; providers: ModelCatalogProvider[]; retry: () => void } {
  const [providers, setProviders] = useState<ModelCatalogProvider[]>(catalogCache ?? []);
  const [status, setStatus] = useState<"loading" | "ready" | "error">(catalogCache ? "ready" : "loading");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (catalogCache) return;
    let active = true;
    void window.piBrowser.settings.modelCatalog().then((result) => {
      catalogCache = result.providers;
      if (active) {
        setProviders(result.providers);
        setStatus("ready");
      }
    }).catch(() => {
      if (active) setStatus("error");
    });
    return () => { active = false; };
  }, [attempt]);
  return {
    status,
    providers,
    // Retrying flips back to loading before the effect issues the new fetch.
    retry: () => {
      setStatus("loading");
      setAttempt((current) => current + 1);
    },
  };
}

/** Best-effort short name of a provider/model selection: the custom config's display name, the
 * catalog's model name, or the model id when neither source knows it. */
export function resolveModelName(
  providers: ReadonlyArray<ModelCatalogProvider>,
  customProviders: ReadonlyArray<CustomProviderConfig>,
  selected: { providerId: string; modelId: string },
): string {
  const custom = customProviders.find((provider) => provider.id === selected.providerId);
  const customModel = custom?.models.find((model) => model.id === selected.modelId);
  if (customModel) return customModel.name || customModel.id;
  const catalogModel = providers.find((provider) => provider.id === selected.providerId)?.models.find((model) => model.id === selected.modelId);
  return catalogModel?.name ?? selected.modelId;
}

/** Whether the selected model declares image input: false for a text-only model, true for a vision
 * model, null when neither the catalog nor the custom configuration knows the selection (a paste is
 * then not blocked; the provider decides). A custom model without `input` accepts text and images. */
export function modelAcceptsImages(
  providers: ReadonlyArray<ModelCatalogProvider>,
  customProviders: ReadonlyArray<CustomProviderConfig>,
  selected: { providerId: string; modelId: string },
): boolean | null {
  const customModel = customProviders.find((provider) => provider.id === selected.providerId)?.models.find((model) => model.id === selected.modelId);
  if (customModel) return (customModel.input ?? CUSTOM_MODEL_DEFAULTS.input).includes("image");
  const catalogModel = providers.find((provider) => provider.id === selected.providerId)?.models.find((model) => model.id === selected.modelId);
  return catalogModel ? catalogModel.input.includes("image") : null;
}
