# Recovering from non-ok receipts and transport errors

Read this when a receipt's `status` is not `ok`, or when the CLI exits 2. The rule behind every
case is the same: an unclear outcome is never automatically retried — inspect first.

## status: "uncertain"

The script ran but the transport dropped before the result came back. The mutation may or may
not have happened. Do not re-send the same request with a new id. Instead:

```js
// A fresh read-only script in the same task
return await page.url();
```

Compare the page's visible state with what the mutation would have produced. Then decide: done
(move on), half-done (correct it with a *new* request id), or untouched (re-plan).

## issues with AUTHENTICATION_REQUIRED

The page needs the user's login or a captcha. Hand it back: stop the task (or leave the page
open), tell the user which page and what to do. Do not try passwords or verification codes.

## issues with SITE_ACCESS_BLOCKED

The site is on the user's AI-blocklist for this task. Do not retry and do not try another
entry path to the same host; report it.

## Exit 2 errors

| Error | What to do |
|---|---|
| `CLI_ENDPOINT_MISSING` | The browser is not running (run `ensure-running` or ask the user to start it), or it is running but has not published its endpoint yet (wait a moment, then retry or restart it). If `PI_BROWSER_USER_DATA` is set, confirm it matches the running browser's data folder |
| `CLI_APP_NOT_INSTALLED` | `ensure-running` cannot find or start the PI 浏览器 application; reinstall PI 浏览器 or refresh the launcher from Settings |
| `CLI_CONTROL_PLANE_OFF` | The browser is running with the External agent CLI switch off; ask the user to turn it on in Settings → AI and Agent → External agent CLI, then retry |
| `CLI_ENDPOINT_STALE` | The browser restarted after this token; every task died with it. Diagnose fresh tabs and rebuild state from saved results |
| `CLI_UNAUTHORIZED` | Same as stale: a new launch rotated the token |
| `CLI_TRANSPORT_ERROR` | Mid-request drop or no answer within the client timeout: outcome unknown — treat like `uncertain`; check the receipt and `diagnose` before retrying, and restart PI 浏览器 if `diagnose` also times out |

After a browser restart, the task's `globalThis` values are gone: re-open tasks with `nodejs`, re-claim tabs from a
fresh `tabList()`, and never assume a mutation completed.
