---
name: pibrowser
description: Drive PI 浏览器 (a real Chromium browser with the user's logins) from any agent that can run shell commands or connect to a stdio MCP server. Use it when the user asks to browse, read, fill, scrape or automate web pages with their existing sessions — the CLI (and its `pibrowser-cli mcp` entry) runs whole Playwright JavaScript programs and returns JSON receipts.
version: 0.1.21
---

# PI 浏览器 CLI

You run `pibrowser-cli`, installed by PI 浏览器 at `~/.local/bin/pibrowser-cli` when the
External agent CLI switch is on. JavaScript goes in on stdin; one JSON receipt comes out on
stdout. The browser must be running on this machine: if it is not, `ensure-running` starts it
and waits until its CLI endpoint is ready. The browser and its logins belong to the user —
every run has exactly the permissions of the app's own local tasks.

Use the installed launcher: `~/.local/bin` is often not on `PATH`. If its directory is on `PATH`,
`pibrowser-cli` is equivalent.

On Windows the launcher is `%USERPROFILE%\.local\bin\pibrowser-cli.cmd`. In PowerShell, invoke
it with `& "$env:USERPROFILE\.local\bin\pibrowser-cli.cmd"` and pipe the script on stdin (for
example with `@' ... '@ | & "$env:USERPROFILE\.local\bin\pibrowser-cli.cmd" nodejs ...`); in
cmd.exe use `"%USERPROFILE%\.local\bin\pibrowser-cli.cmd"`.

Standard MCP clients (Claude Code, Codex, Cursor) can connect with `pibrowser-cli mcp` (stdio)
instead of shell commands: the same tasks, permissions, receipts and rules below apply, exposed as
`browser_diagnose`, `browser_run`, `browser_claim`, `browser_resume`, `browser_receipt` and
`browser_finish`.

```bash
pibrowser_cli="$HOME/.local/bin/pibrowser-cli"
"$pibrowser_cli" nodejs --task "Read example" --effect read <<'JS'
await page.goto("https://example.com/", {waitUntil: "domcontentloaded"});
await page.getByRole("heading", {name: "Example Domain"}).waitFor();
return {title: await page.title(), heading: await page.getByRole("heading").first().innerText()};
JS
```

The first script in a task runs with one blank task page already open (`page` is that page),
like Tabbit's implicit page, and it is a real tab in the user's window. Pass `--claim tab:<id>`
(the number `diagnose` prints as `tab-17`) to start the task in tabs the user already has open
instead: the task claims them before it opens anything, so no blank page appears, the first
claimed tab is `page`, and a tab it may not take fails the command instead of running your
script on a blank page. Later scripts keep the same `page`, `context` and every global. A
`--claim` makes the claimed tab `page` only on a task that is not open yet (its first call, or
the first call back after it went idle or was finished). On an open task the claimed tab only
joins `pages()` and `page` stays where it was, so switch to it with `usePage(...)` before
working on it. You do not need to run `diagnose` before starting a task. Use it when you need
the window's tabs or are picking up after a browser restart; it only
reads the registry and creates no task, worker or blank tab.

## Commands

| Command | Form |
|---|---|
| Start the browser | `"$pibrowser_cli" ensure-running [--timeout-ms MS]` |
| List tabs | `"$pibrowser_cli" diagnose` |
| Run JavaScript | `"$pibrowser_cli" nodejs --task NAME --effect read|mutate [--request-id ID] [--claim tab:ID]... [--timeout-ms MS] < script.js` |
| Claim tabs | `"$pibrowser_cli" claim --task NAME --claim tab:ID` |
| Finish a task | `"$pibrowser_cli" finish --task NAME` |
| Poll a receipt | `"$pibrowser_cli" receipt --task NAME --request-id ID [--wait-ms MS]` |
| Show usage | `"$pibrowser_cli" help` (or `--help`) |

## Rules that keep the browser safe

1. **Declare mutations.** Any script that changes external state — clicks, forms, submits,
   purchases — must run with `--effect mutate --request-id ID`. Before clicking, wait for the
   control to be visible and enabled and check that the page is not asking for login. Retrying
   the same ID returns the original receipt without running the script again. Request IDs
   belong to the task name's persistent receipt journal, not to one open task: they survive
   `finish`, and reopening the same task name keeps old IDs. Use a fresh, unique ID for every
   new action or cleanup round (for example include a round or timestamp); a constant ID such
   as `cleanup` returns the old receipt and skips the new work. A replayed receipt includes
   `replayed: true`; inspect the current page state before relying on it. Never re-send a
   mutation with a new ID after an unclear outcome; check the receipt and visible page state
   first. A read run (`--effect read`) is not idempotent, and a failed one carries no
   "may have applied changes" warning. A failed mutation's message ends by saying whether the
   script sent any input before it failed: when it says no input reached a page, nothing was clicked
   or typed up to that point, but navigation, `page.evaluate`, `fetchPage`, request calls,
   `selectOption`, `setInputFiles` and a promise the script left running are not covered and may
   still change state.
2. **One task, one name.** `--task NAME` names one task: its pages, selected `page`, and
   properties on `globalThis` survive between calls. Ordinary `var`/`let`/`const` declarations
   are local to one call (each script runs as an async function body), so keep cross-call
   values on `globalThis` or re-read the page. Use one name for the whole job and keep using
   it: a new name is a new task, and a task that starts without `--claim` opens another tab in
   the user's window. Work that needs more pages belongs in the same task (`context.newPage()`,
   `claimTab`), not in a second task name. Start the task in a tab the user already has open
   (`--claim tab:<id>`), so no blank page appears.
   A task that sits idle for 90 seconds is finished by the browser, and the next call with the
   same name opens a new blank page unless that call claims a tab. When a step needs a long
   wait, wait inside one script instead of returning early (a script runs up to 120 s by
   default, and `--timeout-ms` above that raises the limit up to 200 s); after a long gap,
   claim the page you were on (`--claim tab:<id>` on the first call back) so the task continues
   there.
   Finish it (`finish`) when done to release its thread; its pages and receipts stay (reopening
   the same name keeps its receipt journal, so old request IDs still replay their old receipts,
   and its pages show up as claimable tabs for other tasks afterwards). Reopening the name
   behaves like the idle case above: without `--claim tab:<id>` on the first call back, the task
   opens a new blank page, so claim the page you were on to continue there. Before `finish`, close
   every page the task opened with `page.close()`, except a page the user asked to keep;
   a tab the user asked you to close is closed the same way — claim it (`claimTab(tabId)` or
   `--claim tab:<id>`) and call `page.close()` on it — and never close a tab the user is working in.
   A page that never showed anything — the blank page a task starts with, or a
   `context.newPage()` you never navigated — is closed for you when the task ends; every page
   that ever committed a document stays in the window as the user's own.
