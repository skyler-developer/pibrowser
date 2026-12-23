---
name: pibrowser
description: Drive PI 浏览器 (a real Chromium browser with the user's logins) from any agent that can run shell commands. Use it when the user asks to browse, read, fill, scrape or automate web pages with their existing sessions — the CLI takes whole Playwright JavaScript programs on stdin and returns JSON receipts.
version: 0.1.10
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
"$pibrowser_cli" nodejs --task "Read example" --effect mutate --request-id open-1 <<'JS'
await page.goto("https://example.com/", {waitUntil: "domcontentloaded"});
await page.getByRole("heading", {name: "Example Domain"}).waitFor();
return {title: await page.title(), heading: await page.getByRole("heading").first().innerText()};
JS
```

The first script in a task runs with one blank task page already open (`page` is that page),
like Tabbit's implicit page. Later scripts keep the same `page`, `context` and every global.
You do not need to run `diagnose` before starting a task. Use it when you need the window's
tabs or are picking up after a browser restart; it only reads the registry and creates no task,
worker or blank tab.

## Commands

| Command | Form |
|---|---|
| Start the browser | `"$pibrowser_cli" ensure-running [--timeout-ms MS]` |
| List tabs | `"$pibrowser_cli" diagnose` |
| Run JavaScript | `"$pibrowser_cli" nodejs --task NAME --effect read|mutate [--request-id ID] [--timeout-ms MS] < script.js` |
| Finish a task | `"$pibrowser_cli" finish --task NAME` |
| Poll a receipt | `"$pibrowser_cli" receipt --task NAME --request-id ID [--wait-ms MS]` |
| Show usage | `"$pibrowser_cli" help` (or `--help`) |

## Rules that keep the browser safe

1. **Declare mutations.** Any script that changes external state — clicks, forms, submits,
   purchases — must run with `--effect mutate --request-id ID`. Before clicking, wait for the
   control to be visible and enabled and check that the page is not asking for login. Retrying
   the same ID returns the original receipt without running the script again. Never re-send a
   mutation with a new ID after an unclear outcome; check the receipt and visible page state
   first. A read run (`--effect read`) is not idempotent, and a failed one carries no
   "may have applied changes" warning.
2. **One task, one name.** `--task NAME` names one task: its pages, selected `page`, and
   properties on `globalThis` survive between calls. Ordinary `var`/`let`/`const` declarations
   are local to one call (each script runs as an async function body), so keep cross-call
   values on `globalThis` or re-read the page. Finish it (`finish`) when done to release its
   thread; its pages stay open as tabs in the browser (they show up as claimable tabs for
   other tasks afterwards).
3. **Read `tabList()` before touching other tabs.** Inside a script, `tabList()` lists every
   tab with whether `claimTab(tabId)` may lend it to you. The task's own pages do not appear in
   that list — they are yours already. Claimed tabs stay the user's: closing is give-back only,
   and their navigation by the user takes them back.
4. **Login, captcha and payment endpoints are the user's.** The contract hands these back —
   see references/recovery.md when a receipt says `AUTHENTICATION_REQUIRED`.
5. **Read the receipt, not your assumptions.** A receipt with `status: "ok"` only means the
   script finished; check `attention` and `issues` (and `value.ok` when your script returns it)
   before treating the run as successful. `attention: "error"` marks an ok receipt that contains
   an error issue. A receipt with `status: "uncertain"` means the outcome is unknown; a transport
   error means it is unknown; both times you inspect the page (`page.url()`, `tabList()`) before
   repeating anything. Its `value` is your script's return value as JSON: `return {count, last}`
   arrives as an object at `.value.count`, with no `JSON.stringify` needed; results over 100,000
   serialized characters come back as truncated text.
6. **Wait for the state you read.** `domcontentloaded` can fire while the content, list or
   counter your script reads is still loading. Before returning data, wait for the element or
   condition you depend on (`locator.waitFor()`, `page.waitForSelector()`, `page.waitForURL()`,
   `page.waitForFunction()`); never replace that wait with `waitForTimeout()`.

Injected in every script: `page` (the task's implicit page — the first one is open when the
first script runs), `context`, `pages()`, `usePage(page)`, `claimTab(tabId)`, `tabList()`,
`artifactPath(name)`, `writeArtifact(name, data, encoding?)`, `fetchPage(url, options?)`,
`assert`, `expect`, `reportIssue(code)`. `artifactPath(name)` only returns a path inside the
task's artifact directory; the name may add relative subdirectories (for example
`"data/books.csv"`, no absolute paths or `..`). `writeArtifact` creates the directories and
writes the text or binary data there:

```js
const report = writeArtifact("report.md", "# Result\nDone.\n");
return report;
```

`fetchPage(url, {as, savePath, maxBytes, page?})` runs a GET through the selected page's
context, so it inherits the page's cookies and CORS/CSP rules and resolves relative URLs against
the page. `as` is `"text"` (default), `"json"`, or `"file"`; `as: "file"` requires
`savePath: artifactPath("name")` and never overwrites. It returns `{ok, status, url, contentType,
bytes, headers, text | json | path}`; HTTP errors return `ok: false`, while network, parsing and
size failures throw. Do not wait for Playwright download events after clicking a download link —
this connection does not emit them. Read the link's `href` or the tab's network log and use
`fetchPage`; if a one-time response cannot be fetched again, report that instead of re-clicking.

```js
const link = page.getByRole("link", {name: "Download vault note", exact: true});
const href = await link.getAttribute("href");
const fetched = await fetchPage(href, {as: "text"});
assert(fetched.ok, `HTTP ${fetched.status}`);
return fetched.text;
```

These are real Playwright objects — write ordinary Playwright code.

Three Playwright traps to avoid: an unquoted attribute value in a CSS selector fails with
`while parsing css selector` (quote it as `button[aria-label="Sign up"]`, or use
`page.getByRole(...)` / `page.getByText(...)`), `input[type=text]` matches only an element that
has a literal `type="text"` attribute — an `<input>` with no `type` attribute still behaves as
text but never matches, so the fill waits until it times out (read the DOM first, or use `input`,
`getByRole("textbox")`, or a placeholder/id selector), and a `frameLocator(...)` is not a `Page`:
a locator or frame locator has no `waitForTimeout` (wait on a condition inside the frame, or call
`page.waitForTimeout(...)`).
Error receipts append a `Hint:` line for these and for locator timeouts; inspect the page instead
of retrying a mutation.

Read `references/cli.md` when you need command semantics, exit codes or receipt fields, and
`references/recovery.md` when a receipt's `status` is not `ok`, it carries `attention: "error"`,
or the socket reports errors.
