// Re-export of the shared address resolver (matrix D1): the logic lives in ../shared/address so the
// renderer's new-tab composer can use the same rules as the omnibox without importing main code.

export { ENGINE_LABEL, engineSearchUrl, resolveInput, externalProtocolOf, safeDecodeURIComponent } from "../shared/address";
export type { ResolvedInput } from "../shared/address";
