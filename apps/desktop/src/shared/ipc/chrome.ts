// Shapes shared by the main process, the preload and the renderer (the shell's own IPC).
// Agent event shapes come from the agent package as types only.

export interface ChromeExtensionEntry {
  id: string;
  name: string;
  version: string;
  description: string;
  manifestVersion: number;
  source: "store" | "unpacked";
  enabled: boolean;
  permissions: string[];
  hasOptions: boolean;
  hasAction: boolean;
  /** Latest official update found this run. Added permissions always require user review. */
  update?: { version: string; addedPermissions: string[]; removedPermissions: string[] };
  error?: string;
}

export interface ChromeExtensionsView {
  /** False in temporary windows, which never load the persistent profile's extensions. */
  managementAvailable: boolean;
  /** Monotonic snapshot revision; async reads and notifications can arrive out of order. */
  revision: number;
  storeUrl: string;
  checkingUpdates: boolean;
  updateError?: string;
  entries: ChromeExtensionEntry[];
}

export interface ChromeExtensionsApi {
  /** Opens the extensions tab or focuses the existing one; resolves its tab id. */
  openTab(): Promise<string>;
  view(): Promise<ChromeExtensionsView>;
  installUnpacked(): Promise<ChromeExtensionsView | null>;
  /** Installs one store id through the same official download and permission-confirmation path as Chrome import. */
  installStore(id: string): Promise<ChromeExtensionsView>;
  setEnabled(id: string, enabled: boolean): Promise<ChromeExtensionsView>;
  uninstall(id: string): Promise<ChromeExtensionsView>;
  openOptions(id: string): Promise<void>;
  openStore(): Promise<void>;
  checkForUpdates(): Promise<ChromeExtensionsView>;
  /** Updates a store extension, asking first when the downloaded manifest adds permissions. */
  update(id: string): Promise<ChromeExtensionsView>;
  onChanged(listener: (view: ChromeExtensionsView) => void): () => void;
  /** ⌘R on the extensions tab with the given id: the view is read again. */
  onReload(listener: (tabId: string) => void): () => void;
}

/** One Chrome profile the import can read; `id` is the profile directory name (Default, Profile 1, …). */
export interface ChromeProfile {
  id: string;
  name: string;
}

/** What the import found in a Chrome profile, before anything is written. */
export interface ChromeImportPreview {
  bookmarks: number;
  folders: number;
  /** Distinct pages among the newest visits, after the history cap. */
  history: number;
  /** Cookies in the profile; values are not read before the import asks for the keychain. */
  cookies: number;
  extensions: ChromeImportExtension[];
}

export type ChromeImportSkipReason = "disabled" | "builtin" | "manifest-v2" | "missing" | "unsupported";

/** One extension of a Chrome profile as the settings page sees it: installable from the store or a local
 * directory, or left out with the reason. Local directories are not shown. */
export type ChromeImportExtension =
  | { id: string; name: string; source: "store" | "unpacked"; status: "installable" }
  | { id: string; name: string; status: "skipped"; reason: ChromeImportSkipReason };

/** The same list for the import itself, which also needs the local directory of an unpacked extension. */
export type ChromeImportCandidate =
  | { id: string; name: string; source: "store"; status: "installable" }
  | { id: string; name: string; source: "unpacked"; path: string; status: "installable" }
  | { id: string; name: string; status: "skipped"; reason: ChromeImportSkipReason };

export interface ChromeImportOptions {
  bookmarks: boolean;
  history: boolean;
  /** Logins: cookies with their values decrypted through the system keychain. */
  cookies: boolean;
  extensions: boolean;
}

/** The result of one import; counts say what changed, every extension names its outcome, and a data
 * kind that could not be read carries `error` instead of leaving the report silently incomplete. */
export interface ChromeImportReport {
  bookmarks: { added: number; folders: number; skipped: number; error?: string };
  history: { added: number; error?: string };
  /** `failed` cookies could not be decrypted or were refused by the session; `appBound` ones use Chrome's App-Bound Encryption (Windows Chrome 127+), which only Chrome can open; `expired` ones were left out on purpose. */
  cookies: { added: number; expired: number; failed: number; appBound?: number; error?: string };
  /** Why the extension list could not be read; set instead of `extensions` in that case. */
  extensionsError?: string;
  extensions: Array<
    | { id: string; name: string; status: "installed" | "already-installed" | "cancelled" | "failed"; error?: string }
    | { id: string; name: string; status: "skipped"; reason: ChromeImportSkipReason }
  >;
}

export interface ChromeImportApi {
  /** Chrome profiles on this computer; empty when Chrome is not installed. */
  scan(): Promise<{ profiles: ChromeProfile[]; lastProfile: string | null }>;
  preview(profileId: string): Promise<ChromeImportPreview>;
  run(profileId: string, options: ChromeImportOptions): Promise<ChromeImportReport>;
  /** Closes the first-launch guidance for good; importing closes it too. */
  dismissPrompt(): Promise<void>;
}
