// Shapes shared by the main process, the preload and the renderer (the shell's own IPC).
// Agent event shapes come from the agent package as types only.

export * from "./tabs";
export * from "./omnibox";
export * from "./shell";
export * from "./translation";
export * from "./history";
export * from "./permissions";
export * from "./projects";
export * from "./agent";
export * from "./conversations";
export * from "./settings";
export * from "./chrome";
export * from "./channels";

export type { AgentElementReference, AgentEvent, AgentMode, AgentSettings, AgentTranslateBatch, AgentTranslateBatchResult, CustomApi, CustomAuthStyle, CustomModelConfig, CustomProviderConfig, DiscoverModelsRequest, DiscoverModelsResult, ModelCatalogModel, ModelCatalogProvider, ModelProviderSettings } from "@pibrowser/agent-core";