3. **Read `tabList()` before touching other tabs.** Inside a script, `await tabList()` returns
   `{ tabs: [...] }` — an object, not an array — and lists every tab with whether `claimTab(tabId)`
   may lend it to you: each entry has `url`, `title`, `role` and `original`, and a tab outside the
   task adds `tabId`, `claimable` and, when it cannot be claimed, `reason`. The task's own pages
   appear too, without `tabId` — they are yours already; only a tab outside the task can be
   claimed. `--claim tab:<id>` on the command line claims tabs before the task's first page exists;
   claim anything else inside a script with `claimTab(tabId)`.

   A claimed tab is the task's while the claim holds: `page.close()` on it closes the tab, so
   close one only when the user asked for that tab to be closed, and never a tab the user is
   working in (a draft, a login, a page they asked you to keep). The user navigating a claimed
   tab takes it back. Close with plain `page.close()`: with `{ runBeforeUnload: true }` Playwright
   returns as soon as the close is acknowledged, so the tab can still be in `pages()` and its
   close may only show up in a later receipt.
4. **Login, captcha and payment endpoints are the user's.** The contract hands these back —
   see references/recovery.md when a receipt says `AUTHENTICATION_REQUIRED`.
5. **Read the receipt, not your assumptions.** A receipt with `status: "ok"` only means the
   script finished; check `attention` and `issues` (and `value.ok` when your script returns it)
   before treating the run as successful. `attention: "error"` marks an ok receipt that contains
   an error issue. Issues from the page's own background requests (a GET answering 4xx other than
   401/403, a GET the page itself aborted) are warnings or info: they stay listed under `issues` but
   do not raise it. A receipt
   with `status: "uncertain"` means the outcome is unknown; a transport error means it is unknown;
   both times you inspect the page (`page.url()`, `tabList()`) before repeating anything. Its
   `value` is your script's return value as JSON: `return {count, last}`
   arrives as an object at `.value.count`, with no `JSON.stringify` needed; binary data inside the
   value (a Buffer, typed array or ArrayBuffer), and a typed array or ArrayBuffer returned on its
   own, come back as `{type: "Buffer", bytes, note}` instead of their bytes. A `Buffer` returned on
   its own must be a PNG/JPEG screenshot up to 2 MB — any other top-level `Buffer` fails the run, so
   save binary data with `writeArtifact`. Results over 100,000 serialized characters come back as
   text cut to its head and tail.
