# pibrowser-cli command reference

Read this when command output does not match expectations, or to look up exit codes and receipt
fields. The contract source of truth lives in the product repo (`docs/reference/external-agent-cli.md`).

## Discovery and authentication

The CLI reads `<userData>/LocalAgent/endpoint.json` (written by the browser when the External
agent CLI switch is on): a random local socket address (unix socket on macOS/Linux, named pipe
on Windows) plus a per-launch token. You never handle the token yourself — the CLI does. If the
file is missing, the CLI error tells you whether the browser is not running, is running with the
External agent CLI switch off, or has not published its endpoint yet; `PI_BROWSER_USER_DATA`
selects the browser data folder and must match the running browser.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Business success — including a receipt with `status: "error"` |
| 1 | Business refusal (`CLI_INVALID_ARGUMENT`: bad arguments, unknown task, unknown request id) or an internal failure (`CLI_INTERNAL_ERROR`: the browser refused or failed the command; the message says why) |
| 2 | Transport or credentials: browser down, token rejected, socket dropped |

stdout carries the receipt JSON (exit 0) or nothing (exit 1/2); stderr carries a one-line JSON
error for exit 1/2 (`{"error","message"}`). Exit 0 only means the CLI got a receipt: check
`attention`, `issues` and the script's `value` before treating the run as successful.

## Commands

### `ensure-running [--timeout-ms MS]`

Starts PI 浏览器 when it is not running (through the app executable the launcher records) and
waits up to `--timeout-ms` (default 20 s) until its CLI endpoint is live; JSON on stdout is
`{ready: true, started, browserPid}`. Already running returns `started: false`. It never turns
on the External agent CLI switch: a running browser with the switch off returns
`CLI_CONTROL_PLANE_OFF`, and a missing app executable returns `CLI_APP_NOT_INSTALLED`.

### `diagnose`

Lists the window's tabs (id, url, title, whether the task may claim them and why not) and the
names of CLI tasks currently open. JSON on stdout. Cheap, synchronous and read-only: it reads
the shell's tab registry directly and creates no task, REPL worker or blank tab. An open task's
page appears as not claimable because another task is using it. Running it before starting a
task is unnecessary; use it to inspect the window or recover after a restart.

### `nodejs --task NAME --effect read|mutate [--request-id ID] [--claim tab:ID]... [--timeout-ms MS]`

Reads the whole script from stdin and runs it as an async function body in the named task:
`page`, the other injected values and properties set on `globalThis` survive between calls;
plain `var`/`let`/`const` declarations are local to one call. The script runs in Node, not
inside the page: `document`, `window` and `location` are undefined in it, and Web APIs Node
itself provides (`navigator`) are not the page's — read page state through
`page.evaluate(() => ...)` or a Playwright API (`page.title()`, `page.url()`). Injected values
are real Playwright objects, including `writeArtifact(name, data, encoding?)`, which creates the
task's artifact directory and writes a deliverable file there (`artifactPath(name)` only returns
the path; the name may add relative subdirectories, for example `data/books.csv`, with no
absolute paths or `..`). `fetchPage(url, {as, savePath, maxBytes, page?})` fetches a URL in the
selected page's context (cookies, CORS/CSP, relative URLs resolved against the page): `as` is `"text"` (default),
`"json"` or `"file"`, and `"file"` needs `savePath: artifactPath("name")` and refuses to
overwrite. It returns `{ok, status, url, contentType, bytes, headers, text | json | path}`;
HTTP errors return `ok: false`, while network, parsing and size failures throw. For a download
link, read its `href` or the tab's network log and use `fetchPage` instead of clicking it:
clicking is handled by the browser itself, saves a copy into the user's Downloads folder, emits
no Playwright download event or page response in this connection, and leaves the page unchanged.
The tab's network log is a file on disk: see Tab network and console logs in SKILL.md.
Dynamic `import()`
works inside scripts. `--effect` declares whether the run reads or mutates; it is required on
every `nodejs` call. `--effect mutate` without `--request-id` is refused before anything runs,
and `--request-id` is required for mutating runs and makes them idempotent. `--request-id`
scopes to the task name's receipt journal, which persists across `finish` and reopening the
same task name, not to one open task session: retrying the same script, effect and scope under
the same ID returns the old receipt without executing, while the same ID with a different
script is rejected. Use a new unique ID for every new action or cleanup round; a constant such
as `cleanup` crosses rounds and replays an old receipt. A read run
(`--effect read`) is not idempotent, and a failed one gets no may-have-applied-changes warning; a failed
mutation's last message line states whether the script sent any input to a page.
`--timeout-ms` primarily bounds how long this call waits for the receipt (default 20 s) — when the
wait expires the script keeps running, so poll with `receipt`. It also affects execution: a
script runs up to 120 s by default, and a `--timeout-ms` above 120 s raises that call's execution
deadline, up to the 200 s argument maximum — values at or below 120 s never shorten execution. The
CLI itself also has a bounded client wait (server wait plus 15 s grace;
30 s for control commands and 120 s for `finish`): if the browser answers nothing it exits 2 with
`CLI_TRANSPORT_ERROR` and names the next check instead of hanging forever. The script may still be
running, so query its receipt or `diagnose` before repeating any mutation.

