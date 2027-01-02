# ARCHITECTURE.md — 源码地图

This file is the source map for the current implementation: code ownership, runtime boundaries, and build and verification commands. Product scope lives in the PRD (`docs/product/`) and decisions with rationale in `docs/adr/`; both ship with the repository and are not required to use this map. Update it when a directory, command, or implementation boundary changes.

Naming: the product ships as **PI 浏览器** (`productName` in `apps/desktop/package.json`); the repository and every code identifier use the stem `pibrowser` (ADR 0023): package scope `@pibrowser/*`, JS identifiers `piBrowser` (for example `window.piBrowser`), `PI_BROWSER_` for environment variables and constants, the internal `pibrowser://` scheme and the `com.pibrowser.*` application id. The earlier code names `OpenAgentBrowser` and `oab` are retired; they remain only where recorded evaluation evidence is recognized.

## Layout

```
apps/desktop/            Electron shell
  src/main/              Main process:
    index.ts             windows, IPC registration, shell layout bounds, page context menu wiring, permission routing
    shell.ts             Shell record, the main partition constant and the browser-menu view contract shared by the IPC modules
    shell-input.ts       validated input parsing for the shell's IPC (points, product-menu payloads)
    ipc/                 domain IPC registration split out of index.ts: one module per area (window, tabs, agent,
                         conversations, settings, projects, plugins, downloads, permissions, translation,
                         scheduled tasks, companion, chrome extensions/import, omnibox, browser data (history and
                         bookmarks), shell); each declares `registerXxxIpc(shellApp)` and the narrow
                         `Pick<ShellApp, ...>` host it needs; there is no separate history module
    overlay-view.ts      loads one overlay view's renderer bundle with its view= query (status bubble, translate
                         bubble, shell tooltip, browser menu, site info, omnibox popup, area capture, permission prompt)
    floating-panel.ts    native Agent float: independent frameless window, default/minimum 320×480 bounds,
                         placement, always-on-top behavior and renderer load lifecycle; macOS uses transparency,
                         Windows uses an opaque resizable native surface to keep native resizing working
    task-page-url.ts     task-page URL classification shared by tabs.ts and task-browser.ts without an import cycle
    permission-decision.ts  the permission-decision key set shared by the permission prompt and the shell
    area-capture.ts     native screen selection window, capture permission, export and cropped image result
    tabs.ts              TabManager: one WebContentsView per tab, rail order, pin/mute, find, zoom, error pages
    favicons.ts          page icons: fetches a tab's icon in the main process with the tab's own session and
                         serves it to the shell from memory over `pibrowser-icon://` (handler on the default
                         session only; 1 MB per icon, 256 entries, 16 MB total)
    menu.ts              application menu (Chrome-aligned) with platform-native menu accelerators
    file-name.ts         portable download/save names, including Windows device-name and trailing-dot handling
    local-file-preview.ts  reads one image for the panel's preview: the same roots as the reveal action
                         (`allowedRevealPath`), a regular file only, images by content, at most 16 MiB,
                         answered as a data URL or a reason — the renderer never gets a `file://` URL
    session-file.ts      managed session-path containment with Windows case, drive and UNC semantics
    plugin-host.ts       installed plugin catalog, namespaced commands and opaque per-window state
    plugin-contract.ts  validates manifests, inputs and outputs; plugin-worker.ts embeds QuickJS/WASM
    chrome-extensions.ts Chrome Web Store/unpacked install, restore, permissions and tab/window bridge
    chrome-extension-updates.ts  Electron-free store update discovery (official update endpoint, version and
                         permission comparison) and the load/commit/rollback transaction the runtime applies
    address.ts           re-exports the shared URL-vs-search resolver (src/shared/address.ts) for the
                         omnibox; the same rules also drive the new-tab composer's URL detection
    history-store.ts     browser history (500 entries) behind omnibox suggestions and the Cmd-Y page
    search.ts            engine suggestion proxy (Google / DuckDuckGo / Bing) for the omnibox
    bookmarks.ts         bookmark store of pages and folders (Cmd-D, bookmarks bar, import); removes a folder with its contents
    chrome-import.ts     Chrome profile reader for the import (ADR 0026): profiles, bookmarks, the newest history (a temporary
                         copy of the locked database, removed after reading) and the extension list; Electron-free
    chrome-keychain.ts    reads Chrome's cookie key for the import: macOS keychain (`security`) or Windows Local State DPAPI (legacy `v10` only; `v20` App-Bound cookies are reported, not decrypted)
    chrome-import-service.ts runs one import through the bookmark and history stores, the browser session and the extension host, and reports
                         each data kind and extension separately
    downloads.ts         will-download tracking, per-window toolbar feedback and download records
    zoom-store.ts        per-site zoom memory persisted to userData
    error-page.ts        failed-navigation copy and metadata for the shell-rendered error surface
    agent.ts             AgentProcess: forks the agent utility process and relays MessagePort events
    conversation-claims.ts  one conversation, one window: which window's agent process holds each session file
    companion.ts         opt-in mobile pairing, device grants, prompt receipts and reply snapshot/delta broadcasts
                         to paired phones (ADR 0041); the WebSocket transport lives in companion-relay.ts
    companion-relay.ts   outbound relay connection and encrypted per-phone channels; uses the same companion request handlers
    task-browser.ts      local-mode target ownership and page-scoped CDP over the agent MessagePort
    task-page-cdp.ts     CDP commands the host rewrites on their way to a task page: an emulated viewport never
                         resizes the native view past its bounds
    agent-cursor.ts     the in-page agent cursor (ADR 0038): queues the cursor events of every Input.* command
                         TaskBrowser forwards and runs them in the page's isolated world (world 1002); injected
                         into TaskBrowser by agent.ts so task-browser.ts keeps no Electron runtime import
    agent-cursor-event.ts  Electron-free cursor model: which CDP commands are input actions, the label state
                         that picks between the model's label and a verb, and the CursorInput TaskBrowser drives
    agent-cursor-script.js  the overlay's source, injected as raw text: a closed shadow root on a top-layer
                         popover host (arrow, press ripple, label chip) that never takes a click
    cli-service.ts       external Agent CLI control plane (ADR 0028): one token-gated local socket (unix socket
                         or Windows named pipe), framing and routing to an injected delegate; no business logic
    windows-cli-pipe.ts  Windows stream adapter for LocalCliPipe.cs (ADR 0039). The helper is built by
                         apps/desktop/scripts/build-cli-pipe.mjs into out/cli and shipped via extraResources.
    cli-bridge.ts        CliService delegate: diagnose from the tab registry, task commands via AgentProcess
    cli-calls.ts         host-side call-id registry correlating CLI task frames: a late result from an
                         interrupted or still-running call never settles a newer frame of the same task
    cli-endpoint.ts      endpoint.json contract (userData path, socket/pipe address, token); the CLI reads the same file
    cli-validate.ts      shell-side input validation copy for the CLI control plane (desktop never imports agent-core values)
    cli-install.ts       the `~/.local/bin/pibrowser-cli` launcher (`pibrowser-cli.cmd` on Windows) written while the
                         external Agent CLI is on, and the app target `ensure-running` starts; a file without the
                         marker is never overwritten
    serialized-queue.ts  the shared mutation serialization (a failure-safe promise chain) the stores and hosts run their writes through
    settings.ts          current settings schema, workspace preparation, secrets.json (safeStorage) and the dev .env loader
    keychain.ts          OS-keychain adapter SettingsStore uses to encrypt provider keys
    discovery-request.ts hardened model-discovery requests (keeps a stored key from being redirected to another endpoint)
    status-bubble.ts     link status bubble: Chrome-style docked view at the page area's bottom-left
    shell-tooltip.ts     shell tooltip: sized around the box the shell measured, kept above the page views
    translate.ts         per-window translation service: per-tab state, local ELD language detection, selection and hover,
                         and translation batches for the page and the standalone quick translation tab
    translate-page-script.js  isolated-world paragraph/selection reads, bilingual or translation-only blocks and restore
    translate-bubble.ts  native overlay for the omnibox translation panel, selection tool and selection card
    permission-prompt-view.ts  permission request bubble: the view under the omnibox chip, drawn from the pending request
    ui-text.ts           main-process user-visible text in the UI language: source pairs over app.getLocale()
    task-store.ts        validated task records and separate conversation metadata; retention protects live tasks
    receipt-progress.ts  what one browser receipt means for a task's outcome (ADR 0042); pure so tools/receipt-progress.test.mjs drives it
    scheduled-tasks.ts   profile-wide scheduler backed by Croner and an atomic JSON store (at most 100 schedules, newest 20
                         runs each); dispatches one local task at a time, keeps the shell's failure message on a run that
                         cannot start, and moves stores with invalid JSON or records aside as `.corrupt`
    prompt-references.ts trust-boundary validation of the page-reference payloads a prompt IPC carries
    prompt-images.ts     validation of the images a prompt IPC carries, and their task-directory file names
    replay-export-file.ts  the shell's half of the replay export: normalizes the proposed file name (path separators and control characters removed, stem capped at 200 UTF-8 bytes, `.html`) and refuses a document that is not text or exceeds 64 MB; Electron-free so tools/replay-export.test.mjs covers it
    raw.d.ts             type declarations for Vite `?raw` / `?inline` imports: `?raw` embeds the translate,
                         agent-cursor and element-picker page scripts; `?inline` inlines the product logo
    redact.ts            redaction helpers the network log stores through: secret-looking keys and URL userinfo never reach a log file
    project-store.ts     canonical local projects, recent order, pinned and removed records and default selection
                         (projects.json: 24 visible entries plus 24 removed ones parked behind them; selecting
                         a removed folder again revives its id, pin and local task count)
    network-log.ts       per-tab API log (ADR 0008): CDP Network session per page view -> index.jsonl + <seq>.json / .jsonl
    console-log.ts       per-tab console log (ADR 0025): webContents console-message -> index.jsonl + <seq>.json, same lifecycle
    page-menu.ts         Chrome page context menu variants (matrix E1) plus the Translate item; Electron-free so
                         tools/page-menu.test.mjs checks every context and both UI languages
    page-element-picker.ts  the sidebar's element picking (PRD §10 第 82 项): owns the pick lifecycle over
                         TabManager tabs, injects page-element-script.js into the page's isolated world,
                         refreshes positional paths and reports stale element references
    page-element-script.js  the picker's injected source (raw text): hover outline and bounded element
                         evidence collection in an isolated world
  src/preload/           Sandboxed preload exposing window.piBrowser.{tabs,omnibox,agent,history,browserHistory,
                         bookmarks,downloads,permissions,auth,settings,companion,projects,scheduledTasks,shell,
                         plugins,chromeExtensions,chromeImport,translation}; window.piBrowserUiLanguage carries the UI language to the renderer once
                         (synchronous `ui:language`); standalone globals (window.piBrowserBrowserMenu, window.piBrowserSiteInfo,
                         window.piBrowserOmniboxPopup, window.piBrowserStatusBubble, window.piBrowserShellTooltip,
                         window.piBrowserTranslateBubble, window.piBrowserPermissionPopup, window.piBrowserAreaCapture,
                         window.piBrowserFloatingPanel) feed
                         the browser menu, site-info panel, omnibox suggestions, the status bubble, the shell tooltip, the
                         translation bubble, the permission bubble, the screenshot capture window and the Agent float; extension-compat.ts aligns browser.*
                         with the enhanced chrome.* APIs
  src/renderer/src/      React shell and UI composition
    main.tsx, App.tsx     app assembly, window snapshot, slot geometry and capability injection
    FloatingAgentPanel.tsx the Agent float's second renderer surface; composes AgentPanel and HistoryDrawer against the
                         same owning Shell, receiving tab, settings and Agent events and transferring the live snapshot
                         and Lexical draft in either direction without resubmitting a prompt
    shell-*.ts(x)         the shell split out of App.tsx: shell-tabs.ts (tab registry and per-tab conversation binding),
                         shell-settings.ts (settings and bookmarks snapshots with retry), shell-overlay.ts (the
                         shell's own popover and its focus hand-off), shell-layout.tsx (layout state, the panel's
                         edge drag and the PanelResizer component), shell-pages.ts (internal-page and workbench
                         openers; workbench destinations replace the current tab's route, while the project
                         picker's 管理项目 alone opens a new adjacent tab)
    BrowserMenu.tsx      right-hand toolbar menu, keyboard navigation and the extensions list
    AgentPanel.tsx       conversation, task events, shared session-bar toolbar (reference, mode pills, project, model); mirrors the composer draft and sends it; Markdown.tsx renders safe Markdown, and markdown-table.ts parses table rows (a pipe inside inline code or written `\|` stays in its cell; a row wider than the header folds into its columns); panel layers are positioned inside the panel — the expanded table dialog is portalled to `.agent-panel` and the image chip preview (`chip-popup.ts`) is clamped to the sidebar — because the page view covers the renderer outside it (`tools/panel-layer-gate.test.mjs`)
    agent-panel-*.ts(x)  the panel split into focused modules: agent-panel-entry-view.tsx (how one conversation row
                         draws), agent-panel-parts.tsx (head, search, suggestions, queued follow-ups, page attachment),
                         agent-panel-regen-menu.ts (regeneration popover state and layout), agent-panel-view-state.ts
                         (disclosure overrides, copied marker, live elapsed), agent-panel-log.ts (tail following and
                         in-conversation search), agent-panel-references.tsx (the @ reference picker's data, keyboard
                         model and panel), agent-panel-turns.ts (fork / regenerate / retry), agent-panel-draft.ts
                         (the composer's unsubmitted content per conversation), agent-panel-send.ts (prompt submit,
                         queue, stop, new-tab URL/search actions), agent-panel-bridge.ts (agent IPC subscriptions and
                         the mode switch), agent-panel-page.ts (page-attachment actions), agent-panel-screenshot.ts
                         (Screenshot Chat capture), agent-panel-preview.ts (local file preview), agent-panel-mark.ts
                         (the blank new tab's idle mark), agent-panel-thread.tsx (the message log), agent-panel-composer.tsx
                         (the composer toolbar and the new-tab draft actions)
    conversations.ts     ConversationStore (ADR 0020): one snapshot per conversation, pure reducer over task events; routes task-less queued-dropped events by session file; importTransfer carries the active snapshot and running-task route between the docked and floating renderers
    agent-entries.ts     builds entries from live and recorded events and projects each turn's execution timeline for the panel and export
    markdown-parse.ts    the Markdown block and inline parser Markdown.tsx renders from; a pure module so the replay export can render a reply the same way without React
    LocalFilePreview.tsx  the panel's own modal preview of a local image a local-mode reply linked to:
                         data URL from the main process, whole-image fit with zoom steps, reveal, and one
                         note per failure reason
    replay-export.ts     renders one ConversationDetail as a self-contained HTML replay (same entries as the panel replay; every text escaped, only http(s)/mailto addresses as links, prompt images as data URLs, a CSP that admits no script or external resource); the history row's 导出回放 hands the result to shell.saveReplay
    HistoryDrawer.tsx    history: current-page/all groups in the sidebar, search/filter/continuation, the new-tab history column and the row menu (pin, rename, fork, export replay, delete); the column's 本地 list groups conversations by project (项目 group, PRD §10 第 92 项)
    history-drawer-*.ts(x)  the drawer split into focused modules: history-drawer-dialogs.tsx (row action menu, delete
                         confirmation, rename dialog), history-drawer-rows.tsx (conversation and live rows), history-drawer-resize.ts
                         (the column's edge drag), history-drawer-overlays.ts (row menu / rename / delete state and focus),
                         history-drawer-data.ts (history list and project registry reads), history-drawer-actions.ts
                         (open / fork / export replay), history-drawer-groups.tsx (mode filter, title search, grouping,
                         the 项目 section)
    ModelSwitcher.tsx    icon-only composer model quick switcher (A12); the regenerate-with-another-model entry lives in AgentPanel
    AreaCaptureView.tsx  full-display selector and annotations in an isolated renderer; returns only the accepted crop
    Composer.tsx         the composer: Lexical plain-text editor; pasted images become inline atomic chips in the text flow (ImageChipNode, the same mechanism as the reference/quote chips); selected-text quote chips cap the Lexical wrapper and chip at 160px, keep the full quote in the DOM/tooltip and reveal Remove on hover/focus; reports the draft; its chip nodes, editor-state conversion and draft/prop types live in composer-nodes.tsx, composer-serialize.ts and composer-types.ts
    TaskGroupPage.tsx    internal task-group home (`pibrowser://task-group/<id>`): member cards with close and activate, bookmark-all and a new-tab entry
    PanelIcon.tsx        the panel's stroke icons
    ProjectPicker.tsx    the input card's top-row project picker: a 24px pill (选择项目 or the project name),
                         inline recent-project chips while none is bound, and a search menu with 管理项目
                         (a new tab right after the current one; the menu closes) / 创建项目 (the menu stays
                         open behind the folder picker and the trust confirmation and closes when the flow
                         ends) and no unbind row (the pill's × clears the selection);
                         locked once the conversation's first prompt is sent (PRD §10 第 36、95 项);
                         ConversationStore fixes the project per conversation
    ProjectManagerPage.tsx workbench 我的项目 page (`pibrowser://projects`), routed in the current tab beside
                         the history column from the sidebar's 项目 entry, or opened in a new adjacent tab from
                         the picker's 管理项目: card grid with local task counts, search, seven-way persisted sort
                         (default by latest task activity), pinned section, open / new local task, remove with
                         confirmation; an open right AI panel stays visible and attaches the current workbench page
    project-manager-sort.ts, project-manager-card.tsx, project-manager-dialogs.tsx  the manager split: the persisted
                         sort model, one project card, and the sort menu / remove confirmation with their focus moves
    ProjectTrustDialog.tsx 信任此文件夹吗？ modal shared by every project-creation entry
    project-creation.ts  the shared folder picker -> trust dialog -> register-and-select flow behind those entries
    SearchableSelect.tsx accessible searchable dropdown shared by project and model pickers; optional
                         pinnedSectionLabel (a heading above the scroll box), searchClearable (清空搜索),
                         keepOpen footer actions and pinned (a menu only its caller closes)
    searchable-select-options.ts  the option model and the filter/group helpers the dropdown draws from
    modal-focus.ts         the Tab focus trap every modal dialog shares (import prompt, project trust, manager
                         confirmations)
    AddressBar.tsx       omnibox input, suggestions and keyboard model
    address-bar-*.ts(x)  the address bar split into focused modules: address-bar-icons.tsx (toolbar glyphs),
                         address-bar-text.ts (compact URL form, host, modifier dispositions), address-bar-suggestions.tsx
                         (dropdown rows, the two suggestion sources, the native popup bridge and the suggestions view),
                         address-bar-site-info.tsx (the site-info panel), address-bar-popups.ts (translation panel,
                         site-info and page-zoom popup state)
    BookmarksBar.tsx     bookmarks bar and folder menus
    FindBar.tsx          in-page find bar
    HistoryPage.tsx, Downloads.tsx  the Cmd-Y history page, download feedback and the Cmd-Shift-J downloads page
    SettingsPage.tsx, BackendSettings.tsx, CompanionSettings.tsx, ModelSettings.tsx,
    CustomProviderDialog.tsx, ModelCatalogClient.ts, SettingsSelect.tsx, SettingRow.tsx,
    provider-presets.ts, highlight.ts  settings surfaces: the Agent backend row and the mobile connection
                         section, model/provider configuration, the catalog client, provider presets and the
                         Markdown highlighter
    settings-page-parts.tsx, settings-page-search.tsx  the settings page split: sections, shortcut reference, search
                         index, shared controls, and the search field with its result list
    PermissionPrompt.tsx, permission-prompt-store.ts, PermissionPromptView.tsx, permission-text.tsx  Chrome's permission prompt:
                         the omnibox chip's state and timers, the request bubble's view and its copy
    AuthPrompt.tsx, ImportPrompt.tsx  HTTP auth and Chrome-import prompts
    ChromeExtensions.tsx, ChromeImportSettings.tsx  extension management and Chrome import settings
    TrafficLights.tsx    window traffic lights
    StatusBubble.tsx, ShellTooltipView.tsx, TooltipLayer.tsx, tooltip-placement.ts  link status bubble and the
                         shell tooltip views and placement
    TranslateBubble.tsx  native overlay UI and shared language controls
    TranslationPage.tsx  bundled translation settings and quick translation, including streaming sentence correspondence
    UserImages.tsx, ImageChip.tsx  pasted-image previews and the composer's inline image chip
    image-only-text.ts   the `@name` text of an image-only turn (the task title and hosted tab title too)
    pibrowser.d.ts       renderer types for window.piBrowser and the shell globals
    app.css              shell layout and component styles; loaded before agent-panel.css
    styles/              the shell's own styles, split out of app.css into an ordered @import index and one file
                         per area (shell-base, shell-chrome, shell-toolbars, shell-pages, shell-translation,
                         shell-panel, shell-permission, shell-settings, shell-projects, shell-scheduled-tasks)
    agent-panel.css      Tabbit-aligned panel tokens and layouts; loaded after app.css
    product-plugin-host/ bundled provider selection, slot mounting, workbench contributions and desktop-to-SDK adapter
    product-plugins/     static registration lists for tab providers and trusted workbench pages, including
                         Scheduled Tasks and the trusted PageElementAction element-picking contribution
    ScheduledTasksPage.tsx, ScheduledTaskForm.tsx  the scheduled-tasks workbench contribution with an injected local scheduling capability;
                         sidebar navigation reuses the current tab, and an open right AI panel stays beside the page
    installed-plugin-ui/ settings UI and subscriptions for sandboxed third-party plugins
    ui-text.ts           renderer UI text in the UI language: source pairs; reads window.piBrowserUiLanguage at load
    platform.ts          host-platform facts for the renderer (shortcut hints and OS-specific labels) over
                         navigator.platform
    assets/              renderer assets: model-icons.svg, product-logo.png
  src/shared/            IPC channel names, payload shapes and the shared LAYOUT constants (`ipc.ts` re-exports the
                       domain modules under `ipc/`: agent, channels, chrome, conversations, history, omnibox,
                       permissions, projects, settings, shell (LAYOUT), tabs, translation); platform shortcut
                       definitions (shortcuts.ts), the pure URL-vs-search resolver shared by the address bar
    ui-locales.ts        generated offline catalogs for the twelve non-source UI languages; literal and variable-template messages
                       and the new-tab composer (address.ts), the plugin registry list (plugins.ts),
                       the history column layout (history-column.ts), the UI-language helpers
                       (ui-language.ts), the scheduled-task draft, limits and preload API types
                       (scheduled-tasks.ts), the mobile connection settings view and API types (companion.ts),
                       translation preferences and sentence offsets (translation.ts), the shell's
                       blocklist matcher (blocked-host.ts), and the hosted-conversation tab title (session-title.ts,
                       80 code points, no ellipsis; applied by tab id while the new-tab surface is shown,
                       including during its initial blank navigation)
  verify/                Electron checks; shell-ui.cjs is the broad shell/panel surface check, extensions.cjs the
                         deterministic local MV3 lifecycle check and store-extensions.cjs the opt-in real-store
                         network check kept separate from it (extension-updates.cjs runs under plain node and
                         covers the deterministic store update lifecycle); chrome-import.cjs, external-cli.cjs,
                         external-mcp.cjs (real shell plus the official MCP Client over pibrowser-cli mcp
                         stdio), external-agent.cjs, local-file-preview.cjs, agent-error.cjs, floating-panel.cjs
                         (docked <-> floating transfer, bounds, close and crashed-renderer close),
                         scheduled-tasks.cjs, task-browser.cjs, page-menu.cjs, translate.cjs,
                         plugins.cjs, tab-visual.cjs, companion.cjs cover their named surfaces; permission-prompt.cjs covers the E4 chip and
                         bubble (no default button, Escape keeps the request, a decision turns the chip into a
                         confirmation, a stored block applies without a prompt) and external-url.cjs a URL handed
                         over by another application; tab-close-unload.cjs covers the E7 unload dialog on a user
                         tab close (留在本页 keeps the tab with no history entry, 离开 records it for reopening);
                         task-panel.cjs checks that task tabs, a task ending on a task page and claimed tabs
                         leave the sidebar as the user left it (PRD §10 第 88 项; `TASK_PANEL_LAYOUT=vertical` /
                         `TASK_PANEL_MODEL=real` switch the layout and drive the agent with the configured
                         model instead of the fixture server);
                         composer.cjs drives the Lexical composer for the scripts and
                         composer-images.cjs drives pasted images through the real agent to a local fake model;
                         main.cjs is the `verify:cdp` entry, pin-debug-port.cjs pins the CDP port synchronously
                         before the app module loads for every in-process harness, vendor.mjs vendors the files the verify pages load
                         over file:// (`pnpm --filter @pibrowser/desktop vendor`), cleanup-profile.cjs removes a
                         verify profile, and pages/, plugins/ and extension-fixture/ hold the fixtures
apps/mobile/            Expo and React Native companion for iOS and Android, packaged as standalone installers per platform, with a local Expo Web preview (ADR 0041)
  index.ts              the Expo entry (registerRootComponent)
  assets/               product icon, Android adaptive layers, native launch image and web favicon, all derived from the desktop app icon
  src/                  App.tsx the chat surface (pairing, history drawer and search, loading states),
                         client.ts the SecureStore pairing credentials, request ids and companion request API,
                         relay.ts the encrypted relay client channel, useCompanion.ts the connection lifecycle
                         and reconnect receipt recovery
  src/assets.d.ts       module type for the bundled PNG assets
packages/companion-protocol/  Versioned companion schemas, pairing links and portable relay encryption shared by Electron and Expo (ADR 0041)
packages/agent-core/     Agent core on the pi SDK. No Electron, no Playwright.
  src/path-utils.ts      Windows/POSIX path containment and safe task-artifact name segments
  src/index.ts           createBrowserAgentSession: pi session with coding-agent defaults off
  src/project-context.ts project rule files (AGENTS.md/CLAUDE.md chain) for a selected project,
                         injected as pi's <project_context> prompt section (ADR 0031)
  src/browser-tools.ts   The single chat-mode browser tool: one tool whose `action` enum is the
                         read-and-browse whitelist itself (ADR 0024)
  src/chat-read-guard.ts chat mode's read guard: pi's built-in read opens only the window's network
                         and console log directories
  src/browser-repl.ts    per-task Playwright REPL, queued/running waits, deadline/Stop and persistent receipts
  src/browser-repl-worker.ts  the worker thread the REPL script runs in
  src/repl-value.ts      what a REPL script's return becomes in a receipt: JSON with binary data replaced by a
                         size marker, cut to its head and tail past RECEIPT_VALUE_LIMIT
  src/screenshot-budget.ts  a page capture's own 30s budget, kept apart from the task's 10s action default
  src/browser-element-facts.ts  facts about the control a failed locator action targeted, appended as the
                         receipt's "Element:" line (its state and the text its aria-describedby or title names)
  src/browser-evidence.ts runtime navigation/network/page issues, outcome, recovery and page roles
  src/browser-error-hints.ts  actionable guidance appended to common Playwright script failures in receipt
                         messages, inside the 4000-character message budget
  src/browser-js-tool.ts  the local browser_js tool, including query_receipt and structured receipt events
  src/references.ts      resolves the pages a prompt references into inline content (bounded reads, 15 s each)
  src/site-blocklist.ts  user-declared off-limits domains; tool-level refusal in chat, navigation checks in local
  src/fork-session.ts    forks a saved session file whole or up to a user turn; the source is never modified
  src/interrupted-reply.ts re-injects a stopped turn's partial text so "继续" resumes it (idempotent)
  src/tab-title.ts       bounded tab-title fetch for task inventories (5 s cap, degrades to URL)
  src/translate.ts       stateless translation batches, with partial JSON-string updates for quick translation;
                         validates the final sentence mapping and retries one unusable reply
  src/deliverables.ts    create_docx / create_xlsx tools, written under the session's working directory —
                         the selected project, else the deliverables directory (~/Downloads/PI 浏览器)
  src/prompt.ts          Personas per mode: CHAT_PROMPT (read and browse), LOCAL_PROMPT (act)
  src/protocol.ts        MessagePort message shapes between shell and agent (types only), plus the
                         external-CLI task messages (cli.task*; ADR 0028)
  src/cli-protocol.ts    External Agent CLI frames, endpoint.json reading and validation (ADR 0028);
                         exported as @pibrowser/agent-core/cli
  src/model-catalog.ts   Offline pi provider/chat-model catalog and single-key eligibility rules
  src/model-discovery.ts Explicit OpenAI/Anthropic custom-endpoint model discovery
  src/external-backend.ts External Agent backend host side (ADR 0040): maps a backend's narrow events onto
                         AgentEvent, serves the six browser tools and answers permission requests
  src/external-session.ts One conversation on an external backend (ADR 0040): the backend session that owns the
                         real context plus the pi session file kept as the transcript record
  src/external-prompt.ts  Instructions and per-turn context an external backend receives (ADR 0040)
  src/worker.ts          Utility-process entry: hosts the BrowserAdapter, one pi session per conversation and —
                         where the prompt names one (ADR 0040) — an external backend session instead; dispatches
                         `translate.batch` / `translate.cancel` and forwards `translate.batch.progress`
                         for streamed quick translation, without a conversation or a saved transcript. The process
                         keeps its shared state in a WorkerContext (the port, the adapter, the directories, the
                         conversation map, the pending requests) that the module-level handlers (open, answerPrompt,
                         answerSteer, answerCli, answerDiscover, answerTranslate, forkConversation, handleMessage)
                         receive explicitly, so `run()` is only the setup and the port wiring
  src/working-directory.ts Resolves one conversation's validated project cwd or the mode-specific fallback
  src/bundled-skills.ts  installs the skills bundled with the package (skill-creator, ADR 0033) into the agent
                         skills directory on first boot; an installed copy is never overwritten
  src/goal.ts            goal mode (ADR 0029): the pi extension that appends one continuation message while the
                         goal is active and a continuation is still expected
  src/page-fetch.ts      page-context fetch for REPL scripts: reads a URL with the page's cookies, CORS/CSP rules
                         and origin (8 MB cap; text, JSON or file output)
  src/page-identity.ts   joins the shell's per-target ids to the scoped REPL's Playwright pages over their shared
                         CDP wire
  skills/                bundled agent guides installed into the agent directory on boot (skill-creator,
                         extension-creator; ADR 0033)
  verify/                Phase 1 script, the network-log session check, the daily replay-check / scroll-check gates,
                         the pi integration check (pi-integration.mjs), the project-context check (project-context.mjs)
                         and the capability benchmark driver (bench.mjs)

packages/cli/           pibrowser-cli: the external Agent entry point (ADR 0028). JS in on stdin, JSON receipts
                         out on stdout, over the desktop's token-gated local socket (unix socket or named pipe).
  src/mcp.ts             Standard MCP over stdio (ADR 0044): six task tools, argument validation and structured
                         results translated into the same CLI frames; no HTTP or CDP listener
  src/index.ts           Argument parsing (including `ensure-running`, which starts the app through the launcher and
                         waits for the endpoint, failing with CLI_APP_NOT_INSTALLED when there is none), endpoint
                         discovery (MISSING / CONTROL_PLANE_OFF / STALE friendly errors), the NDJSON socket client
                         and exit codes 0/1/2
  src/skill-install.ts   Skill package install/uninstall: copy + wholesale replace + .pibrowser-managed
                         marker; refuses to replace or remove a same-name directory without the marker
  src/bin.ts             Process entry (argv/stdio -> cliMain); bundled by apps/desktop/scripts/build-cli.mjs
                         into out/cli, and the app installs a launcher at `~/.local/bin/pibrowser-cli`
                         (`pibrowser-cli.cmd` on Windows) when the external Agent CLI switch is on
  bin/pibrowser-cli.mjs  Development launcher that runs dist/bin.js directly
  skill/                 The skill package: SKILL.md + references/{cli,recovery}.md + agents/openai.yaml
packages/external-agent/  External Agent backends (ADR 0040): provider contract, browser tool declarations and
                         one adapter per protocol. No Electron, no Playwright, no pi, no agent-core.
  src/index.ts           the package entry: public exports plus registerDefaultProviders(), the only place a
                         new provider is added
  src/contract.ts        ProviderAdapter / BackendSession / BackendHost / ToolDeclaration and the narrow event
                         vocabulary agent-core maps onto the panel's AgentEvent in exactly one file
  src/tools.ts           the six browser tools and their per-mode set (chat: browser_tabs, browser_read_page)
  src/registry.ts        registerProvider / getProvider / listProviders; the panel and settings list from here
  src/process.ts         executable resolution (PATH, then well-known install directories), version gates,
                         bounded command runs for probes, the platform-correct start of a CLI (a Windows
                         `.cmd` shim goes through the shell with every argument quoted, an empty one
                         included), and process-tree termination (a CLI leads its own group on POSIX and
                         its group is ended when it exits; `taskkill /T` on Windows; tracked children are
                         killed when the agent process exits)
  src/jsonl.ts           JSON-RPC over NDJSON with a frame cap, backpressure and reject-on-close
  src/lines.ts           NDJSON reader for provider streams that are not JSON-RPC (Claude Code stream-json)
  src/text.ts            clipping and summarising helpers shared by the adapters
  src/tool-payload.ts    the tool-call payload contract the three adapters share: input/output caps, the open-call
                         limit, stderr and interrupt budgets, prompt-image reading, and the result-text projector
  src/signals.ts         combining a turn's cancellation with a tool call's own abort signal
  src/mcp/gateway.ts     loopback MCP gateway (127.0.0.1, ephemeral port, per-session bearer token) that serves
                         the session's tools to Claude Code and ACP agents
  src/codex/             `codex app-server` adapter: dynamicTools / isolatedDynamicTools, approvals, item/tool/call
  src/claude/            the user's own `claude` CLI over stream-json and its control protocol
  src/acp/               the generic Agent Client Protocol adapter and the DeepSeek Harness descriptor
  testing/               scripted stand-ins (Codex app server, Claude CLI, ACP agent) used by the conformance tests
  verify/                claude-mcp.mjs (the real Claude Code client against the gateway) and dsh-acp.mjs
                         (the real DeepSeek Harness handshake and model discovery); neither sends a model turn
packages/browser-adapter/ Browser access layer. The only place that imports Playwright.
  src/index.ts           BrowserAdapter: connect over CDP, tab registry, tab -> Page by target id
  src/page-context.ts    generic DOM -> markdown renderer plus per-site content recipes (bilibili etc.)
  verify/                Utility-process CDP worker used by the phase 2 verification
packages/plugin-sdk/     Public product UI contracts and theme defaults; no desktop or Electron dependency. Also
                       exports the shared tab-view atoms: the icon set, labels and render order all
                       three tab plugins use, plus the tab rows and drop index the strip and rail render through
packages/plugin-top-tabs/ Default horizontal tab view
packages/plugin-vertical-tabs/ Default vertical tab view
packages/plugin-tab-groups/ Optional provider for both tab regions
tools/                   Repository-level tests (`node --test` files for pure modules, package boundary rules,
                         the UI text gate ui-text-gate.mjs used by ui-language.test.mjs), the tracked
                         tabbit-visual-baseline.* drift check (tools/tabbit-lab/ stays local, not distributed)
                         and companion-relay.mjs, the self-hosted relay server `pnpm companion:relay` runs
                         (routing, slot eviction, registration auth and frame/buffer limits; see
                         [Self-hosted companion relay](#self-hosted-companion-relay))
docs/reference/          Tracked desktop UI and interaction guidelines; not part of the build
evaluation/              Cross-version capability/latency harness and archived evidence runs; methodology in
                         evaluation/methodology.md, drivers in evaluation/harness/ (run-pibrowser.mjs for PI 浏览器,
                         ledger.mjs for the fixed regression set, lib.mjs shared helpers, cli-setup-server.mjs for
                         the loopback CLI fixture pages, panel-probe.mjs and mitm-capture.py probes); the
                         Tabbit-side driver (run-tabbit.mjs) and wire probe (wire-probe.mjs) stay local, not distributed
top-level patches/       pnpm patches: electron-chrome-extensions, electron-chrome-web-store
```

## Process model (ADR 0003)

```
+--------------------- apps/desktop (Electron) --------------------+
|  main process: window, TabManager, remote debugging :PORT        |
|     ^  IPC (tabs)                  | MessagePort (tabs)            |
|  renderer (React)                 v                               |
+-------------------------------- agent utility process -----------+
|  agent-core (pi session, tools, browser_js REPL, codemode)       |
|     |  calls the abstraction                                     |
|  browser-adapter (Playwright connectOverCDP -> 127.0.0.1:PORT)  |
+-------------------------------------------------------------------+
```

The main process is the only place that touches `WebContents`. The agent process never imports Electron; it identifies tabs by the CDP target id the main process sends it.

PI 浏览器 product plugins are not pi extensions. Installed third-party plugins run in a fresh QuickJS/WASM VM per request in a dedicated Worker. `plugin-host.ts` exchanges bounded JSON with the Worker; guests do not access the shell, Agent or `WebContents`. The shell renders validated menu and toolbar contributions; installed plugins cannot mount React views. Bundled views are composed separately in the trusted product renderer.

Chrome extensions are a separate runtime owned by `chrome-extensions.ts`, `electron-chrome-extensions` and `electron-chrome-web-store`. Only the persistent `pibrowser-main` partition loads them. Store and unpacked installs show native permission confirmation from the staged bundle's manifest. Installs, enable/disable and uninstall serialize their local registry writes; startup restores only the recorded version. Store updates check the official endpoint at startup and every five hours, download the actual manifest before deciding, and apply automatically only when no permission is added. Added permissions stay pending until the user reviews them. The old bundle is kept until the new one loads and its record commits; a load or write failure reloads it, while disabled extensions never run just because an update landed (ADR 0043). The pinned Web Store dependency patch restricts IPC to the official top-level origin, validates version paths before use and prevents a second upstream install. Extension actions in the browser menu use the existing extension bridge and native popup windows. Extension pages are excluded from Agent tab registration and blocked by the Agent browser tools. Compatibility covers the tested extension paths. The checked-in verification entry points are listed under [Commands](#commands).

## 插件优先与宿主边界

**宿主提供浏览器基础能力、原子 API 与扩展点；其余 UI、交互和功能优先由插件实现。** 宿主保留真实标签与导航、窗口与原生网页视图、登录态、权限与凭据、Agent 核心循环以及插件生命周期。UI 随应用默认交付，不代表必须写进宿主；宿主可新增可复用、按需授权的能力或区域，但不应新增某个插件专用的状态、命令目标、样式或渲染分支。当前边界由 [Boundaries](#boundaries-enforced-by-eslint-asserted-by-pnpm-test) 中的依赖规则与插件验证覆盖。

- `main.tsx` 装配 `product-plugins/index.ts` 的内置清单；清单通过包名引入插件与样式，`App.tsx` 提供窗口几何和 `ProductUiSlot`。`@pibrowser/plugin-sdk` 定义区域、标签快照和原子 API；`product-plugin-host/tabs.ts` 将私有 `TabSummary` 映射成公开快照，并注入新建、激活、关闭、移动和打开原生菜单等操作。独立插件包只依赖 `@pibrowser/plugin-sdk`，不引用桌面 IPC，也不直接调用 `window.piBrowser`；`product-plugins/index.ts` 中由桌面源码装配的可信工作台页面与元素拾取贡献（Scheduled Tasks、Projects、Translation、PageElementAction）运行在宿主渲染进程内，直接调用 `window.piBrowser`。
- 标签上下文菜单由宿主提供 Chrome 标签动作。产品插件可通过 `openContextMenu(id, items?)` 追加通用有界展示项，并只收到自己所贡献项的选择 ID；宿主动作仍由宿主执行。独立坐标菜单 `openMenu` 也只接收有界展示数据并返回所选 ID。主进程校验菜单项数量、层级、ID/标签长度和坐标，不理解分组等插件业务，也不暴露任意 Electron 菜单动作。
- `@pibrowser/plugin-top-tabs` 和 `@pibrowser/plugin-vertical-tabs` 分别提供默认横栏和竖栏。任务打开的标签页在这两个默认栏中按会话自动收进「任务：<会话名>」任务组（外部 Agent CLI 的任务以任务名充当会话名入组，B-075；其结果页也按任务名保留，同名单任务复用）（Tabbit 对齐形态 B-034，2026-12-15 改版：一枚普通样式的任务标签页打头——圆点占 favicon 槽位、组名为标题、折叠箭头占关闭按钮槽位——成员标签作为普通标签紧随其后，点击任务标签页只折叠/展开成员，组首页 `pibrowser://task-group/<id>` 从成员标签右键「Open Task Group Home」或插件 SDK `tabs.openGroup` 进入）；`taskRole` 保留内部语义（result 保留复用、login-handoff 交接），不再渲染逐 tab 文字徽标；任务正在操作（借入或自建）的标签页由宿主在标签摘要上标记 `taskOperating`，两个默认栏不在标签上画常驻标记，只在该标签页悬停弹出的提示里写明「Agent 使用中」，任务释放后提示即恢复默认（PRD §10 第 55 项）。`@pibrowser/plugin-tab-groups` 是可选内置包，启用后替换两个区域，拥有自己的分组状态、UI 和样式；标签右键负责建组/加入/移出，点击原位组头编辑名称与颜色，组头右键折叠/展开或解散，并支持拖入/拖出和连续成员排序，横竖切换保留组状态。停用后恢复默认标签栏，不改真实标签或激活状态。分组和开关仅保留在当前窗口，不跨重启保存。
- 任务标签页行的圆点在任一成员被 Agent 操作时呼吸（`prefers-reduced-motion` 下静止）；组首页标签页的 favicon 是主题强调色圆点，随系统主题切换（PRD §10 第 55 项）。
- **依赖方向**：`desktop` 依赖独立插件包和 SDK，插件依赖公开 SDK 与 React，不反向引用桌面源码。各插件通过 `styles.css` 入口交付样式，使用 SDK 的默认主题与 `--pibrowser-tab-*` 覆盖变量，不依赖宿主的 `app.css`。
- `pnpm pack` 可分别交付 SDK 和插件的 JS、类型声明及 CSS；仓外消费需要可解析的 SDK、React 和支持包内 CSS 导入的构建工具。PI 浏览器目前只在构建时注册这些可信包，已安装的 PI 浏览器不能通过「安装本地插件」导入它们。编译期集成与第三方命令插件是不同的交付路径。
- **已安装的第三方命令插件（开发者预览）**：宿主读取本地 `plugin.json` 与一个自包含 JavaScript 入口，复制到用户配置目录，不执行安装脚本；安装后默认停用，启用即授权清单能力，版本与启用状态持久化，命令状态按窗口保存但不跨重启，临时窗口不加载第三方贡献，目录逐条校验现行清单，格式无效的条目跳过并记录警告。`contributes.commands` 声明命令，宿主按 `pluginId` 与命令 ID 路由；经验证的 `ui.menus` 与 `ui.toolbar` 由宿主绘制，不提供第三方 React 挂载。声明 `tabs.read` 后只能读到当前窗口的 `{id, active, pinned}`，不含标题、URL 或网页内容。
- 第三方插件执行在专用 Worker 的新建 QuickJS/WASM VM 中进行：输入是命令 ID、已验证目标、许可的标签快照和插件自己的窗口状态，`command: null` 是启用探针，输出仅保存为不透明 JSON；每个运行时只允许一个进行中的请求，内存、耗时和数据大小受限，无 Node、DOM、网络、文件、Electron、Agent、凭据或任意 IPC。停用、卸载或运行失败时撤回贡献并终止 Worker。`pnpm verify:plugins` 验收内置分组的横竖替换与停用回退，以及第三方命令、菜单、权限与隔离；`apps/desktop/verify/plugins/tab-inspector` 是第三方命令测试夹具，不是分组插件。插件设置分组隐藏期间（PRD §10 第 87 项），`verify:plugins` 与 `verify/tab-visual.cjs` 打印 `VERIFY-SKIPPED` 后直接返回，只覆盖跳过标记、不计为绿色验收。
- 新功能优先验证「只改插件能否改变展示或规则」「撤下插件能否恢复默认且不损伤核心状态」。现有 UI 按需迁移；第三方自写 UI 不在当前能力范围内。

## Shell UI (Chrome-aligned, Tabbit-shaped agent panel)

Every feature that adds or changes desktop UI must use [DESIGN.md](DESIGN.md) for visual and motion decisions and the [UI and interaction guidelines](docs/reference/ui-interaction-guidelines.md) for interaction, implementation boundaries, and review. Apply the checklist to the affected surfaces; this does not require a rewrite of untouched screens.

The renderer draws the Chrome/Tabbit header in three rows: a horizontal tab strip (default) ending
in `+`, an omnibox row (back/forward/reload, site info, address pill with the bookmark star, zoom
chip, `» Chat` panel toggle, and the browser menu), and an optional bookmarks bar. Below it the page area
and the agent sidebar sit side by side. The vertical rail (collapsible to icons) is still available
from View > Show Vertical Tabs; `tabLayout` is a persisted setting. Page content is native: every tab
is a `WebContentsView` laid out by the main process, so all geometry must agree on both sides.
`src/shared/ipc.ts` exports `LAYOUT` (strip/omnibox/tab-strip heights, rail widths, sidebar width)
and the main process's `contentBounds` uses the same numbers plus the live `panelWidth`/
`railCollapsed`/`showBookmarksBar` state; the renderer mirrors them through the CSS variables
`--panel-w`, `--rail-w`, `--strip-top`, `--header-h`, `--page-top` (page area, below the bookmarks
band) and `--panel-top` (sidebar top: vertical layout keeps it beside the bookmarks bar).

Shell popups that hang into the page area include the browser menu. It opens from the rightmost three-dot button, which shows the active download count. The menu runs in a sandboxed `WebContentsView` with a dedicated preload. It groups window actions, history, downloads, extensions, the bookmarks bar, contributed toolbar commands, Find and Settings. The main process keeps the page visible behind it. One menu view is built with the window and kept loaded, hidden between opens, at the price of one more renderer process per window (about 110 MB resident, the same as the tooltip view's): an open pushes its state and shows the view as soon as the renderer reports the menu's size (a few milliseconds; a view built per click needed a new renderer process and the whole shell bundle, which took 200–1000 ms and let a second press or a lost window focus cancel a menu the user had not seen yet), and the close empties it. A view that fails to load or never reports the menu's size in time is replaced and the open retried once; a view that crashes while the menu is on screen, or a second failure, is reported to the trigger.

The site-info panel and omnibox suggestions also hang into the page area, so each
one is its own `WebContentsView` stacked above the tab views by the main process and loaded from the
same renderer bundle: the site-info popup and the omnibox suggestions dropdown (`--pibrowser-site-info` and
`--pibrowser-omnibox-popup` in `additionalArguments` select the view). Every hidden shell view loads the
bundle with a `?view=<name>` query (`site-info`, `omnibox-popup`, `permission`, `browser-menu`,
`status-bubble`, `translate-bubble`, `shell-tooltip`, `area-capture`), so CDP `/json/list` targets stay
distinguishable; a renderer-bundle target without a `view` query is a shell window. The shell keeps keyboard focus and
owns the dropdown's state (`shell.setOmniboxPopup` sends the rows, the selection and the omnibox
rectangle; the main process keeps the view between uses, re-attaches it on top when it is shown and
drops pointer reports that name a superseded row set). A press in the dropdown moves native focus to
its view; `shell.resolveOmniboxBlur` tells the shell whether the address bar's blur was that (focus is
returned to the shell and editing continues), a background tab the address bar just opened taking the
native focus as its view attaches (the shell returns focus and the edit outlives the bounce), or a click
elsewhere (editing ends). A press on the active native page (`TabManagerOptions.onPageInteract` →
`shell.onOmniboxPopupDismiss`) or outside the address bar in the shell ends editing and restores
the displayed page URL, even before suggestions appear. The title-bar drag regions accept clicks
while the address input is focused so empty chrome also dismisses editing.

The link under the pointer is drawn as Chrome's status bubble, in a third view of the same kind
(`--pibrowser-status-bubble`, `apps/desktop/src/main/status-bubble.ts`; renderer `StatusBubble.tsx`). The main
process creates the view with the window, keeps it attached and hidden, and docks it at the bottom-left
corner of the page area whenever it has text, re-attaching it above tab views created meanwhile. The view's
renderer runs Chrome's timing (80 ms show delay and a 120 ms fade-in, 250 ms linger and a 200 ms fade-out,
expansion after 1.6 s of hover), elides long URLs in the middle and reports the size the view needs, so the
view covers only what the bubble paints. The main process slides the bubble down out of the page when the
pointer comes within 20 px of it (`TabManagerOptions.onPagePointer` reports the active page's mouse moves),
which also keeps the view from intercepting clicks meant for the page. The bubble takes no keyboard input
and hides at once on a tab switch, a main-frame navigation of the active tab or a window blur.

Every tooltip for a shell element with a `title` is drawn the same way, in a fourth view
(`--pibrowser-shell-tooltip`, `apps/desktop/src/main/shell-tooltip.ts`; renderer `ShellTooltipView.tsx`), so
tooltips can reach into the page area and all look alike. `TooltipLayer.tsx` in the shell keeps the pointer
and focus handling: it moves the `title` off the hovered or focused element (and points the element's
`aria-describedby` at an invisible ruler). It measures the label and optional `data-tooltip-shortcut`
with the shared markup and `.tooltip` styles, places the box inside the window (`tooltip-placement.ts`)
and sends it over `shell.showTooltip`. The main process sizes the view around that box and leaves a small
margin for the arrow on the side facing the element. It re-attaches the view above the page views and
relays the state. `shell.hideTooltip` removes it; until the view has loaded, or when no
side holds the box, the native `title` tooltip stays. The view takes the pointer across its shadow
margin too, so a press inside it (which the shell document never sees) is reported by the view, hides
the tooltip and tells the shell over `shell.onTooltipConcealed`; the press itself is not replayed.

The Agent panel follows Tabbit's measured interaction and visual structure (ADR 0012, revised through
PRD §10 第 50–56 项; the panel surface was re-measured on 2.0.50): header actions 新对话 / 历史会话 / 搜索对话 (PRD §10 第 50 项; 新对话 appears only while a conversation exists, Tabbit 2.1.39), a local conversation stream with lightweight execution-step disclosure, page context,
a rounded composer and one shared toolbar across the sidebar, empty new tab and session surface. Its
order is `@` references and the two mode pills on the left, model/token on the right, then
the 32px Send/Stop button; the project chip is not in the toolbar but in its own attachment row above
the input card (DESIGN §7.7, local mode only). Assistant text streams: the agent forwards `text_delta` events in ~30 Hz
batches (never persisted), and the panel grows one agent row in place with a caret. Tool-call
deltas mark the current text as commentary. The persisted `message` event settles the row and
records its phase. The local turn projection keeps the final answer visible and collapses settled
steps and commentary in segments separated by steered user messages. It also serves history and
HTML replay. A reasoning model's thinking streams the same way into a separate
collapsible node above the reply: `thinking_delta` (transient, same batching) opens it while it
runs, and the final `thinking` event (persisted, so history replays it) settles and closes it.
Conversations run in parallel (ADR 0020): each one is a file-backed
session inside the single agent process, every event carries its prompt id and is routed by task id,
the renderer keeps one snapshot per conversation in a module-level store, and Stop targets the
active conversation. The history list shows running conversations. A queued follow-up retains the
executing task id so Stop remains connected. Cancellation drops exactly the queued bubbles and
preserves the executing turn and its result.
Conversations belong to tabs (ADR 0020): switching tabs swaps the panel to that
tab's conversation, and a tab that never sent one stays in its default state instead of showing
another tab's conversation. Each conversation owns its composer snapshot across tab, history, fork,
regeneration and deletion-driven switches. Choosing a mode returns focus to the composer; Escape
closes the reference picker from either the toolbar or editor and returns focus there. The blank
new-tab page header carries only the sidebar toggle, and the sidebar lists hold 新对话 and search;
the right panel adds 新对话 at the left of its actions only while a conversation exists (Tabbit
2.1.39). The session surface itself has no page header (guidelines §4.3) — its only control is the
top-left 展开侧边栏 toggle, and 新对话 / 搜索对话 sit inside the collapsible sidebar's own header. The composer card's top row is the project picker (ADR 0016, PRD §10 第 95 项): a pill that opens a search
menu over the 24 recent projects with 管理项目 (a new `pibrowser://projects` tab right after the current
one; the menu closes) and 创建项目 (native folder picker, then the trust confirmation; the menu stays open
behind both and closes when the flow ends) footers, offers no unbind row — the pill's × clears
the selection — and shows the most recent projects inline while none is bound. The renderer names a
project by id, or by the canonical folder the native picker just returned for its window; main refuses
any other path as a project directory (ADR 0016 decision 2). Empty drafts change in
place; the first prompt fixes the conversation's project, so the picker and × disable (PRD §10 第 36
项) and changing projects means starting a new conversation while running work continues in the
background. At 280px the
model/token row wraps below instead of overflowing; the project strip keeps its own row at the top of
the input card. The sidebar
history popover has collapsible 与当前页面相关对话 / 全部对话 groups. `TaskMeta.sourceUrl` records
the HTTP(S) source page of each prompt; a conversation is related when any retained turn matches the
current URL ignoring its hash, and related rows also appear under all chats. Detached and legacy turns
have no source URL and stay in all chats. Search, mode filters and row actions apply to both groups.
The new-tab sidebar starts collapsed. Its top-level navigation offers 对话, 定时任务 and 项目
(temporary windows omit 定时任务); 对话 keeps only
the 对话/本地 mode filter and groups pinned chats above 最近; under 本地 it also groups conversations by
project (项目 group, PRD §10 第 92 项). 项目 is a workspace-page entry that opens (or focuses) the
我的项目 page while the history column stays open, so the sidebar no longer keeps a project list of
its own (PRD §10 第 94 项). Rows carry only
title and relative time; no colored outcome dots
(Tabbit 2.0.50 DOM). On the new-tab surface the drawer is a left column behind the single
top-left 展开侧边栏 control (the composer stays usable beside it); its edge drags between 240 and 480px (capped at 45% of
the surface) and the width persists in settings; the narrow sidebar keeps the full overlay with a
back button. In native macOS fullscreen the system hides the traffic lights
until the menu bar reveals; the shell draws stand-in lights in the strip's clearance and blanks
the window title for that duration (Tabbit parity without native code). The right-side panel's
header carries 新对话 (only while a conversation exists), 历史会话 and 搜索对话; the session
surface's history drawer carries 新对话 and 搜索对话; the wide-view
shortcut was removed on 2026-12-15. Dragging and the
keyboard resizer still use the shared `panelWidth` state and main-process bounds contract. Cloud
tasks, sharing and other unavailable actions are not rendered as decorative buttons. The composer
takes pasted images as inline chips in the text flow (see "Pasted images" below).
The toolbar's 对话 toggle carries the product mark while closed and a collapse glyph while open.
Showing or hiding the sidebar uses the shared `panelSidebarWidth` state: main and renderer ease the
native page and panel between 0 and the preferred width together, quick reversals continue from the
current frame, and reduced-motion requests snap instead. Browser receipts join adjacent tool calls in
the same execution-step disclosure, with issue and recovery details available on expansion; a failed
step or an unconfirmed outcome is named once on that step's own row, not in the turn or phase rows
(PRD §10 item 56).

Consequences worth remembering:

- A React element cannot sit above a page view. Whatever replaces the page is an internal-page tab
  (`pibrowser://settings`, `downloads`, `history`, `extensions`, `projects`, `scheduled-tasks`, `task-group`, `translation`, `quick-translate`): `TabManager`
  keeps that tab's native view hidden (`register` and `applyVisibility`) and the shell draws the page of
  the active tab; the new-tab composer hides the view of an `about:blank` tab the same way. No shell
  overlay covers the page area.
- Handles that belong next to the page edge (the panel resizer) live inside the sidebar, not in the
  page rectangle, and the drag resizes the views live so nothing flashes.
- Failed main-frame navigations keep the failed URL and Chromium's native Back/Forward history. The
  renderer draws `navigation-error` over the hidden page view with a retry action; no synthetic
  `data:` error page is added to history.
- The shell mirrors main-process state rather than owning it: tab layout, rail collapse, panel
  width/visibility, full-URL display and the bookmarks bar all round-trip through main and come back
  as `layout`.

### Shell behaviour by parity batch

The [parity matrix](docs/reference/ui-parity-matrix.md) keeps specs, acceptance criteria, open items and known deviations; this section keeps what is actually wired.

- **Tab strip (C)**: Chrome-style tab fill, separators, round close buttons and a drag insertion indicator; the vertical rail shares selected / hover / pressed, pinned and collapsed states and scrolls the active tab into view. Grouping is a product plugin: in-place coloured group headers, inline rename with nine colours, collapse and dissolve from the header menu, and drag in/out that keeps real tab order contiguous in both layouts. On top of that, the pages a task's browser opens or adopts carry a `taskGroup` id (the conversation's session file); both default tab views render the task as one ordinary-looking tab (task dot in the favicon slot, the conversation's group name as its title, a chevron in the close-button slot shown on hover) with its member tabs inline after it; clicking it collapses or expands the members, and the internal task-group home opens from a member tab's context menu (「Open Task Group Home」) or the plugin SDK's `tabs.openGroup`; claimed user tabs and the session itself stay outside the group. `verify/tab-visual.cjs` covers light/dark, both layouts and a narrow window. When tabs overflow the horizontal strip they scroll inside `.tabstrip-list` (hidden scrollbar) while the new-tab button stays outside and always visible; the bundled views reveal the active tab or its collapsed group header within their own scroll box. A viewport resize or an active tab being pinned also reveals the selection. `verify/shell-ui.cjs` covers a 64-tab strip and rail, and `verify/plugins.cjs` checks crowded manual group bounds and activation.
- **Tab icons**: the main process fetches a page's icon with the tab's own session and serves the bytes to the shell from memory over the `pibrowser-icon://` scheme (`favicons.ts`, handler on the default session only). The shell draws icons in its own views, which run on the default session and hold none of a tab's login state, so an `<img>` there cannot load an icon a site only serves to a signed-in browser — ONES answers an anonymous favicon request with JSON, and Chromium then leaves a broken-image placeholder in the tab. A page that declares no icon still yields the site's implicit `/favicon.ico` (current Chromium reports it through `page-favicon-updated`); an address that answers with something that is not an image leaves the tab with the page glyph, only http(s) icon addresses are fetched at all, a cross-origin icon is requested without the partition's cookies or a Referer (so a CDN that checks Referer answers as anonymous), and a bookmark keeps the fetched bytes as a `data:` URL within the bookmark file's per-icon and total size budgets. `verify/shell-ui.cjs` (`PI_BROWSER_VERIFY_ONLY=favicons`) covers the signed-in icon, the glyph fallback and the bookmark.
- **Omnibox (D)**: `address.ts` resolves input with a known-scheme allowlist plus host:port / TLD / IPv4 / IPv6 / localhost rules. Visits always rank above the engine's suggestions (a user decision: late-arriving suggestions only append at the bottom, never moving a row already on screen), and the dropdown waits for both sources — or the engine's 400 ms deadline — before it appears, so the rows never reorder a moment later. Inline completion fills the field from the row under the typed text (a search suggestion or a visit whose address extends the typed URL); a row's content replaces the field only when the user moves to it with the keyboard. The reload control offers normal / hard / empty-cache-and-hard reload; the last one is session-wide because Electron cannot clear a single origin. The site-info panel is a React popup whose site-settings and cookie rows are disabled. Zoom steps through `setZoomLevel` and the indicator resets it.
- **Page services (E)**: the page context menu follows `context-menu` params (link / image / selection / blank / text field). ⌘F uses `findInPage` with a shell findbar (x/y count, ⌘G / ⇧⌘G, Esc clears). Per-site zoom persists in `zoom.json`. Permission requests go through a session-level handler into Chrome's prompt: a chip in the omnibox asks the question (`允许使用位置信息？`) and a bubble in its own native view under the chip (`--pibrowser-permission`, `permission-prompt-view.ts`) names the site in bold, lists each permission asked with Chrome's icon and wording, and stacks the choices as equal tonal buttons with no default action — 每次访问时都允许 / 仅限这一次 / 一律不允许 for location, camera and microphone (Chrome's one-time grants), 允许 / 屏蔽 otherwise. The bubble opens with the request; its close button or Escape only closes it, and the request stays behind the chip, which loses its text after 12 s and expires 6 s later without a decision being recorded. A decision turns the chip into a four-second confirmation (已允许 / 这次已允许 / 不允许) that opens the site info when clicked; 每次访问时都允许 and 一律不允许 are kept per origin for the session and applied to later requests without a prompt. Focusing the address bar closes the bubble, and a request that arrives while the user is typing in the address bar (a draft that differs from the page's address) shows only the chip. Another tab active hides the chip and bubble, and returning to the tab opens the bubble again; clicking the page leaves it open. A main-frame navigation or a closed tab drops the request, a newer request from any tab in the window drops the one still waiting (the shell shows one prompt at a time), and a request whose URL has no parseable origin (`data:`, `about:blank`) is refused without a prompt; every local file shares one key and is named by its file name. Permissions Chrome grants silently (full screen, clipboard writes, media keys, file-system and persistent storage, wake locks, speaker selection) are granted the same way, and read as granted to `navigator.permissions.query`. `verify/permission-prompt.cjs` covers the chip, the bubble, Escape, the chip reopening it, the confirmations and the stored block. Failed main-frame loads render `navigation-error` in the shell (above). `will-prevent-unload` asks with a blocking dialog on the user's own tabs on navigation and on a user tab close (`close()` passes `waitForBeforeUnload`; Electron's default skips beforeunload on close, and a hung renderer holds the close until it answers) — 留在本页 keeps the tab without a Reopen Closed Tab entry, 离开 closes it — while task pages and claimed tabs leave without asking (the model cannot answer a native dialog, and the claim hands the tab's unload decision to the task, ADR 0036); closing a window or quitting does not ask (Electron does not consult a WebContentsView's beforeunload then). HTTP auth uses an inline form in the header, and ⌘P the system print panel (window.print() is a no-op on task pages, reported as a `PRINT_BLOCKED` receipt issue).
- **History, bookmarks, downloads (H)**: ⌘Y, the History menu and the browser menu open or reselect the history tab (`pibrowser://history`, also reached by typing `chrome://history`): date-grouped visits with a search field, single delete and clear. The tab stays mounted in the background and reads the list again whenever it is shown or reloaded (⌘R); a row navigates the history tab itself and Back returns to the page, ⌘-click opens the row in a background tab. The Agent panel stays hidden on it, as on Settings and Downloads, and ⌘F focuses its search field. ⌘D and the address-bar star stay in sync through `bookmarks.onChanged`. The bookmarks bar is a 32px band whose favicons fall back from the icon captured at bookmark time to `/favicon.ico` to an initial-letter block. The bar lists the root entries; a folder opens its pages in a native menu, entries that no longer fit move into one overflow menu at the right end, and a right-click menu opens or deletes an entry (a folder together with its contents, after a confirmation). These menus are native because the bar sits above the page views, which React cannot cover. Downloads land in the system Downloads folder. If a popup’s navigation becomes a download while its document is still empty, the shell closes the popup after starting the download. The browser menu or ⌘⇧J opens the download list.
- **Navigation and windows (G)**: `target=_blank` and `window.open` open beside the opener instead of in a new window, and a popup-style `about:blank` is not overwritten by the new-tab surface. Only the selected tab’s view can paint. Background task pages keep a layout viewport through CDP. In the address bar ⌘-Enter opens in the background, ⌘⇧-Enter in the foreground and ⌥/⇧-Enter in a new window; ⌘-clicking a suggestion or history row opens in the background and ⌘⇧V pastes and opens. Esc stops loading, ⌘⌥←/→ switch tabs and ⌘←/→ go back/forward. ⌘T opens to the right of the current tab while the strip's `+` appends. The window title follows the page, and closing a tab returns to the opener or else the right neighbour. A tab dragged out of the window opens a new window, one dragged into another window joins it, and a link dragged onto the strip opens a tab. `mailto:` / `tel:` hand off to the system after confirmation (typing them in the address bar does not ask; on task pages and claimed tabs the navigation is blocked and reported as a `NAVIGATION_BLOCKED` receipt issue instead), certificate errors are denied by default with the error surface offering "仍要访问" remembered per host until quit (no blocking dialog, ADR 0036), and dropped files or `file://` links open a new tab. HTTP-auth and permission prompts on task pages are reported to the task's receipts as `WAITING_FOR_USER` / `USER_ACTION` issues.
- **Agent panel (F)**: see above. Execution steps render as four layers (DESIGN §7.6): a turn row (title → chevron → `用时 …`), per-phase rows (category icon + summary + real status), same-kind aggregate rows (`名称 ×N`, only when a kind repeats, their container capped at 384px with internal scrolling) and command nodes. A command node is the pill row (icon, action, status, duration, chevron; the raw tool name stays in the row's accessible text and `data-tool`) that expands into one tinted block holding the command, its return value — by default only the latest segment (last 12 lines, at most 2000 characters), capped at 256px with internal scrolling and an expand/collapse toggle for long output — and the exit code when the tool reported one. Local command details open on demand. In chat, a running node opens and collapses when it ends. The `tool` event carries `exitCode`, `input` is no longer cut to 200 characters and `output` is the tool's own return text.
- **Settings (S)**: the left navigation has five groups (the 插件 group is hidden for now, its UI is being reworked) including 从 Chrome 导入, with cross-group search and centred group cards, and the page has no header banner; ordinary preferences save immediately and typed text saves itself after a short pause (blur, Enter or leaving the tab still commits what is pending), API keys save separately and never echo a stored value, and clearing browsing data confirms in place. Chrome extension management is not a settings group but its own tab (`pibrowser://extensions`), opened from the browser menu's 扩展 → 管理 Chrome 扩展 and from the settings search; the 插件 group keeps built-in and developer plugins when it is shown. Model settings use a searchable provider/model dropdown plus the custom-provider modal described under "User data and settings".

## UI language

User-visible text follows the browser's own UI language, as Chrome's does (ExecPlan `docs/exec-plan/completed/2027-01-02-major-ui-languages.md`). Fourteen complete local catalogs are available: simplified Chinese (`zh`), traditional Chinese (`zh-TW`), English (`en`), Spanish (`es`), Hindi (`hi`), Arabic (`ar`), Portuguese (`pt`), Russian (`ru`), Japanese (`ja`), German (`de`), French (`fr`), Korean (`ko`), Italian (`it`) and Indonesian (`id`). `app.getLocale()` maps regional variants to those languages and unsupported locales to English (`src/shared/ui-language.ts`), fixed for the run with no in-app language setting. Chinese and English remain mandatory source pairs at each `t(zh, en)` call site; `tools/ui-locale-generate.mjs` extracts every literal pair and writes the other twelve catalogs into offline TypeScript data. Runtime translation never calls a service or model. Variable templates preserve and reorder balanced `${...}` expressions while inserting their evaluated values. Main-process text goes through `main/ui-text.ts`; the renderer reads `window.piBrowserUiLanguage` once through `renderer/src/ui-text.ts`, sets the document's `lang` and direction, and uses RTL for Arabic. Bundled tab plugins receive the same language on `ProductTabs` and use their own public SDK catalog, while a host that omits the language keeps the Chinese fallback. Translation requests carry `uiLanguage`, so worker and host failures use the same language as the bubble. Model-facing text, logs, protocol fields and CLI/IPC names are out of scope. Replay HTML localizes its own labels and writes matching `lang` / `dir` attributes while preserving conversation and command text. `tools/ui-language.test.mjs` requires exact, nonempty catalogs for every desktop, plugin and Agent source pair in addition to the original untranslated-text gate. `verify/page-menu.cjs` starts in any supported language through `PI_BROWSER_VERIFY_UI_LANGUAGE` and checks the real tab strip, Agent composer, suggestion descriptions, internal-page title, application menu, document language and direction; its full context-menu action matrix remains in Chinese and English.

## Boundaries (enforced by ESLint, asserted by `pnpm test`)

| From | May not import | Because |
|---|---|---|
| `packages/agent-core` | `electron`, `playwright`, `@pibrowser/desktop` | Agent core must stay embeddable; browser access goes through `@pibrowser/browser-adapter` |
| `packages/browser-adapter` | `electron` (type imports allowed), `@pibrowser/agent-core`, `@pibrowser/desktop` | Lowest layer; it runs inside Electron's utility process through globals, not the module |
| `apps/desktop` | `playwright`, `@pibrowser/agent-core` (type imports allowed), `@pibrowser/cli` (and `**/apps/desktop/**` deep imports) | Playwright lives in the agent process; the shell only locates the worker and talks over a MessagePort, and ships its own control plane instead of using the CLI package |
| `packages/plugin-*` | `electron`, `@pibrowser/desktop`, imports into `apps/desktop` (including type imports) | Plugins and SDK must be consumable without private desktop source |
| `packages/cli` | `electron`, imports into `apps/desktop` | The CLI must run standalone in any agent host; it talks to the browser only through the token-gated socket |
| `packages/external-agent` | `electron`, `playwright`, `@pibrowser/desktop`, `@pibrowser/agent-core`, `@pibrowser/browser-adapter`, `@pibrowser/cli`, `@earendil-works/*` | It owns its own contract and speaks provider protocols only; the host injects the browser tool host |
| `apps/desktop` (value imports) | `@pibrowser/external-agent` (type imports allowed) | Provider sessions live in the agent process; the shell only passes ids over IPC |
| `apps/mobile`, `packages/companion-protocol` | `electron`, `node:*`, `@pibrowser/desktop`, `@pibrowser/agent-core`, `@pibrowser/browser-adapter`, `@pibrowser/cli` (and `**/apps/desktop/**`, `**/packages/{agent-core,browser-adapter,cli}/**` deep imports) | The phone and the shared schemas depend on the platform-neutral companion protocol, not on desktop or agent internals |

`tools/boundary-rules.test.mjs` lints deliberate violations and asserts each rule fires exactly once, so a rule cannot be silently weakened.

## Development setup

- Use Node 24, as pinned in `.nvmrc`. With `nvm`, run `nvm use` from the repository root. If you need to install Node and `NVM_NODEJS_ORG_MIRROR` points to a mirror, unset it before running `nvm install`.
- Corepack provides the pnpm version pinned in `package.json`. If your user-level npm registry points to a mirror, run `export COREPACK_NPM_REGISTRY=https://registry.npmjs.org` before Corepack downloads pnpm. The repository's `.npmrc` pins dependency downloads to the official npm registry, and Electron binaries come from GitHub's official releases.

Enable pnpm and start the app from the repository root.

```sh
corepack enable
pnpm install
pnpm dev
```

Choose a provider and model in the app's **Settings**. See [User data and settings](#user-data-and-settings) for custom endpoints, model discovery and encrypted API key storage.

For `pnpm verify:pi`, set `DEEPSEEK_API_KEY` in the environment or copy [`.env.example`](.env.example) to `.env` in the repository root and fill in the key.

## Commands

Run these commands from the repository root after [setting up the development environment](#development-setup).

| Command | What it does |
|---|---|
| `pnpm install` | Installs dependencies from the official registry, then downloads the Electron binary (warns if GitHub is unreachable; retry with `pnpm electron:install`) |
| `pnpm dev` | Compiles workspace packages, then builds main/preload, starts the Vite dev server and launches Electron |
| `pnpm build` | `tsc -b` for packages, `electron-vite build` for the shell, then `scripts/build-cli.mjs` bundles the CLI and its skill package into `out/cli` and `out/skill` |
| `pnpm --filter @pibrowser/desktop start` | Runs `electron .` on the already-built shell (after `pnpm build`), without the dev server or watchers |
| `pnpm dist:mac` | `pnpm build`, then electron-builder packages `apps/desktop/dist/PI-Browser-mac-arm64.dmg` and `.zip` (unversioned artifact name, arm64 only, ad-hoc signed) |
| `pnpm dist:win` | Same build, then packages an NSIS installer and zip into `apps/desktop/dist/` (x64, unsigned); must run on Windows |
| `pnpm typecheck` | Type-checks packages and both shell tsconfigs |
| `pnpm typecheck:mobile` | Builds the shared protocol and checks the Expo client |
| `pnpm dist:mobile:android` | Builds the standalone Android APK (`expo prebuild` + `assembleRelease`, JDK 17 and `ANDROID_HOME` required; the APK is debug-key signed — a release keystore is needed for store distribution). Windows: run `gradlew.bat` in `apps/mobile/android` instead. |
| `pnpm prebuild:mobile:ios` | Generates the iOS Xcode project (`expo prebuild -p ios`); archive and sign from `apps/mobile/ios` in Xcode — full Xcode plus an Apple Developer identity required |
| `pnpm dev:mobile --web --localhost --port 8081` | Starts the local Expo Web preview. Connect it to the test relay via the pairing link from the disposable desktop build. |
| `pnpm --filter @pibrowser/mobile export` | Runs Expo's static export of the mobile companion app |
| `pnpm companion:relay` | Starts a self-hosted phone relay on loopback port 8787, with a TLS reverse proxy and an access key. See [Self-hosted companion relay](#self-hosted-companion-relay). |
| `pnpm verify:companion` | Real Electron, a disposable relay and a streaming fixture model verify pairing, history, request receipts, streaming, reconnect, stop and revocation. Start the Expo preview and set `PI_BROWSER_COMPANION_EXPO_URL=http://localhost:8081` for the mobile UI check. `PI_BROWSER_COMPANION_PREVIEW=1` keeps a fixture desktop open for interactive checks. |
| `pnpm lint` | ESLint over the whole repo, including boundary rules |
| `pnpm test` | On Windows, compiles the CLI pipe helper's test mode (`apps/desktop/scripts/build-cli-pipe.mjs --test`); then runs the repository tests under `tools/` (`node --test`), including package-boundary checks |
| `pnpm verify:pi` | Verifies pi with defaults off against a real model using `DEEPSEEK_API_KEY` ([setup](#development-setup)) |
| `pnpm verify:project-context` | Keyless check of project rule-file injection (ADR 0031): load order across the ancestor chain, `AGENTS.override.md` > `AGENTS.md` > `CLAUDE.md` precedence, agentDir exclusion, end-to-end `<project_context>` rendering and that pi's own context-file discovery stays off |
| `pnpm verify:chrome-import` | Built shell with a disposable profile and a synthetic Chrome directory named by `PI_BROWSER_CHROME_USER_DATA_DIR` and a cookie key named by `PI_BROWSER_CHROME_COOKIE_KEY` (never the user's own): the first-launch import offer and its focus trap, the settings section's preview and report, a second import adding nothing, the bookmarks bar's folder, overflow and context menus, and cookies written into the session |
| `pnpm verify:plugins` | Production Electron checks for Chrome-style bundled tab groups, native menu validation, default-view fallback and sandboxed command plugins; while the plugin settings group is hidden (PRD §10 item 87) it prints `VERIFY-SKIPPED` and runs nothing |
| `pnpm verify:page-menu` | Built shell with a disposable profile and a loopback fixture page: `PI_BROWSER_VERIFY_UI_LANGUAGE` checks every supported startup language, document direction, real shell labels and application menu; real right-clicks cover Chrome's page menu variants and actions in Chinese and English |
| `pnpm verify:translate` | Built Electron shell with a disposable profile, loopback fixture pages and a streaming model endpoint. Covers native menu and toolbar, mixed-language detection, display and restore, modifier hover, selection and copy, quick translation in both directions, superseded requests and theme/width checks |
| `pnpm verify:cdp` | Playwright over CDP from a utility process. The task REPL runs in the dedicated task-browser and external-CLI checks. |
| `pnpm verify:task-browser` | Real shell, utility, pi and scoped REPL with loopback fixtures: source detachment, HTTP/API/navigation issues, auth handoff, content review, async receipts, deadline/Stop recovery, roles, tab inventory, claiming other tabs, closing a claimed tab, reuse of kept result pages, settling a duplicate onto the original tab, closing beforeunload-guarded pages without a dialog, idempotency and chat parity |
| `pnpm verify:external-cli` | Real shell plus the external Agent CLI control plane (ADR 0028): endpoint.json publication and retry, concurrent enable/disable, token-gated local socket (unix socket or named pipe), diagnose/nodejs (declared effect, read + idempotent mutate, refusal without one)/resume/receipt/finish, business refusals after finish |
| `pnpm verify:external-mcp` | Real shell plus the official MCP Client over public `pibrowser-cli mcp` stdio (ADR 0044): initialize, six-tool discovery, read, request-id replay, claim, resume, receipt, finish, argument errors and the disabled-control-plane response |
| `pnpm verify:external-agent-claude` | The real Claude Code client against the loopback MCP gateway, without a login and without a model turn: connection, tool list, one real `mcp_call`, the refusal of a tool the mode withholds, the session's live permission rules (only this host's tools are allowed, every narrowed tool is denied) and a plugin hook that runs without the read-only profile and must not run with it (ADR 0040) |
| `pnpm verify:external-agent-dsh` | The real DeepSeek Harness (`dsh --profile acp`): probe, model and effort discovery through a throwaway session, and a session created with this host's gateway (ADR 0040) |
| `pnpm --filter @pibrowser/desktop verify:external-agent` | After `pnpm build`: the built shell with a scripted `codex` and `dsh` on PATH — the panel switches backend (a signed-out `claude` stays out of the list), a chat turn runs through each adapter with only the read-only tools, and the answers reach the panel once (ADR 0040) |
| `pnpm verify:extensions` | Real Electron check of the bundled/local MV3 extension lifecycle: install, disable/enable restore across process boundaries, one disposable profile; `PI_BROWSER_VERIFY_EXTENSION_DIR` opts into an unpacked third-party smoke, `PI_BROWSER_VERIFY_EXTENSION_DNR=1` adds modifyHeaders |
| `pnpm verify:extension-updates` | Deterministic Electron update lifecycle with local store bundles: same-permission automatic updates, expanded-permission review and cancellation, disabled updates that never load, failed checks that keep the old version, and uninstall cleanup |
| `pnpm verify:extensions:store` | Opt-in network check against the real Chrome Web Store: 20 MV3 extensions installed through the official CRX path, options-page / service-worker probes, restart restoration and clean uninstall (store markup, versions and remote rules can change; kept separate from the deterministic suite) |
| `pnpm verify:ui` | Built shell in Electron with a disposable profile and local pages: tab visuals, shell surfaces and the panel (stubs the model catalog and never starts the agent) |
| `pnpm verify:task-panel` | Built shell in Electron: the Agent sidebar keeps the user's own open/closed state while task tabs come to the front, while a task ends on a task page and after it ended; only the user's toggle changes it (PRD §10 第 88 项); `TASK_PANEL_LAYOUT=vertical` runs it with the vertical rail and `TASK_PANEL_MODEL=real` drives the real configured model instead of the local fixture server |
| `pnpm verify:floating-panel` | Built shell in Electron with a disposable profile and a streaming fixture model: docked ↔ floating transfer of draft and running task, 320×480 default/minimum geometry and 9px frame, native resize/move, remembered bounds, attach and independent close (PRD §10 第 102 项); `PI_BROWSER_FLOATING_PANEL_PREVIEW=1` keeps the second float open for interactive native and theme checks; Windows native behavior remains a real-machine acceptance item |
| `pnpm verify:scheduled-tasks` | Built shell in Electron with a disposable profile and a local fake model: create, pause/resume, edit, run now, stop and delete schedules on the `pibrowser://scheduled-tasks` workbench page; sidebar navigation and run history reuse the current tab; a due schedule runs in the background while queuing the next one without taking the foreground tab; temporary windows are refused |
| `pnpm verify:external-url` | Built shell in Electron: a URL another application hands over (`open-url` before the first window exists, then `second-instance`) opens as the active tab of the main window; `mailto:` is ignored |
| `pnpm verify:tab-close-unload` | Built shell with a disposable profile and a beforeunload-guarded loopback page: a user tab close asks the blocking unload dialog; 留在本页 keeps the tab with no Reopen Closed Tab entry, 离开 closes it and Shift-Cmd-T reopens it |
| `pnpm --filter @pibrowser/desktop verify:permission` | Built shell in Electron with a disposable profile and loopback pages: the omnibox permission chip and the bubble in its own view under it (E4) — focus with no default button, Escape closes the bubble and keeps the request behind the chip, a decision turns the chip into a confirmation, and a block stored for the site applies to the next request without a prompt |
| `pnpm test:evaluation` | `node --test` over the evaluation harness (`evaluation/harness/*.test.mjs`) |
| `pnpm verify:bench [--repeat N] [--only a,b] [--json file]` | Historical capability suite against a running shell; the task prompts address the local REPL surfaces (browser_js, codemode). Requires `DEEPSEEK_API_KEY` in `.env` and a prior `pnpm --filter @pibrowser/desktop vendor`; the `<debugPort>` argument is optional (the port is auto-read from the debug-port file). |
| `pnpm --filter @pibrowser/desktop verify:images` | After `pnpm build`: pasted images in the composer through the real agent process to a local fake model — inline image chips (thumbnail + file name, hover preview, removal), image-only send, the wire request, the user bubble, history replay, the text-only-model guard and the 280/360/560px sidebars (opens a window briefly; `shell-ui.cjs` stubs the catalog and never starts the agent, so real-agent checks go here) |
| `PI_BROWSER_VERIFY_ELEMENTS=1 pnpm --filter @pibrowser/desktop verify:images` | After `pnpm build`: run the loopback element-picker scenario with native input and a local fake model. Covers caret insertion, keyboard selection, hot replacement, stale references, queued sends and the 280/360/560px sidebars. Set `$env:PI_BROWSER_VERIFY_ELEMENTS = '1'` before running the pnpm command in PowerShell. |
| `pnpm verify:agent-error` | After `pnpm build`: failed replies through the real agent process to a local fake model — the server message in the muted 14/20 error line with its 32px 重试 pill and `role="alert"`, the raw provider envelope kept out of the UI, the localized status line for a non-JSON provider failure, and 重试 resending the prompt in the same conversation while history keeps every turn (opens a window briefly) |
| `pnpm verify:local-file-preview` | After `pnpm build`: local-mode replies link local file paths and open the panel's image preview through the real agent path to a local fake model — the image bytes, fit and zoom, the notes for a path outside the roots, a non-image and a missing file, chat-mode replies staying plain, and the 280 / 360 / 560px panel widths (opens a window briefly) |
| `PI_BROWSER_DEBUG_PORT` (embedder contract) | Chromium reads `--remote-debugging-port` once, during browser startup; the app appends the switch inside `main()` after its first `await`, so an in-process harness that imports `out/main/index.js` after awaiting can lose the race and leave the CDP server (and every agent-side browser tool) dead. Harnesses that import the app in-process (shell-ui, chrome-import, composer-images, companion, scheduled-tasks) append both `remote-debugging-port`/`remote-debugging-address` switches themselves during synchronous entry evaluation and hand the port over through `PI_BROWSER_DEBUG_PORT`; the app reuses the pinned port and skips its own append. Setting the variable without appending the switch fails at startup (see `pinnedDebugPort` in `apps/desktop/src/main/index.ts`). |

## Self-hosted companion relay

Use a machine with an HTTPS domain reachable by both desktop and phone. Install Node 24 and the root dependencies with `pnpm install --filter . --frozen-lockfile`. Generate a 32-byte random key with `openssl rand -hex 32`. Configure it as `PI_BROWSER_RELAY_ACCESS_KEY` in the relay process environment and start `pnpm companion:relay`. The listener binds to `127.0.0.1:8787` by default. `PI_BROWSER_RELAY_PORT` changes the local port.

Terminate TLS with a reverse proxy that forwards WebSocket upgrades and the `Authorization` header. For example, in Caddy:

```caddyfile
relay.example.com {
    reverse_proxy 127.0.0.1:8787
}
```

In the desktop's Settings → AI and agent → Mobile connection, enter the relay HTTPS origin and access key. After the relay connects, choose Pair a phone, scan the QR code in PI Browser's mobile companion and confirm the matching number on the desktop. The key is used for registering desktops. The mobile app uses its paired device key. Turn the connection off before changing the relay address or access key. Pair the phone again after changing the relay address; rotating the access key at the same address retains existing pairings.

Both endpoints make outbound WebSocket connections over TLS. The desktop reconnects and registers again after a relay restart. The relay routes frames in memory by desktop ID and connection, limits payload and buffer sizes and has no chat or model credentials. The companion's end-to-end channel pins the desktop's public key from the QR code, derives separate directional session keys with HKDF-SHA256 over an exchange with the desktop's pinned identity key and both endpoints' ephemeral X25519 keys (bound to the route id and endpoint), and authenticates frames with NaCl secretbox. The phone proves possession of its saved Ed25519 key on every fresh channel. Desktop pairing, revocation, task admission and request receipts share the existing companion logic. A disconnected phone checks the original receipt after reconnecting. The desktop stays awake with a regular window open.

Threat model: the relay operator and the network are untrusted. The relay sees the route ID and ciphertext only; it cannot read, forge or replay a channel, because the phone pins the desktop key from the QR code and the desktop verifies the phone's signed proof on every fresh channel. Phone sockets are not authenticated at the relay, so treat the route ID as semi-secret: a route carries at most 32 phones, evicts its oldest slot that never sent a request when a new phone arrives, and refuses a new phone while every slot has already sent its request (an in-flight one-shot request or an active subscription). The desktop drops a slot that never sends a request after 5 seconds. Rate-limit WebSocket upgrades at the reverse proxy. Whoever holds the access key can register a desktop for any route ID and replaces a desktop already registered under that ID.

## Browser tools

In chat, the single `browser` tool (ADR 0024) is defined by `createChatBrowserTool` in `packages/agent-core/src/browser-tools.ts`. Its `action` parameter's enum is the whitelist itself — the model cannot express a write operation because no action exists for it. pi's built-in `read` is separate (network logs, ADR 0008):

| Action | Playwright equivalent |
|---|---|
| `list_tabs` | — (shell tab registry; call first) |
| `goto` | `page.goto(url)` |
| `click_link` | `locator(selector).click()`, anchors only (chat mode's way to follow links) |
| `scroll` | `element.scrollBy` / `scrollTo`, page or a scroll container |
| `scroll_into_view` | `locator(selector).scrollIntoViewIfNeeded()` |
| `inner_text` | `locator(selector).innerText()` |
| `read` | `locator(selector ?? "body").innerText()`, truncated |
| `markdown` | `page.evaluate(domToMarkdown)`: the page as markdown (headings, lists, links, code, tables), truncated; starts with site-specific content on supported sites (bilibili video subtitles) |
| `wait_for` | `locator(selector).waitFor({ state })` |
| `screenshot` | `page.screenshot()` |

Both navigation actions are limited to web pages and the blank new-tab document: `goto` and `click_link` accept only `http:`/`https:` URLs and `about:blank`; `file:`, `javascript:`, `data:`, `blob:`, internal `pibrowser:`/`chrome:` pages and other schemes are refused before anything is clicked or loaded. A `file:` page the user already has open stays readable. A `click_link` that opens a new document (`target=_blank`, a named target or a `window.open` in the handler) is checked after the click too: the popup's address goes through the same blocklist and scheme rules, a violating popup is closed again, and an allowed popup stays open with its tab id in the receipt.

The tool takes an optional `tab` id and selector-based actions can take a nested `frame` chain. Local mode instead exposes only `browser_js` for browsing. Its task thread holds real Playwright objects connected through a host-scoped CDP transport over the existing MessagePort. The task's REPL scope persists across the runs of one task, and reusable logic has two task-scoped forms: a value or function kept on `globalThis`, or an ES module saved with `writeHelper(name, code)` under the task's `browser-helpers/` directory, listed by `helpers()` and imported by `loadHelper(name)` (the import URL is keyed on the file's mtime and size, so a rewrite is always the version loaded); helpers never outlive their task or reach other tasks. Locating degrades in the same REPL rather than through separate tools: Playwright locators first; for targets with no DOM node (canvas apps) the prompt directs a screenshot plus `page.mouse.click(x / dpr, y / dpr)`, and a screenshot receipt carries `value` with the image's pixel size, the current page's `devicePixelRatio` and viewport so image pixels map to CSS pixels (otherwise Retina clicks land off); and a raw CDP session is the last resort: `context.newCDPSession(page)` opens one on a target the task owns (the host accepts `Target.attachToTarget` with `flatten: true`) whose commands reach the page with the method allowlist and the method-level guards lifted — only the target-level invariants remain (the user's original tab cannot be closed, the user's tabs keep their site blocklist, auto-attachment stays host-managed) — under the prompt's contract alone (ADR 0035). Target routing stays at the task browser's root: a page session, raw included, answers only `Target.getTargetInfo` and `Target.setAutoAttach` here, while `Target.attachToTarget` (which mints a raw session for a target the task owns) and `Target.detachFromTarget` (which releases a host-issued raw or browser-level session) are decided there, so the user's tab stays open and new pages stay within the limit. Task scope starts with no new pages apart from result pages that earlier turns of the same conversation kept and the user has not moved; `context.newPage()` creates background tabs, up to 16 per task, in the window's existing partition. Source scope is borrowed for a request about the page the user sent the turn from, or that this tab can serve instead of opening or reusing a task page (ADR 0019, revised 2026-12-16), and can never close the user's tab. The `list_tabs` action lists, on demand and without running code or writing a receipt, the original tab, the turn's pages with address, title and role, and every other tab of the window with its id and whether it can be claimed. It reads the shell's own registry through an independent `task.browser.inventory` request, never joining the REPL queue, so a stuck source script cannot delay it. The utility waits at most 5 s for that host response and otherwise returns a tool error without falling back to the queue; `claimTab(tabId)` lends a tab the user named to the task without reloading it, leaves it where the user left it (the task drives it in the background, with background throttling off and focus emulated while it is lent), and returns its page for use with task pages in the same script; the worker resolves the claimed page by the shell's CDP target id (attachment events name each session's target and one token evaluate identifies a page's session on the wire), falling back to address matching when a page cannot be identified. A claimed tab is the task's while the claim holds: it keeps the site blocklist, takes no role, is not settled onto the original tab, and the task may close it — `page.close()` closes the tab, which the prompt allows only when the user asked for that tab to be closed, and the receipt records the closed page, while a close straight through a raw CDP session (`Page.close` / `Target.closeTarget`) closes the tab without entering the receipt — while it goes back to the user when the user navigates it or when the turn ends (ADR 0021, revised 2026-12-30); `settleToOriginal(page)` closes a task page and reloads the original tab when both are on the same address (ADR 0019). Closes the model asks for (`Page.close`, `Target.closeTarget`, `settleToOriginal`) never raise the page's beforeunload dialog — the model cannot answer one and its modal loop would stall the CDP bridge — and a page session's emulated viewport lays the page out at the requested size without resizing the native view (`task-page-cdp.ts`). Finishing/Stop drops the connection and releases tabs without closing them; scratch/result/login-handoff/user-original roles survive as display metadata.

Every `Input.*` command a page session forwards also moves the in-page agent cursor on that page (ADR 0038): `TaskBrowser` classifies it (`classifyCursorCommand`), resolves its label (`CursorLabelState`: the label the model queued with `agentLabel(text)` or a `page.mouse` `{ label }` option — the worker sends it with the corresponding input command or commands — holds through that gesture, otherwise a verb in the UI language) and hands the event to the injected `CursorInput`; the shell's `AgentCursor` serializes the events per page and runs `agent-cursor-script.js` in the page's isolated world, which draws an accent-blue pointer with a label chip above page content without taking clicks. Key and text events carry no coordinates: the overlay places them at the focused element's right end, else at the last pointer position. The cursor fades 1.6 s after the last action, and at once when the turn ends, the task finishes, a claim is returned or the borrowed original tab is released.

Every receipt carries navigation/network/page `issues`, page `outcome` and `recovery`. A caught script error does not erase runtime evidence; `ok` describes only the JavaScript return. `wait_ms` limits receipt waiting while `deadline_ms` limits execution. `queued/running` are nonterminal states and `query_receipt` waits on the original request without replaying it. Journals live in task history (a screenshot's base64 image is never written into the journal); an unfinished record after a process restart becomes `uncertain + transport_closed`, never an automatic retry. `browser-receipt` events drive panel states, warning/handoff/review outcomes and history replay independently of truncated tool output. Source runs also persist `browser-trace` task events for source open/policy/attach, adapter connect, CDP send/host/receive, script start/end and deadline; request ids link script stages, command ids link the CDP hop, and no script, protocol payload or URL is recorded. These diagnostic events produce no panel row and cannot interrupt command dispatch. Every logical Playwright connection shares the target's native Electron debugger session, so the host resets the Runtime domain once before that logical session's first `Runtime.enable`, including an OOPIF alias's native child session: Chromium then replays the existing execution contexts, including the main world, instead of reporting only worlds created after the new connection.

## Permission modes

The mobile connection is off by default (ADR 0041). When enabled, both endpoints make outbound WebSocket connections to the self-hosted encrypted relay. Confirming a short-lived QR invitation on the desktop grants Local execution and full saved history to the paired device. The mobile composer lists Local first and selects it when opening a chat. Users can switch to Chat and keep that selection for subsequent turns in the current chat. The host verifies the pairing again at admission, cancels the device's running remote Local tasks when pairing is revoked, and includes the requested mode in the deduplication check. After acceptance a phone disconnect leaves the task running in its ordinary desktop window.

Mobile Chat uses the desktop's configured model with an empty tool allowlist. Local in the same conversation uses the scoped browser tool, the platform shell and the built-in file and deliverable tools. The browser tool sees task pages and eligible retained result pages from this conversation. The desktop owns the login or verification handoff. The mobile feed carries bounded answer text, identifiers, outcomes and structured tool counts and attention states; raw tool and browser evidence stays in desktop history. Reconnect restores the selected conversation from the same task records and a live reply snapshot.

The mobile app opens in the chat workspace. Compact windows show history in a sliding left drawer up to 320 logical pixels wide, with at least 56 pixels of the chat visible. Wide windows can show a persistent history column alongside the conversation. History groups saved conversations by project and date. A separate search view matches titles and project names. Paired devices can continue saved conversations from the built-in Agent in the same session and project. External Agent transcripts and desktop history with missing session files are viewable only. Request receipts and revocation use the device that sent each turn. The host sends project labels without the directory paths and pages earlier turns by the stored sequence. Temporary conversations and turns carrying the temporary-window marker are excluded. Pairing links and encrypted request paths use the current companion protocol version. A phone that receives an incompatible protocol response stops automatic reconnect attempts.

The mobile app carries the product icon. `assets/icon.png` is the opaque full-bleed plate colour with the brand mark for iOS and pre-adaptive Android, `assets/adaptive-icon.png` and `assets/monochrome-icon.png` are the mark alone inside the adaptive icon's safe zone over the `#FAF7EF` background colour (the second one feeds Android 13 themed icons), and `assets/favicon.png` serves the Expo Web preview. `assets/splash-icon.png` is the rounded plate on transparency, used both as the native launch image (`expo-splash-screen`, 120 dp, on the app's own background colour in light and dark) and as the image the in-app loader spins. All of them are derived from `apps/desktop/build/icon.iconset/icon_512x512@2x.png`, so the phone shows the desktop's mark and colours. The native launch image stays up until the first frame, where a full-screen overlay with the spinning icon takes over and fades out once the stored pairing has been read; waiting states such as pairing show the same spinning icon instead of the platform activity indicator, and a device with reduced motion enabled sees a still icon.

| Mode | Tools | System prompt |
|---|---|---|
| `chat` | single `browser` tool (`action` enum = read-and-browse whitelist, ADR 0024) + pi's built-in `read`, enforced to the window's network and console log directories (ADR 0008) | `CHAT_PROMPT` |
| `local` (default) | `browser_js` + pi's built-in `powershell` (Windows) or `bash` (POSIX), `read` / `write` / `edit`, deliverables (`create_docx`/`create_xlsx`) and `codemode` | `LOCAL_PROMPT` |

- A profile that never saved a default mode starts in `local` (`DEFAULT_AGENT_MODE`, ADR 0034); a saved `defaultMode`, `chat` or `local`, is kept across upgrades because the file cannot tell an explicit choice from the earlier default. Main applies it to each window's agent at window creation; saving a different 默认模式 in the settings page updates `defaultMode` and re-applies it to every window's agent (so the next new conversations there run in it). The composer switch updates that window's agent only — the default for its new conversations, and the sticky mode of the conversation on screen — and is not written to `settings.json`, so the next launch starts from the saved default.
- The first prompt fixes the conversation's sticky mode; a later prompt may run in the other mode when the user switches it between tasks. The composer switch changes the default for new conversations **and** re-points the sticky mode of the conversation on screen, so the next prompt runs in the switched mode (ADR 0020 decision 2, revised 2026-12-15). Switching is refused while the conversation's task is running; queued prompts keep the mode they were sent with.
- Each conversation has its own pi session keyed by its session file; the system prompt, tool set and cwd follow the prompt's mode, and a switched conversation reloads the same session file with the other mode's session directory, cwd and tools.
- The local session's `cwd` is its selected project directory, or the deliverables directory (`~/Downloads/PI 浏览器`) when no project is associated. Project paths are canonicalized by main and fixed per session file (ADR 0016).
- Local-mode conversations with a selected project load its rule files (AGENTS.md/CLAUDE.md chain, pi's candidate and ancestor semantics) into the system prompt's `<project_context>` section at session creation or reload; chat mode and project-less conversations stay without, and pi's own context-file discovery stays off in every case (ADR 0031).
- The chat session likewise uses its selected project as read-only cwd; without one it uses the internal `agentDir/chat-cwd`.
- In local mode, `powershell` / `bash` commands run without an execution-layer gate: no command is rejected by category (ADR 0030). Login, CAPTCHA, password, payment and order submission handoff is a model contract, not a hard browser check (ADR 0018).
- Chat's tool-level blocklist is unchanged. Local browser requests are checked by main via `session.webRequest` per owned `WebContents` on each request, including HTTP redirects. The task transport cannot attach to ordinary tabs or create unrestricted contexts. Popups a task-controlled page opens are adopted into the same scope with their opener, keeping its site blocklist when the opener is the user's own page (ADR 0018 / 0021); browser-wide CDP beyond the page sessions is not supported. Page requests use the renderer, existing Service Workers are bypassed and new workers are restricted in HTTP documents. A script may pin a task page's viewport while the task runs (`page.setViewportSize`); the pin is cleared when the task releases the page, so a retained tab follows the window and the sidebar again. This is a boundary for the provided browser tool, not a sandbox for the separate local shell or a system network policy.

## Deliverables

| File kind | Tool | Written to |
|---|---|---|
| `.docx` | `create_docx` (title, headings, paragraphs, bullets, tables) | selected project directory, else deliverables directory |
| `.xlsx` | `create_xlsx` (one sheet, header row, data rows) | selected project directory, else deliverables directory |
| `.md`, `.html`, anything else | pi's built-in `write` | selected project directory, else working directory = deliverables directory |

Every produced file is reported as a `file` event and shown as a card with "在 Finder 中显示"; the shell only reveals paths inside the deliverables directory or a registered project directory.

A markdown link in an assistant reply whose target names a file on this machine (`file://` with an empty or `localhost` host, a POSIX absolute path or a Windows drive path, with an optional `:line[:column]` suffix; `..`, control characters and UNC shares are refused) renders as a file link in the panel, but only in a reply of a turn that ran in local mode. Clicking it opens `apps/desktop/src/renderer/src/LocalFilePreview.tsx`, which asks the main process for the bytes: `apps/desktop/src/main/local-file-preview.ts` resolves the path through `allowedRevealPath` against the same roots as `AGENT_REVEAL` (deliverables directory and registered project directories), reads it only when its first bytes announce an image (PNG, JPEG, GIF, WebP, BMP or SVG, at most 16 MiB) and answers with a data URL or a reason. The renderer never sees `file://`, and neither the preview nor the path enters the model context or a replay export (the export writes the link's label as text).

`LOCAL_PROMPT` limits when files are produced: answering, explaining, summarising and diagnosing happen in the reply; a file is created only when the user asks for one (a named file type or a deliverable to keep), then under one sub-folder named after the task. Notes, logs and intermediate results stay in the conversation.

## Task outcome line

Each prompt ends with one result row in the panel: `完成` (also for a turn that ended with warnings), `已暂停生成` (stopped by the user, reported as `cancelled`, not `done`) or `失败`, followed only by elapsed time (`完成 · 13s`; `<1s` under a second, `6m 05s` from a minute; PRD §10 item 49). Tool and file counts are no longer part of the row: step counts and time sit on the execution-steps pill and produced files have their own rows. A turn that ended waiting for the user (hand-off, review) gets no result row; the hand-off row and the stage state carry it. Task records, the status line and the history list still distinguish all six outcomes; history rows carry only the title and relative time, and keep the outcome, the model, the turn count and the mode trajectory of a conversation that switched modes mid-way in their accessible name; the hover tooltip shows the full title only when it is clipped (PRD §10 items 54 and 89). A failed model call (bad key, unknown model id, network) is reported as `失败` with the provider's message; the factory never substitutes another model for an unknown id.

When the turn's closing reply shows its footer, the row rides on that footer's line, after the actions and before the time (`完成 · 13s ; 今天 17:21`), and the two stay on one line. A turn without a footer (no reply text, a failed model call) keeps the row on its own.

## Goal mode (ADR 0029)

Local mode only, switched on per prompt by the composer's goal toggle. The worker activates `update_goal` for that prompt and restores the conversation's tool list when it ends. `packages/agent-core/src/goal.ts` continues at pi's `agent_before_settle` inside the same `session.prompt()`, task record, browser and REPL. Each continuation keeps the full task text, last `in_progress` update and relevant evidence references. Only the latest reminder enters the model context. If compaction drops the original goal and reminder, the context hook restores them from the active task.

`update_goal` requires a nonblank summary and current-task references for completion. The worker checks structured browser receipts, successful tool results, inlined page references and observed files in the working directory or task artifact directory. It rechecks evidence after the final reply and stores the accepted references with the outcome. Text-only self-checks have their own label in the panel. The evidence check establishes provenance and availability. The model still judges whether the evidence meets the user's requirements.

The goal also ends after three consecutive runs reporting the same obstacle, two consecutive runs with no new progress and no pending browser receipt, eight runs (`DEFAULT_MAX_TURNS`), or a handoff (`AUTHENTICATION_REQUIRED` / `SITE_ACCESS_BLOCKED`). A run can make multiple provider requests. Pending and uncertain results are carried through by request ID. The worker emits a `goal` event at start, on continuation and on settlement, then attaches the outcome to `done`. The shell gives `needs-handoff` and `needs-review` priority over `done-warnings`. The panel shows the specific ending and displays `目标未完成` for the warning result.

## Discovered extensions and skills (ADR 0032)

Local-mode sessions discover pi extensions and skills: pi's user-scope locations (the app agentDir's `extensions/` / `skills/` and the agentskills standard `~/.agents/skills`) plus the shared pi CLI agent dir (`getAgentDir()`, usually `~/.pi/agent`, honouring `PI_CODING_AGENT_DIR`). Local mode passes no static `tools` allowlist, so tools registered by discovered extensions are enabled like the built-ins; goal mode's on/off toggling reads the baseline back from the session and never drops them. Chat mode discovers nothing (`noExtensions` + `noSkills`) and keeps its explicit read-only allowlist, so nothing outside the app can widen the read-only contract. In local mode the selected project is trusted (ADR 0032, revised 2026-12-18), so pi also loads the project's own `.pi/extensions` and `.pi/skills` and the `.agents/skills` directories from `cwd` up to the git root (or the filesystem root without git), merged with the user-level sources (a local conversation without a selected project keeps its `cwd` — the shared deliverables directory — untrusted, so no project-level `.pi/` or `.agents/skills` loads there) (first registration wins on a tool-name collision, so a project extension can shadow a user-level or inline tool). The system prompt stays product-owned: `appendSystemPrompt: []` keeps a project's `.pi/APPEND_SYSTEM.md` out of it (repo instructions enter through AGENTS.md, ADR 0031), an explicit system prompt makes `.pi/SYSTEM.md` irrelevant, and prompt templates and themes stay off. Chat mode keeps the project untrusted along with discovery. Skill bodies never enter the prompt: the system prompt lists name/description/location and the model reads SKILL.md on demand. Discovery runs at session (re)creation only.

`LOCAL_PROMPT` defaults to the app's `skills/<name>/SKILL.md` and `extensions/<name>/index.ts` destinations under the agent directory. `withAgentDir` fills both paths per conversation. Project-specific capabilities can use project discovery paths. When the user explicitly asks to save globally, the agent uses the requested destination, with `~/.agents/skills/` for shared skills and the shared pi CLI agent directory for pi skills and extensions as fallbacks. The agent shows the complete draft and destination, then uses pi's `write` tool after the user agrees (ADR 0033). A new desktop local conversation discovers saved files in the supported locations. The authoring guides live in two bundled skills loaded on demand. The `skill-creator` guide is adapted from Anthropic's Apache-2.0 version, with source and modifications marked in its header. The `extension-creator` guide includes a minimal pi extension. Both ship in `packages/agent-core/skills/`. On boot, `installBundledSkills` installs missing guides into `<agentDir>/skills/` and preserves installed copies.

## External Agent backends (ADR 0040)

A panel conversation can be answered by a local Agent CLI the user connected instead of the built-in pi session: the CLI is the whole brain (its own models, tools and account), while PI 浏览器 provides browser context, the browser execution surface and the behaviour contract. The settings page picks the backend of the next message — the panel's composer carries no Agent control — and the built-in agent stays the default.

- Contract: `packages/external-agent/src/contract.ts` (`ProviderAdapter` / `BackendSession` / `BackendHost` plus a narrow event vocabulary). `packages/agent-core/src/external-backend.ts` is the only file that maps that vocabulary onto the panel's `AgentEvent`; `packages/agent-core/src/external-session.ts` owns one backend session per conversation plus the pi session file that keeps the transcript, fork anchors and the backend's resume cursor.
- Providers: Codex (`codex app-server`; tools declared in process through `thread/start.dynamicTools`), Claude Code (the user's own `claude` CLI over stream-json; tools through the loopback MCP gateway), and a generic ACP adapter (DeepSeek Harness registered; session config options and `session/resume`). `registerDefaultProviders()` is the only place a new provider is added, and `tools/external-agent-conformance.test.mjs` runs the same start → prompt → tool call → permission → interrupt → resume cases against every adapter.
- Tools: `browser_tabs`, `browser_read_page`, `browser_run`, `browser_claim`, `browser_receipt`, `browser_finish`; chat mode gets the read-only pair, local mode the full set. The host executes every call, so the panel's tool rows, receipts, claim pool and task groups stay visible.
- Permissions: the mode policy answers each provider's approval requests (Codex `item/*/requestApproval`, Claude `can_use_tool`, ACP `session/request_permission`); terminal actions, the site list and page claims stay with PI 浏览器. Read-only chat refuses every request and `user-input` is refused in both modes (the host cannot answer an interactive prompt); local mode allows the rest, so execution limits there come from the backend's own sandbox, matching bash having no execution-layer gate.
- Chat mode is read-only by protocol on every channel the host controls: Codex `isolatedDynamicTools` plus an app server started with `--disable hooks`, proved for the started thread with `hooks/list` (a thread whose list cannot be read, whose entries are not in the shape this adapter reads, that reports an error, or that reports any hook that is not explicitly off, is refused; a warning is reported, not refused), Claude `--tools ""` + `--strict-mcp-config` + `--setting-sources ""` + `--permission-prompts none` with this host's tools pre-approved plus `--settings {"disableAllHooks":true}` (an installed plugin's hooks are not a settings source and would otherwise run a command) and `--restricted` when the installed CLI has it, and an ACP agent pinned to its own read-only mode — the pin needs the agent's own `current_mode_update` to confirm it, a session without a confirmable read-only mode is refused, and any later departure from that mode ends the session. The limits ADR 0040 records stay: the user's own managed/policy settings and any channel outside these protocols are not covered, and an ACP agent's own built-in tools are only as read-only as the mode it confirmed. A backend's own diagnostics reach the panel as `notice` rows.
- Tool proof and continuation: Claude's own `system init` frame must show this host's server connected; a status that can only mean a failure refuses the session, any other is checked against the CLI's live `mcp_status`, and a session whose tools cannot be proven fails that turn and every later one until a prompt's re-check proves them. A conversation an external backend answered is never continued by the built-in agent — the host refuses a prompt that does not name that backend — and chat mode refuses attachments an external backend cannot receive.
- Resuming a conversation keeps its backend session only where the protocol allows it: `thread/resume` cannot redeclare tools or isolation, so a Codex chat session starts a fresh isolated thread (every turn still states its `approvalPolicy` / `sandboxPolicy`); an ACP session is resumed with this host's gateway in `mcpServers`; a forked conversation always starts a new backend session.
- Shell wiring: `apps/desktop/src/main/agent.ts` carries `backend` on a prompt (queued follow-ups keep it) and records the backend's identity on the task. The choice itself is a setting (`agentBackend` / `agentBackendModel`, narrowed at the disk boundary like every other one), and `apps/desktop/src/renderer/src/BackendSettings.tsx` is the only place that picks it: a radio row per agent (the built-in one plus each probed CLI with its state, command and hint), the chosen CLI's own model beside it, a re-check, and a stored backend that is no longer usable falls back to the built-in agent with a notice. That fallback is the one automatic write, so it is guarded twice: it acts only on a list probed for the choice as it stood when the probe was issued (a list older than another window's pick re-probes instead), and `settings.save` takes an expectation (`SettingsExpectation`) that main compares with the stored value inside the serialized save, so a decision another window made in the meantime is never overwritten. The row probes the installed CLIs when the settings tab shows it, so nothing is probed just because a window opened. The panel reads the stored choice and sends it with the next prompt; it shows no Agent control of its own, and while an external agent answers it shows no built-in model switcher either. `packages/agent-core/src/external-session.ts` says what the panel cannot: a turn on a session file that holds no resume cursor for this backend (another agent answered it, or it is a fork) starts without that context and emits a `notice` row once for that session; a failure of the backend itself — its session will not start, or its turn fails — carries the settings row's path in the message.

## Shell <-> agent protocol

`packages/agent-core/src/protocol.ts`. The main process forks `@pibrowser/agent-core/worker` (resolved by path, never imported), hands it a `MessagePort`, and then:

- shell -> agent: `init` (debugging port, agent settings — selected provider/model/key, `workspaceDir`, `blockedSites` —, agent directory, the window's network log directory and console log directory, plus the receipt directories of orphaned REPL journals to settle at boot), `settings` (on every change; releases idle conversations and retires stale running ones after completion), `tabs`, `prompt` (mode, optional conversation file, main-validated `projectPath`, optional `taskDir` and `sourcePage` for local runs, `images` as base64 of the pasted originals, page `references` and structured `htmlContent`, optional `matchReferenceUrls` (a replayed saved prompt resolves each reference only against its recorded address), optional `continued` marker for history continuations, optional `provider`/`apiKey` override for regenerate-with-another-model, optional `backend` naming an external Agent backend for this prompt (ADR 0040; queued follow-ups keep it), optional `textOnly`/`companionLocal` flags scoping a companion prompt to plain text or a local-mode run), `reset`, `release` (dispose one idle conversation before the shell deletes its session file), `cancel`, `fork` (copy a saved session file whole or through a recorded pi entry, request-ID based), `steer` (adds a queued follow-up to the running prompt, 立即追问; answered by `steer.result` with `ok: false` when the prompt ended or pi refused, carrying the same `matchReferenceUrls` rule), request-ID-based `modelCatalog.list` / `modelCatalog.discover` / `backend.list` / `backend.models` (probe the installed external CLIs and one backend's model list, ADR 0040), string-request-ID `translate.batch` / `translate.cancel` (stateless page-translation completions answered as `translate.batch.result`), the external-CLI task frames `cli.task` (open, with the host-owned task directory) / `cli.task.run` / `cli.task.query` / `cli.task.inventory` / `cli.task.finish` (ADR 0028), and `task.browser.response` / `task.browser.targets` / `task.browser.sourceResult` / `task.browser.inventoryResult` answering the transport requests below
- agent -> shell: `ready`, `tabs.request`, `task.browser.command` / `task.browser.readSource` / `task.browser.inventory` / `task.browser.close` / `task.browser.finish` (the local-mode transport the REPL thread drives through the shell's `TaskBrowser`; inventory is the independent host-registry path), `cli.task.result` (a CLI frame's receipt, correlated by the host-assigned call id so concurrent frames on one task never cross), `conversations.released` (session files whose one-window claim the worker dropped, so the shell can refresh its conversation state), `fork.result` (the new session path) / `fork.failure`, `modelCatalog.result` / `modelCatalog.failure` / `modelCatalog.discoverResult`, `backend.list.result` / `backend.list.failure` / `backend.models.result` / `backend.models.failure` (ADR 0040), `steer.result`, `translate.batch.result` / `translate.batch.progress` (streamed quick-translation progress), and `event` carrying one `AgentEvent` tagged with the owning prompt id (`null` only outside any prompt): `model` (the prompt's provider/model snapshot), `tool` (raw name, arguments and a scrubbed result summary), assistant `message`, transient `text_delta` streaming, transient `thinking_delta` and `thinking_end` (the node stops streaming when pi closes a reasoning block), and final `thinking` (authoritative text before `message`, persisted only when it has visible content), `usage` (per-reply token counts), `context-usage` (pi’s context estimate and the effective model window, persisted for the composer meter), `blocked`, `file`, `sources` (the prompt's explicitly referenced pages, resolved before the prompt ran; the reply renders them as its citation row), `goal` (goal-mode progress, ADR 0029), `steered` (a follow-up joined the running turn; logged so the mid-turn user row replays), `notice` (an external backend's own diagnostics, ADR 0040), `session`, `done` (with the goal's ending outcome when the prompt ran a goal), `cancelled`, `error`, plus shell-synthetic `queued` / `queued-dropped` / `queued-element-stale` (never sent by the worker). The model event is task metadata, not a chat message; `browser-receipt` events carry the receipt snapshots described under Browser tools, while `browser-trace` carries only the source-run timing metadata described there and renders no row.

Stop is two-step: `cancel` asks the session to abort; if it has not finished within 2 s the shell kills the process — a last resort for a stuck worker that also ends every other conversation running in it (ADR 0020's parallel sessions die with it, each recorded as failed). A prompt an external Agent backend answers gets 12 s instead: the backend's adapter asks the CLI to interrupt and only settles the turn itself after its own 10 s grace, and the kill must not beat that path (ADR 0040). The next prompt starts a fresh one. Verified manually with the process frozen (not script-checked): the panel reports `失败 · agent process stopped` about 4 s after Stop and the next prompt works.

pi drops a stopped (aborted) assistant turn from the next request's context by design, so the model cannot see what it already wrote. Before each prompt the worker re-injects the interrupted draft as a custom, UI-hidden message (`salvageInterruptedReply`), so "继续" resumes the partial text; the check is idempotent and also runs on a session reloaded from disk after a kill.

### Pasted images

The composer (`Composer.tsx`, a Lexical plain-text editor; ADR 0020; inline-chip form per B-003, reversing the earlier card decision) accepts clipboard bitmaps (⌘V of a screenshot or a copied web image): each one becomes an inline atomic chip in the text flow at the caret — thumbnail + file name, `@image.png` as its accessible name — in paste order. A chip is a Lexical `ImageChipNode` (`composer-image-chip`): the caret steps over it whole, Backspace deletes it whole, and hover shows a preview; it is removed through its own hover-gated control. Its text form is `@name`, so the draft's `markup` and the task record read the same before and after the form change. Send works with images alone, and the bytes travel as base64 `PromptImage`s — renderer → `agent.prompt` → `AgentPrompt.images` → `session.prompt(text, { images })`. The composer reports the draft (typed text plus the chip positions) through `onChange`; the panel mirrors it and never keeps a second copy. When the prompt is sent the draft's text form (`markup`, each image as `@name` at its pasted position) is kept with the task, and a sent message echoes its images the way Tabbit does: small inline chips (thumbnail + file name) among the words inside the user bubble, each showing the picture at its own size on hover, not a large preview. The rule is by clipboard item, not by origin: anything the clipboard offers as a file with an `image/*` type becomes a chip — a screenshot or copied web image, and equally an image file copied in Finder (named after the file). Non-image files and drag-drop are not accepted (Tabbit 1.23.15, by contrast, ignores a Finder file paste). The split of work matches Tabbit's measured behaviour (keep the original at paste time, scale only when sending):

- `main/prompt-images.ts` validates the IPC payload at the trust boundary: at most 9 images, one of the four types pi resizes for the model (png, jpeg, gif, webp), well-formed base64, at most 20 MB decoded each and 50 MB per prompt.
- `TaskStore.begin` writes `attachment-<n>.<ext>` beside `task.json` and records `{ file, name, mimeType }` in `TaskMeta.attachments`; the bytes never enter `task.json`, which every history listing parses. `readConversation` returns them as `TaskDetail.images` data URLs for the replay, `forkCopy` copies the files, and deleting or pruning a task removes them. Both only follow entries whose `file` matches `attachment-<n>.<ext>`, since `task.json` is data read back from disk.
- pi normalises each image when the prompt is sent (PNG/JPEG/GIF/WebP pass through, other formats become PNG; auto-resize to a 2000px long edge and 4.5 MB, with a size note appended to the text). The conversation file keeps the image, so later turns and a resumed session still see it.
- A model without `image` input gets a placeholder instead of the picture (pi-ai does this silently), so the composer refuses the send with an error when `modelAcceptsImages` is false and keeps the draft; an unknown selection is not blocked.
- A prompt with images and no typed text is sent with its chips serialized as `@name` each (`imageOnlyText`, Tabbit parity — the same text becomes the task record's and the history list's title, and the hosted tab's title). Regenerating such a turn passes its stored `markup` through, so the replay keeps rendering the chips where the user pasted them. Queued image-only follow-ups and copied user messages show the `@name` text too.
- The history list itself shows titles only (Tabbit does too); the chips appear in the replayed conversation, read back from the task directory with their names (`attachments[].name`) and layout (`markup`).

### References

A prompt can reference pages the way Tabbit's composer does: `@` opens a picker of the open tabs (all of them, or one), and the page's current selection is quoted as a chip (F1). A chip is sent as a `PromptReference` (`webpage` names a tab, `selection` adds the selected text); the agent reads each referenced tab once through the browser adapter before the prompt runs (`packages/agent-core/src/references.ts`) and appends the content to the user's message as a numbered block that marks it as page content, not instructions. Nothing is fetched outside the browser, so a page is read with the user's own login state, and the conversation file keeps the inlined text (model-visible ⟺ logged). A closed tab, a blocklisted site, a failed read or an extension page resolves to an `unavailable` note instead of failing the prompt. The current page URL is checked again after reading because the tab may have navigated since the chip was created. Each page read has a 15-second ceiling, and cancelling during reference resolution skips the model call.

Local-mode prompts also accept `file` and `folder` references. The desktop shell owns the native chooser, and the renderer stores only the chosen paths on reference chips. The worker appends their type and absolute path as JSON data to the prompt, including steered follow-ups. The Agent uses its existing local tools to read referenced content on demand. A folder reference is scoped to the message and does not change the project or working directory.

The trusted `PageElementAction` contribution mounts in the sidebar's current-page row for attached loopback HTTP(S) pages in Local mode. `PageElementPicker` owns the selection lifecycle and input interception, while `page-element-script.js` draws the hover outline and collects bounded element evidence in an isolated world. One reference records the original tab instance and address and a selector with the element's role, name and section label. The shell verifies the reference again before a prompt or queued follow-up reaches the worker. A positional path is only refreshed while its original DOM node remains identifiable. The worker formats the selected element as structured page context. The reference rides the existing draft, task and replay formats.

Page content is two layers (`packages/browser-adapter/src/page-context.ts`): a generic DOM → markdown pass (root `article` → `main` → `body`; headings, paragraphs, lists, links, code blocks, tables, quotes; `nav`/`aside`/`footer`/forms skipped; `DEFAULT_MAX_CHARS` 20 000 with a truncation marker) preceded, on sites with a registered recipe, by that recipe's section. A `SiteRecipe` matches by URL and runs in the page through Playwright; the first built-in one is `bilibili` for `/video/` pages: it reads the state the player already loaded (`window.__INITIAL_STATE__.videoData`, `window.__playinfo__.data.subtitle.subtitles`), asks the site's own player API only when that state carries no subtitle URLs, fetches each subtitle document inside the page and renders `# 📹 视频字幕` with the title, uploader, video id and one timestamped block per language (`RECIPE_MAX_LINES` 2 000). Add a recipe by appending to `SITE_RECIPES`.

The draft is also sent in its structured form (`htmlContent`, `segmentsHtml` in `Composer.tsx`) whenever it carries any chip: text and line breaks as they stand, each reference chip as an `<pibrowser-reference data-type data-tab-id data-url data-title>` element. `TaskStore.begin` keeps it on `TaskMeta.htmlContent`; the replay uses it (a capsule element marks a capsule turn) to restore the user row's chips, and quote-only turns keep plain text.

## User data and settings

Everything lives under Electron's `userData` (`~/Library/Application Support/PI 浏览器` on macOS, derived from `app.setName("PI 浏览器")` in `src/main/index.ts`):

`settings.json` stores translation preferences, including the language pair last selected in Quick Translate. Quick translation drafts, paragraph translations and the request state stay in memory, scoped to their tab. Translation uses the configured default provider. Quick translation sends only the text and languages, while webpage requests include the source page's title and URL.

| Path | What | Cleared by |
|---|---|---|
| `settings.json` | selected provider/model, model memory per provider, custom providers, default mode, workspace dir (deliverables fallback), blocked sites, history drawer width (`historyColumnWidth`), the external Agent CLI switch (`externalAgentCli`), the Agent that answers the panel's next message and the model that CLI runs (`agentBackend` / `agentBackendModel`), quit warning, search engine, full-URL display, bookmarks bar, tab layout, theme, panel width, whether the first-launch Chrome import offer was answered, the last Chrome import | — |
| `projects.json` | stable project ids, canonical paths, names, recent order, `addedAt`, `pinned`, `removed` and the default for new conversations (24 visible entries; up to 24 removed records stay parked in the file so re-picking the same folder revives its id, pin and local task count; retained task history re-registers a project evicted by the 24-entry cap on resume, while a removed project stays hidden when its history is continued and only re-picking its folder revives it) | 项目 chip 的 × 只清默认选中、不删除最近记录（侧栏独立的项目列表与「不关联项目」按钮已按 PRD §10 第 94 项移除）；「移除项目」在确认后隐藏记录，保留电脑上的文件与会话 |
| `secrets.json` | API keys by provider id, encrypted with Electron `safeStorage` (OS keychain); saved keys never return to the renderer | 保存新 Key / 清除 Key / 删除自定义供应商 |
| `Partitions/pibrowser-main` | the persistent browser profile (logins, storage, cache); temporary windows use in-memory `pibrowser-temp-*` partitions | 设置 → 清除浏览数据 |
| `conversations/<id>.json` | stable conversation identifier, title, pin, project, mode and session file. This metadata stays available to open sessions when task turns are pruned. | Delete conversation |
| `tasks/<id>/task.json` + `task.jsonl` | task records and validated events, including prompt context, model/mode, numeric sequence, and pi entry IDs at the start and end of the task. Retention targets 500 records and protects active tasks and newly copied turns. Images live beside the log. | Delete conversation or retention |
| `scheduled-tasks.json` | schedules, their last admitted occurrences and recent run outcomes; the main process uses Croner as in [pi-schedule-prompt](https://github.com/tintinweb/pi-schedule-prompt) and sends each run through the normal local agent path | Scheduled tasks → Delete (individual run conversations remain in history) |
| `agent/sessions/<mode>/*.jsonl` | pi conversation files, one per conversation | 「新对话」 switches to an empty conversation; files stay |
| `agent/skills/` + `agent/extensions/` + `agent/chat-cwd` | discovered agent skills and extensions (the bundled skill-creator / extension-creator install here; an installed copy is never overwritten) and chat mode's project-less working directory | — |
| `history.json` | browser history (title, URL, visited time; newest 500, 30 s de-duplication) | 历史页「清空」 |
| `bookmarks.json` | pages and folders; a `parentId` of null is the bookmarks bar. An entry without the current `kind` field is dropped (ADR 0037) | 取消收藏；书签栏右键菜单删除 |
| `Extensions/` + `chrome-extensions.json` | Chrome extension bundles and enabled/source registry | Chrome 扩展 tab → 移除 (browser menu → 扩展 → 管理 Chrome 扩展) |
| `zoom.json` | per-site zoom levels | 重置缩放 |
| `network/<window>/<tabId>/` | per-tab network log (below) | tab close; wiped on every launch |
| `console/<window>/<tabId>/` | per-tab console log (ADR 0025) | tab close; wiped on every launch |
| `debug-port` | the CDP debugging port of the current launch as JSON `{port, pid}` (the pid lets readers tell a stale file from a live launch), rewritten on startup for harnesses and verify scripts | regenerated on every launch |
| `LocalAgent/endpoint.json` | the external Agent CLI endpoint contract (ADR 0028): userData location, socket/pipe address, generation and token; written each time the control plane starts while the switch is on | 设置中关闭外部 Agent CLI 或应用退出时删除；token 在启用时每次启动重写 |
| `LocalAgent/control-plane.json` | the external Agent CLI control-plane switch: `{ enabled, browserPid }`, written on every reconcile so the CLI can tell a switched-off browser from one that is not running | 关闭外部 Agent CLI 时保留并写入 `enabled: false`；应用退出时删除 |
| `cli-tasks/<name>/browser-receipts.jsonl` | external CLI task receipt journals, keyed by task name (sanitised names gain a digest of the original; case-bearing names do too on Windows and macOS, so distinct names never share a directory; no task record exists; journals persist across `finish` and a same-name rebuild, and compact to the newest 500 entries on open) | —（`finish` 保留回执） |
| `companion.json` | mobile connection (ADR 0041): the switch, the relay address, the paired devices (at most 10), the relay desktop identity with its access key encrypted through `safeStorage`, and the local-admission records | 设置 → 手机连接：关闭连接只把开关写回 `false`，移除设备删除该设备记录 |
| `plugins-v1.json` | installed third-party plugin catalog: current manifests, package sources and enabled state | 设置 → 插件 → 移除 |
| `tasks/<id>/browser-receipts.jsonl` + `browser-artifacts/` + `browser-helpers/` | the task's browser journal (each record has a phase; an unfinished current record settles as `uncertain + transport_closed` after a process restart, and the journal compacts to the newest 500 entries on open), REPL artifacts and helper modules (`writeHelper`, keyed on mtime and size so a rewrite is always the version loaded) | with the task record, newest 500 |

- Settings opens as an ordinary tab at `pibrowser://settings`; opening it again activates that tab instead of creating a duplicate. Its native view loads only a CSP-locked, script-free stub so Chromium has a history entry, while the renderer draws `SettingsPage` (left section nav) over the hidden native views. Page-initiated navigation, redirects and `window.open` to this URL are intercepted, and the agent-facing tab list excludes it. A second internal page, `pibrowser://projects` (我的项目, DESIGN §7.10), opens from the project dialog's 管理项目 or the sidebar's 项目 view and renders `ProjectManagerPage` over the hidden native views the same way. `ModelSettings` searches pi's offline single-key provider/catalog DTO and manages a separate key per provider; `CustomProviderDialog` manages multiple OpenAI Completions / Anthropic Messages endpoints and manual or discovered model lists. The composer's `ModelSwitcher` lists only configured models and changes the default for later prompts, never a running prompt.
- Custom models default to text and image input and a 600,000-token context window. Saved model values take precedence.
- Selecting a row in the history drawer opens the conversation and restores the stored mode and project. The next prompt resumes that session file. Task turns and individual answers retain their actual provider/model metadata. Drawer rows carry per-conversation actions — pin (persisted with the conversation metadata), rename (the 重命名会话 dialog, PRD §10 item 66; a real rename moves the row to the top of its group and the stored name is capped at 500 characters), fork into a new conversation, and delete — and the drawer's title search covers persisted conversations by title substring.
- Settings reads and saves use the current fields and shared provider validation. The shell prepares a changed workspace directory before committing settings. Canceling the implicit source reference omits the original page from the task browser, model prompt and history.
- A task's opening and terminal events record the pi entry IDs for its preceding context and settlement. Reply forks keep the whole selected task, including any immediate follow-ups. Regeneration uses that task's original mode and prompt, with the preceding pi context when present.
- If `safeStorage` is unavailable the key is not stored and the page says so; `DEEPSEEK_API_KEY` from the environment (or the repo's `.env` in development) is the DeepSeek-only fallback. Custom keyless local endpoints use pi's placeholder-credential convention; built-in providers still require their key.
- The app takes Electron's single-instance lock: a second launch on the same profile quits immediately (two instances would fight over the profile's databases).
- The persistent partition is named after the product identifier (ADR 0023). No code migrates pre-rename profiles: a pre-rename development profile is simply not picked up (ADR 0037). Releases shipped from v0.1.0 (2026-12-17), so a persisted-format change from now on must carry a migration (ADR 0037 decision 4).
- **Import from Chrome (ADR 0026)**: 设置 → 从 Chrome 导入 reads one Chrome profile and brings over bookmarks (the Chrome bookmarks bar becomes the bar; 其他书签 and 移动设备书签 become folders), the newest 500 history visits, cookies (logins) and enabled extensions. Cookies are decrypted in the main process with the key from the system keychain, which macOS asks the user to unlock once during the import (the request appears under the name of the `security` command); they are written through `session.cookies.set`, so the browser stores them under its own key and host-only cookies stay host-only. The key and the values are never logged or sent to the renderer. Importing the same cookies again overwrites them. Store extensions are downloaded again by id and local ones are copied, each behind the same permission confirmation as a manual install; built-in, policy-managed, disabled and Manifest V2 extensions are listed with the reason they were left out. Chrome's files are only read. Passwords are not imported. While Chrome is installed and the first-launch offer has not been answered, the new-tab surface shows it once over the session page; 暂不 or the first import ends it. Only Google Chrome at its default user data location is recognised, on any platform; the macOS paths are verified on a real machine, the Windows paths (`%LOCALAPPDATA%`, including a redirected LOCALAPPDATA) are covered by directory-scanning tests (ADR 0026), cookie import (DPAPI `v10`; `v20` App-Bound cookies are counted and reported, not decrypted) is implemented but has not run on a Windows machine, and the Linux paths are implemented but untested.
- New tabs open the in-shell Agent surface (`about:blank`, page view hidden): an empty conversation
  uses one centered full-page composer, and submitting turns the same surface into a full-page
  conversation with the composer at the bottom. The ordinary sidebar and its second composer are
  not shown alongside it; creating another blank tab starts a fresh conversation, and switching
  tabs switches the panel to each tab's own conversation (ADR 0020). The address bar
  resolves input through `address.ts` — explicit schemes and host-like input navigate, everything
  else searches the configured engine (Google by default, DuckDuckGo or Bing selectable). In the
  new-tab composer a URL-like draft (same shared resolver, no attachments) navigates this tab in
  place instead of becoming a task (Tabbit's NTP is an address bar for URLs): Enter opens it, the
  action menu lists 打开网址 above a still-available 发送对话, and ⌘↵ keeps forcing the Bing
  search (the new-tab search is always Bing, independent of the address-bar engine).
  The action menu under the composer belongs to the blank new tab (2026-12-28): once a
  conversation is on screen, the next draft opens no menu and no Bing suggestions; ⌘↵ still
  forces the Bing search.
  A session is a tab (Tabbit): while the tab is the new-tab page its title shows the hosted
  conversation's title (the first prompt, capped at 80 code points without an ellipsis) through
  `shell.setTabTitle`, and any
  main-frame navigation clears it back to the page's own title. Clicking a history conversation
  loads it into the current tab in place.
  The tab icon follows the same rule: while the tab is the new-tab page its summary carries the
  brand symbol (`product-logo.png`, cropped to the mark so it fills the 16px favicon slot) instead
  of a page favicon, and any main-frame navigation drops it back to the page's own icon.
- Deliverables go to the conversation's project directory when one is selected; otherwise they use the configured directory (default `~/Downloads/PI 浏览器/`), which remains the no-project local-mode working directory.

## Network log (ADR 0008)

Every page view gets a CDP `Network` session through `webContents.debugger` (`network-log.ts`), attached before its first load. Only API traffic is recorded (`XHR`, `Fetch`, `EventSource`, `WebSocket`); headers are never written and values of secret-looking keys (`password`, `token`, `secret`, `apikey`, `authorization`, suffix match) are `***` in urls and bodies, and URL authority userinfo (`user:pass@host`) is stripped (`redact.ts`). Per tab, under `network/<window>/<tabId>/`:

| File | Content |
|---|---|
| `index.jsonl` | one line per request in `seq` (start) order, written when the request completes: `t`, `type`, `method`, `url`, `status`, `mime`, `ms`, `reqBytes`, `resBytes`, `redirectedFrom`, `error`, and `detail` pointing at the body file; `ws-close` / `eventsource-close` lines reuse the connection's seq |
| `<seq>.json` | the request and response bodies of request `seq`: JSON / form bodies as `body` objects, other text as `lines` arrays (every line stays under pi `read`'s 50 KB per-line limit); `truncated` past 64 KB; binary bodies are only sized |
| `<seq>.jsonl` | WebSocket frames (`dir: sent/recv`) or EventSource messages (`event`) |

- Writes go through one async queue per tab; a finished line waits up to 2 s for earlier requests still in flight, so the index stays in seq order.
- Caps: the index is cut to the newest 1500 requests at 2000 lines (their detail files go too); frame files stop at 20 MB.
- The agent reads the log with pi's `read` (both modes) or the platform shell (local mode); the directory is passed in `init.networkDir` and spelled out in the system prompt (`networkLogSection`). There is no dedicated tool.
- Verified by `node packages/agent-core/verify/network-log-session.mjs` (chat session exposes `read`, prompts carry the directory). The original standalone Electron check (masking, truncation, binary, redirect, WS/SSE, ordering, compaction, close cleanup) is not checked in, so those behaviours have no automated regression; a real-model run of a diagnosis prompt is still open.

## Console log (ADR 0025)

Every tab records its console messages (`debug`, `info`, `warning`, `error`) through `webContents.on("console-message")` (`console-log.ts`) — never a second CDP debugger, which would collide with the network log's. Per tab, under `console/<window>/<tabId>/`:

| File | Content |
|---|---|
| `index.jsonl` | one line per message in `seq` order: `t`, `level`, `preview` (the message's first line, cut at 240 chars), `sourceId`, `lineNumber`, `frameUrl`, `messageBytes`, and `detail` when the full text has a file; a `kind: "dropped"` line counts messages a flooding page lost |
| `<seq>.json` | the full text of a long or multiline message: `level`, `size`, `truncated` (64 KB cap), `lines` (physical lines under 4 KB each) |

- Same lifecycle and caps as the network log: navigation keeps the log, closing the tab deletes the directory, startup purges the previous run, the index compacts at 2000 lines to the newest 1500 (detail files of the dropped seqs go too); one async write queue per tab with a 1000-entry bound past which messages are dropped and counted.
- Secret-looking key values are masked and URL query parameters redacted (`redact.ts`); console text may still carry raw secrets, so the log stays local and the model reads it on demand.
- The agent reads it exactly like the network log (`read` in both modes, the platform shell in local); `init.consoleDir` and the system prompt's `consoleLogSection` spell out the location. `LOCAL_PROMPT` gained the shared `__NETWORK_LOG__` placeholder with this change.
- Verified by `tools/console-log.test.mjs` (index/detail files, redaction, dropped markers, close cleanup) and `node packages/agent-core/verify/network-log-session.mjs` (prompts carry the console directory). Index compaction and the full `webContents` wiring have no standalone check; `verify:task-browser` and `verify:ui` exercise tabs with the recorder attached.

## Build outputs and resolution

- Packages compile with `tsc -b` (project references) to `dist/`; `@pibrowser/*` packages resolve to each other's `dist` through workspace links.
- The shell is bundled by electron-vite into `apps/desktop/out/` (`main` is ESM, `preload` is CJS because it runs sandboxed).
- The agent worker is forked by the main process by file path, not imported, so the shell never pulls agent code into its own bundle.
- pnpm 12 blocks dependency build scripts by default; the only reviewed decision so far is in `pnpm-workspace.yaml` (`allowBuilds`).

## Packaging

`apps/desktop/electron-builder.yml` owns the desktop packaging: `appId` `com.pibrowser.desktop`, `productName` PI 浏览器, `files` limited to `out/**` plus production dependencies (the CLI and skill bundles under `out/cli` and `out/skill` ship as `extraResources` at `cli/` and `skill/`), `asarUnpack` for `**/*.wasm` (quickjs-wasi reads its `.wasm` from disk) and `node_modules/@pibrowser/agent-core/skills/**` (bundled skills the worker installs), and `build/icon.icns` / `build/icon.ico` as the platform icons. `dist` (that is, `apps/desktop/dist/`) is the output directory, so packaged artifacts never mix with `out/`. `artifactName` is fixed to `PI-Browser-${os}-${arch}.${ext}` without the version, so `releases/latest/download/...` links in the README stay stable across releases. Once the dmg and zip exist, `scripts/after-all-artifacts.mjs` removes the intermediate `dist/mac-arm64/` app bundle: Spotlight would otherwise index that copy into Launchpad next to the installed app of the same name.

`mac.protocols` declares `http` and `https` so Launch Services lists the app as a default browser candidate and delivers URLs from other applications (an IM client, "open with") to `open-url`; the declaration is macOS-only because on Windows it would register the scheme in the registry. The main process registers its `open-url` and `second-instance` listeners before the first `await` in `main()` (a cold launch delivers the URL before `ready`), queues URLs until `ShellApp` has started, and `ShellApp.openExternalUrl` opens each as the active tab of the focused main window, or in a new main window when none exists. Only `http:`/`https:` URLs are accepted.

There is no Apple Developer certificate on this project, so `mac.identity` is `null` and `scripts/after-pack.mjs` ad-hoc signs the bundle before the DMG is built. Ad-hoc signing lets the app launch on Apple Silicon but does not satisfy Gatekeeper: a copy downloaded from the internet is quarantined, and the recipient must right-click → Open once, or run `xattr -dr com.apple.quarantine "/Applications/PI 浏览器.app"`. Removing that step needs a Developer ID certificate plus notarization.

The build downloads the Electron distribution from GitHub, so a machine without direct access needs `HTTPS_PROXY`/`http_proxy` set; no binary mirror is configured on purpose.

The Windows target is `nsis` plus `zip` for x64 and is built on Windows only; cross-building it from macOS needs wine and is not supported. Without a code-signing certificate the installer is unsigned, so SmartScreen shows "Windows protected your PC" and the recipient clicks More info → Run anyway. The shell also branches on `process.platform` where the platforms differ: macOS keeps `hiddenInset` plus vibrancy; Windows hides the native frame with `titleBarStyle: "hidden"` and keeps the system caption buttons as a Window Controls Overlay inside the tab strip (`titleBarOverlay`, colours synced to the strip on theme changes), so the top row carries the tabs and window controls once; Linux keeps its native frame with `autoHideMenuBar`; the app-name menu with its services/hide roles is macOS-only, visible shortcut labels and the primary shortcut modifier follow the platform (`⌘`/Command on macOS, `Ctrl` elsewhere, with the Settings accelerator also registered in the File menu on Windows/Linux). History/downloads are ⌘Y / ⇧⌘J on macOS and Ctrl+H / Ctrl+J on Windows/Linux; navigation and screenshot keys likewise avoid Windows' text-editing and AltGr conflicts. Windows sets the installer's AppUserModelID for taskbar grouping and notifications, and downloads use `app.getPath("downloads")` so redirected or localised Downloads folders resolve correctly.

GitHub Actions runs the same commands on GitHub-hosted runners (free for this public repository; see `.github/workflows/`). `CI` runs `pnpm typecheck`, `pnpm --filter @pibrowser/mobile typecheck`, `lint` and `test` on Ubuntu for every push to `main` and every pull request, and `pnpm verify:ui` on a macOS runner for pushes to `main` (with `PI_BROWSER_VERIFY_TIMEOUT_MS=30000`, because the shared runner is slower than a laptop and each verify step waits 5s by default); manual `workflow_dispatch` runs add two desktop matrices that are not per-PR gates: real-store extension compatibility on macOS and Windows (`tools/chrome-extension-updates.test.mjs`, `verify:extension-updates`, `verify:extensions`, `verify:extensions:store`, with reports uploaded as artifacts) and the external MCP gate on macOS and Windows (`tools/mcp-server.test.mjs`, `verify:external-mcp`); the UI gate also runs on demand; `Release` runs `pnpm dist:mac` on macOS and `pnpm dist:win` on Windows in parallel, and publishes the dmg, exe and both zips: pushing a `v*` tag creates a GitHub Release with generated notes, while a scheduled (daily, 20:17 UTC) or manual (`workflow_dispatch`) run on `main` rolls the same four assets into the fixed `nightly` prerelease with `--clobber` and moves the `nightly` tag to the built commit (a manual run from another branch only uploads workflow artifacts), so testers get a build without a tag and without a GitHub account (workflow artifacts expire in 14 days and need a login). Runners download pnpm through corepack from the `packageManager` pin and Electron from GitHub, so the official-registry rule holds there too.

Local mode activates pi's `powershell` tool instead of `bash` on Windows, including when a saved session restores its previous tool list, and substitutes PowerShell-specific timeout/background-process guidance. POSIX platforms retain bash. Windows path containment, CLI task directories, download names and Chrome discovery handle case-insensitivity, device names and `LOCALAPPDATA` redirection. Real Windows agent/UI verification remains a separate platform check; the repository's pure tests also exercise the Windows branches through platform injection.
