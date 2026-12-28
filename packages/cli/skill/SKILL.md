---
name: pibrowser
description: Drive PI 浏览器 (a real Chromium browser with the user's logins) from any agent that can run shell commands. Use it when the user asks to browse, read, fill, scrape or automate web pages with their existing sessions — the CLI takes whole Playwright JavaScript programs on stdin and returns JSON receipts.
version: 0.1.16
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

```bash
pibrowser_cli="$HOME/.local/bin/pibrowser-cli"
"$pibrowser_cli" nodejs --task "Read example" --effect read <<'JS'
await page.goto("https://example.com/", {waitUntil: "domcontentloaded"});
await page.getByRole("heading", {name: "Example Domain"}).waitFor();
return {title: await page.title(), heading: await page.getByRole("heading").first().innerText()};
JS
```

The first script in a task runs with one blank task page already open (`page` is that page),
like Tabbit's implicit page. Pass `--claim tab:<id>` (the number `diagnose` prints as `tab-17`)
to start the task in tabs the user already has open instead: the task claims them before it
opens anything, so no blank page appears, the first claimed tab is `page`, and a tab it may not
take fails the command instead of running your script on a blank page. Later scripts keep the
same `page`, `context` and every global. You do not need to run `diagnose` before starting a
task. Use it when you need the window's tabs or are picking up after a browser restart; it only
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
   values on `globalThis` or re-read the page. Finish it (`finish`) when done to release its
   thread; its pages and receipts stay (reopening the same name keeps its receipt journal,
   so old request IDs still replay their old receipts, and its pages show up as claimable tabs
   for other tasks afterwards). Close pages you opened with `page.close()` before `finish`
   when you want a clean window, and never claim another claimable tab just to clean it up.
   A page that never showed anything — the blank page a task starts with, or a
   `context.newPage()` you never navigated — is closed for you when the task ends; every page
   that ever committed a document stays in the window as the user's own.
3. **Read `tabList()` before touching other tabs.** Inside a script, `tabList()` lists every
   tab with whether `claimTab(tabId)` may lend it to you. The task's own pages do not appear in
   that list — they are yours already. `--claim tab:<id>` on the command line claims tabs before
   the task's first page exists; claim anything else inside a script with `claimTab(tabId)`.
   Claimed tabs stay the user's: closing is give-back only, and their navigation by the user
   takes them back.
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
   arrives as an object at `.value.count`, with no `JSON.stringify` needed; results over 100,000
   serialized characters come back as truncated text.
6. **Wait for the state you read.** `domcontentloaded` can fire while the content, list or
   counter your script reads is still loading. Before returning data, wait for the element or
   condition you depend on (`locator.waitFor()`, `page.waitForSelector()`, `page.waitForURL()`,
   `page.waitForFunction()`); never replace that wait with `waitForTimeout()`. Wait for the
   content you read, not for some text at all: a generic `document.body.innerText.length` check
   passes while the article is still empty (menus and headers already exceed it), and some
   pages render their content only after scrolling — when the container you read stays empty,
   scroll inside `page.evaluate`, then wait for it again.

Injected in every script: `page` (the task's implicit page — the first one is open when the
first script runs, or the first tab `--claim` took), `context`, `pages()`, `usePage(page)`,
`claimTab(tabId)`, `tabList()`, `artifactPath(name)`, `writeArtifact(name, data, encoding?)`,
`fetchPage(url, options?)`, `assert`, `expect`, `reportIssue(code)`. `artifactPath(name)` only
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
response cannot be fetched again, report that instead of re-clicking.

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