`--claim tab:<id>` (repeatable; `<id>` is the number `diagnose` prints as `tab-17`) claims the
user's tabs for this task. On a task that is not open yet the claims are taken before the task's
implicit page exists, so starting a task in tabs the user already has open leaves no blank tab
behind and the first claimed tab is `page`; if every claim fails when the worker connects, the
blank page is opened after all. On an open task the same flag claims the tabs now and `page`
stays where it was. A tab the
task may not take (in use by another task, a browser page, a blocked site, an unknown id) refuses
the command with exit 1 and nothing runs — run `diagnose` and claim what it lists instead.
Claims made inside a script with `claimTab(tabId)` work exactly as before.

### `claim --task NAME --claim tab:ID`

Opens the task if needed and claims the named tabs, without running a script. JSON on stdout:
`{status, value: "task-opened", claimed: [{tabId, url}], note}`; the claimed tabs are in
`pages()` and the first one is `page`. The same refusals as `--claim` on `nodejs` apply. A
claimed tab is the task's while the claim holds: `page.close()` on it closes the tab, so close
one only when the user asked for that tab to be closed.

### `receipt --task NAME --request-id ID [--wait-ms MS]`

Returns the receipt for a request id without running anything again. `queued`/`running` means
still in flight; poll again. Unknown id, or a task name that is not currently open (for
example after `finish` until `nodejs` reopens that name), is exit 1.

### `finish --task NAME`

Ends the task's REPL. Its tabs and receipts stay; its `globalThis` values are gone. After
finish, the task name is free for a new task, but the new task keeps the name's receipt
journal, so old request IDs still replay their old receipts. Start new work with new IDs.
Close the task's own pages with `page.close()` before finishing, except a page the user asked
to keep; a page left open becomes claimable to other tasks. A tab the user asked you to close is
closed the same way: claim it (`claimTab(tabId)` or `--claim tab:<id>`) and call `page.close()`
on it — a claimed tab is the task's to close, and closing one the user is working in destroys
what they have there. A page that never showed anything — the blank page a task starts with,
a page whose first navigation never committed, or a `context.newPage()` you never navigated —
is closed for you when the task ends, because an empty tab is neither claimable nor of any use
to the user. Every page that ever committed a document stays in the window as the user's own.

## Receipt fields

| Field | Meaning |
|---|---|
| `request_id` | The id this receipt belongs to (yours, or generated) |
| `replayed` | `true` when no script ran for this response: `nodejs` reused a settled request id, or `receipt` returned a stored receipt; absent on fresh runs |
| `status` | `ok`, `error`, `uncertain`, `queued`, `running`; `ok` means the script finished, not that the task succeeded |
| `effect` | `read` or `mutate`, what the run declared; a failed `read` receipt means the observation failed, not that anything was changed; absent only on receipts journaled before this field existed |
| `attention` | `"error"` on a `nodejs`/`receipt` response when `status` is `ok` and `issues` contains an error; absent otherwise |
| `value` | `ok`: the script's return value as JSON — objects, arrays, numbers, booleans and null keep their JSON types; binary data inside it (a Buffer, typed array, DataView or ArrayBuffer, at any depth), a typed array or ArrayBuffer as the value itself, and a value shaped like a serialized buffer (`{type: "Buffer", data: [...]}`) become `{type: "Buffer", bytes, note}` instead of their bytes; a `Buffer` returned on its own must be a PNG/JPEG screenshot up to 2 MB (delivered as an image) or the run fails, so hand other binary data over with `writeArtifact`; results over 100,000 serialized characters become text cut to its head and tail, with a note of how much was omitted |
| `message` | `error`/`uncertain`: what happened and the next action. An `error` may carry an `Element:` line (the control a failed locator action targeted: its state and the text its `aria-describedby` or `title` points to) and a `Hint:` line for known causes; a failed mutation's last line says whether the script sent any input to a page (see recovery) |
| `issues` | Structured problems (see recovery); an error issue can coexist with `status: "ok"` |
| `outcome` | Page-level facts: url, opened/closed pages, roles |
| `recovery` | Cancellation source, responsive flag, retained tab ids |

A timeout of the wait (`--timeout-ms`) is not an error: the receipt says `queued` or `running`.