6. **Wait for the state you read.** `domcontentloaded` can fire while the content, list or
   counter your script reads is still loading. Before returning data, wait for the element or
   condition you depend on (`locator.waitFor()`, `page.waitForSelector()`, `page.waitForURL()`,
   `page.waitForFunction()`); never replace that wait with `waitForTimeout()`. Wait for the
   content you read, not for some text at all: a generic `document.body.innerText.length` check
   passes while the article is still empty (menus and headers already exceed it), and some
   pages render their content only after scrolling — when the container you read stays empty,
   scroll inside `page.evaluate`, then wait for it again.

Injected in every script: `browser`, `context`, `page` (the task's implicit page — the first one is
open when the first script runs, or the first tab `--claim` took), `pages()`, `usePage(page)`,
`claimTab(tabId)`, `tabList()` (returns `{ tabs: [...] }`), `artifactPath(name)`, `writeArtifact(name, data, encoding?)`,
`fetchPage(url, options?)`, `assert`, `expect`, `reportIssue(code)`, `agentLabel(text)`,
`setPageRole(role, optionalPage)`, `settleToOriginal(optionalPage)`. `agentLabel` names the next
pointer or keyboard action for the user. `setPageRole("result" | "scratch", optionalPage)` keeps a
task page for the user or marks it disposable; `settleToOriginal(optionalPage)` closes a task page
that only repeats the original tab's address and reloads the original tab instead. `artifactPath(name)` only
returns a path inside the task's artifact directory; the name may add relative subdirectories
(for example `"data/books.csv"`, no absolute paths or `..`). `writeArtifact` creates the
directories and writes the text or binary data there:

```js
const report = writeArtifact("report.md", "# Result\nDone.\n");
return report;
```

`fetchPage(url, {as, savePath, maxBytes, page?})` runs a GET through the selected page's
context, so it inherits the page's cookies and CORS/CSP rules and resolves relative URLs against
the page. `as` is `"text"` (default), `"json"`, or `"file"`; `as: "file"` requires
`savePath: artifactPath("name")` and never overwrites. It returns `{ok, status, url, contentType,
bytes, headers, text | json | path}`; HTTP errors return `ok: false`, while network, parsing and
size failures throw. For a download link, read the link's `href` or the tab's network log and
use `fetchPage` instead of clicking it: clicking is handled by the browser itself, saves a copy
into the user's Downloads folder, does not emit a Playwright download event or a page response in
this connection, and leaves the page unchanged. If the link has no readable `href` and a one-time
response cannot be fetched again, report that instead of re-clicking. The tab's network log is a
file on disk: see Tab network and console logs.

```js
const link = page.getByRole("link", {name: "Download vault note", exact: true});
const href = await link.getAttribute("href");
const fetched = await fetchPage(href, {as: "text"});
assert(fetched.ok, `HTTP ${fetched.status}`);
return fetched.text;
```

These are real Playwright objects — write ordinary Playwright code. The script itself runs in
Node, not inside the page: `document`, `window` and `location` are undefined in it (a bare
`document.title` fails with `document is not defined`), and Web APIs Node itself provides, such
as `navigator`, return Node's values, not the page's. Read page state through
`page.evaluate(() => ...)` or a Playwright API such as `page.title()` or `page.url()`.

