# Recovering from failed or unclear receipts

Read this when a receipt's `status` is not `ok`, it carries `attention: "error"`, or the CLI
exits 2. `status: "ok"` only means the script finished: it can still contain an error issue or a
script value such as `{ok: false}`. Check `attention`, `issues` and your script's `value` before
treating a receipt as successful. The rule behind every case is the same: an unclear outcome is
never automatically retried — inspect first.

## attention: "error" (status: "ok" with error issues)

The script returned normally, but the browser recorded an error issue. Read `issues` first, then
the script's `value` and `outcome`/`recovery`:

- For a navigation or network issue such as `NAVIGATION_TIMEOUT` or `NAVIGATION_FAILED`, inspect
  the script's return value (including its failure fields), `outcome.url` and
  `recovery.pageStillResponsive`. A read run can retry with a fresh plan only after the failure is
  understood; a mutation must not be replayed until the page state shows whether it happened.
- For `AUTHENTICATION_REQUIRED` or `SITE_ACCESS_BLOCKED`, follow the specific rules below.
- If the script returned `{ok: false}` without an error issue, handle it from its returned fields;
  `attention` is added only for structured error issues.

A page often runs its own background requests. A GET that answers 4xx other than 401 or 403 (for
example a fragment the page prefetches that is not there) and a GET the page itself aborted
(`net::ERR_ABORTED`) are reported as `warning` and `info`, so they do not raise `attention`. A lost
session (401 or 403 on an API request), a server fault (5xx), a failed write (a non-GET request that
fails or is aborted) and a navigation that was aborted stay `error` or `warning`. When a receipt shows
only background warnings, judge the run by your script's `value` and the page, not by those issues.

## status: "error"

The script threw. `message` carries what happened and how to continue:

- A `Hint:` line names the common cause of the failure and what to do instead.
- An `Element:` line appears when a locator action failed because its control was disabled or hidden:
  it names the control, its state (`disabled`, `aria-disabled="true"`, `hidden`) and the text its
  `aria-describedby` or `title` points to, which is where many sites state the reason (GitHub:
  "Author has reached the open pull request limit"). Read it before running another script to
  probe the page; when the line is absent, the page did not allow the read (for example the tooltip
  renders only on hover), so read the control yourself.
- The last line of a failed mutation says whether the script sent any input to a page before it
  failed. When it says no input reached a page, nothing was clicked or typed up to that point;
  navigation, `page.evaluate`, `fetchPage`, request calls, `selectOption`, `setInputFiles` and a
  promise the script left running (a click it did not await) are not covered. When it says input
  was sent, the steps that already ran may have taken effect: read the page's current state with
  a read-only script in the same task (see below) before retrying.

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