Three Playwright traps to avoid: an unquoted attribute value in a CSS selector fails with
`while parsing css selector` (quote it as `button[aria-label="Sign up"]`, or use
`page.getByRole(...)` / `page.getByText(...)`), `input[type=text]` matches only an element that
has a literal `type="text"` attribute — an `<input>` with no `type` attribute still behaves as
text but never matches, so the fill waits until it times out (read the DOM first, or use `input`,
`getByRole("textbox")`, or a placeholder/id selector), and a `frameLocator(...)` is not a `Page`:
a locator or frame locator has no `waitForTimeout` (wait on a condition inside the frame, or call
`page.waitForTimeout(...)`).
Error receipts append a `Hint:` line for these and for locator timeouts; inspect the page instead
of retrying a mutation. When an action fails because its control is disabled or hidden, the message
carries an `Element:` line with the control's state and the text its `aria-describedby` or `title`
points to (GitHub, for example, states the reason for a disabled button only there): read it
before probing the page again.

The browser's debugging port is not an automation entry; drive pages through this CLI only.

Read `references/cli.md` when you need command semantics, exit codes or receipt fields, and
`references/recovery.md` when a receipt's `status` is not `ok`, it carries `attention: "error"`,
or the socket reports errors.

## Tab network and console logs

Every tab records its API traffic and its console output as plain files under the browser's user
data folder. No CLI command reads them: use your own shell or file tools, read-only.

- Location: `<userData>/network/w-<window>/<tabId>/` and `<userData>/console/w-<window>/<tabId>/`.
  `<userData>` is `PI_BROWSER_USER_DATA` when it is set (it must match the running browser),
  otherwise `~/Library/Application Support/PI 浏览器` on macOS, `%APPDATA%\PI 浏览器` on Windows
  and `$XDG_CONFIG_HOME/PI 浏览器` (or `~/.config/PI 浏览器`) on Linux.
- `<tabId>` is the id `diagnose` prints and `tabList()` returns (`tab-17`). Nothing reports the
  window folder (`w-1`, `w-2`, …) and tab ids start over in every window: list `network/` and
  `console/`, then take the `w-*` that holds the tab, told apart by the urls in its index when
  two windows hold the same id. A tab that recorded nothing has no folder.
- Network `index.jsonl`: one JSON line per request in `seq` order, written when the request
  completes, so the last lines of a busy page can lag. Fields: `t`, `type` (`xhr`, `fetch`,
  `eventsource`, `ws`, `ws-close`, `eventsource-close`), `method`, `url`, `status`, `mime`, `ms`,
  `reqBytes`, `resBytes`, `redirectedFrom`, `error`, and `detail`, the name of the body file.
  Only XHR, fetch, EventSource and WebSocket traffic is recorded; headers never are.
  `<seq>.json` holds one request's bodies (`request` / `response`, each `body` for JSON or form
  data or `lines` for other text, `truncated` past 64 KB); `<seq>.jsonl` holds WebSocket frames
  (`dir` sent/recv) or EventSource messages (`event`).
- Console `index.jsonl`: one JSON line per message in `seq` order: `t`, `level` (`debug`, `info`,
  `warning`, `error`), `preview` (the first line, cut at 240 chars), `sourceId`, `lineNumber`,
  `frameUrl`, `messageBytes`, and `detail`, the name of the full text's file; a `kind: "dropped"`
  line counts what a flooding page lost. `<seq>.json` holds the full text as `lines`
  (`truncated` past 64 KB).
- To diagnose a page: read the tab's two `index.jsonl` files first (tail them, or search for a
  status or a level), then open only the `detail` files you need.
- Lifecycle: navigation keeps a log, closing the tab deletes its folder, and starting the browser
  purges the previous run. An index past 2000 lines is cut to the newest 1500.
- Secrets: secret-looking key values are masked and URL query parameters and userinfo are
  redacted, but console text can still carry raw secrets. The logs stay on this machine: never
  send them to a page or a request, and never edit or delete them.

```bash
logs="$HOME/Library/Application Support/PI 浏览器/console"    # macOS; network/ has the same shape
ls "$logs"                                                   # w-1, w-2, ...
grep '"level":"error"' "$logs"/w-*/tab-17/index.jsonl | tail -20
```
