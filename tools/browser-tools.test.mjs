import assert from "node:assert/strict";
import { test } from "node:test";
import { register } from "node:module";

// agent-core sources use .js specifiers for their .ts files; plain Node needs the hook.
register("./ts-resolve.mjs", import.meta.url);

const { createChatBrowserTool } = await import("../packages/agent-core/src/browser-tools.ts");

function toolForPage(url, overrides = {}, blockedSites = []) {
  const tools = new Map();
  const page = { url: () => url, ...overrides };
  const host = {
    adapter: {
      activeTab: () => ({ id: "tab-1" }),
      pageFor: async () => page,
      pageForAction: async () => page,
      tabs: () => [],
    },
    refreshTabs: async () => {},
    blockedSites: () => blockedSites,
  };
  createChatBrowserTool(host)({ registerTool: (tool) => tools.set(tool.name, tool) });
  return tools.get("browser");
}

const extensionUrl = "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/options.html";

test("The chat browser tool refuses to navigate to extension documents", async () => {
  const tool = toolForPage("https://example.com/");
  for (const url of [extensionUrl, ` ${extensionUrl.toUpperCase()} `]) {
    await assert.rejects(tool.execute("call", { action: "goto", url }), /isolated from Agent tools/);
  }
});

test("The chat browser tool does not report a navigation that ended on an extension document", async () => {
  let currentUrl = "https://example.com/";
  const tool = toolForPage(currentUrl, { url: () => currentUrl, goto: async () => { currentUrl = extensionUrl; } });
  await assert.rejects(tool.execute("call", { action: "goto", url: currentUrl }), /isolated from Agent tools/);
});

test("The chat browser tool rejects extension frames before reading content", async () => {
  const tool = toolForPage("https://example.com/", {
    frameLocator: () => ({
      locator: (selector) => {
        assert.equal(selector, ":root");
        return { evaluate: async () => extensionUrl };
      },
    }),
  });
  await assert.rejects(tool.execute("call", { action: "read", frame: ["iframe"] }), /isolated from Agent tools/);
});

test("The chat browser tool rejects a frame on a blocked site before reading content", async () => {
  let read = false;
  const tool = toolForPage(
    "https://example.com/",
    {
      frameLocator: () => ({
        locator: (selector) => {
          assert.equal(selector, ":root");
          return { evaluate: async () => "https://blocked.example:8443/embed" };
        },
      }),
      locator: () => ({ first: () => ({ innerText: async () => { read = true; return "secret"; } }) }),
    },
    ["blocked.example"],
  );
  await assert.rejects(tool.execute("call", { action: "read", frame: ["iframe"] }), /blocked\.example is on the user's list/);
  assert.equal(read, false, "must not read inside the blocked frame");
});

test("The chat browser tool refuses an already open extension document", async () => {
  const tool = toolForPage(extensionUrl);
  await assert.rejects(tool.execute("call", { action: "read" }), /isolated from Agent tools/);
});

test("The chat browser tool requires an action and per-action arguments", async () => {
  const tool = toolForPage("https://example.com/");
  await assert.rejects(tool.execute("call", {}), /requires an action/);
  await assert.rejects(tool.execute("call", { action: "goto" }), /action goto requires url/);
  await assert.rejects(tool.execute("call", { action: "click_link" }), /action click_link requires a selector/);
  await assert.rejects(tool.execute("call", { action: "unknown" }), /unknown action/);
});

test("The chat browser tool navigates only to http(s) pages and the blank new-tab document", async () => {
  const tool = toolForPage("https://example.com/");
  for (const url of [
    "file:///Users/someone/.ssh/id_rsa",
    "javascript:alert(1)",
    "data:text/html,<h1>x</h1>",
    "blob:https://example.com/0e5a4a5c",
    "pibrowser://settings",
    "chrome://settings",
    "mailto:someone@example.com",
  ]) {
    await assert.rejects(tool.execute("call", { action: "goto", url }), /not a web page address/, url);
  }
  // The shell's new-tab page is about:blank; navigating back to it stays allowed.
  const blank = toolForPage("about:blank", { goto: async () => {} });
  assert.match((await blank.execute("call", { action: "goto", url: "about:blank" })).content[0].text, /navigated to about:blank/);
});

test("The chat browser tool refuses to follow a javascript: or file: link", async () => {
  for (const href of ["javascript:alert(1)", "file:///Users/someone/.ssh/id_rsa", "data:text/html,x"]) {
    let clicked = false;
    const tool = toolForPage("https://example.com/", {
      locator: () => ({ first: () => ({ evaluate: async () => ({ href, target: "" }), click: async () => { clicked = true; } }) }),
    });
    await assert.rejects(tool.execute("call", { action: "click_link", selector: "a" }), /not a web page address/, href);
    assert.equal(clicked, false, `must not click ${href}`);
  }
});

test("The chat browser tool still reads a local page the user already has open", async () => {
  const tool = toolForPage("file:///Users/someone/report.html", {
    locator: () => ({ first: () => ({ innerText: async () => "Report body" }) }),
  });
  const result = await tool.execute("call", { action: "read" });
  assert.equal(result.content[0].text, "Report body");
});

test("The chat browser tool refuses to read or screenshot a tab on a blocked site on any port", async () => {
  for (const url of ["https://blocked.example/secret", "https://blocked.example:8443/secret"]) {
    const tool = toolForPage(url, {}, ["blocked.example"]);
    for (const action of ["read", "markdown", "screenshot"]) {
      await assert.rejects(tool.execute("call", { action }), /blocked\.example is on the user's list/, `${action} ${url}`);
    }
  }
});

test("The chat browser tool refuses a navigation that starts or ends on a blocked site", async () => {
  const startBlocked = toolForPage("https://example.com/", {}, ["blocked.example"]);
  await assert.rejects(startBlocked.execute("call", { action: "goto", url: "https://blocked.example:8443/" }), /blocked\.example is on the user's list/);
  let currentUrl = "https://example.com/";
  const redirects = toolForPage(
    currentUrl,
    {
      url: () => currentUrl,
      goto: async () => {
        currentUrl = "https://blocked.example/landing";
      },
    },
    ["blocked.example"],
  );
  await assert.rejects(redirects.execute("call", { action: "goto", url: "https://example.com/start" }), /blocked\.example is on the user's list/);
});

test("The chat browser tool refuses to follow a link into a blocked site", async () => {
  const tool = toolForPage(
    "https://example.com/",
    { locator: () => ({ first: () => ({ evaluate: async () => ({ href: "https://blocked.example/x", target: "" }) }) }) },
    ["blocked.example"],
  );
  await assert.rejects(tool.execute("call", { action: "click_link", selector: "a" }), /blocked\.example is on the user's list/);
});

test("The chat browser tool follows an ordinary link in the same tab", async () => {
  let clicked = false;
  const tool = toolForPage("https://example.com/", {
    locator: () => ({ first: () => ({ evaluate: async () => ({ href: "https://example.com/next", target: "" }), click: async () => { clicked = true; } }) }),
    waitForEvent: async () => {
      throw new Error("TimeoutError");
    },
  });
  const result = await tool.execute("call", { action: "click_link", selector: "a" });
  assert.equal(clicked, true);
  assert.match(result.content[0].text, /followed link https:\/\/example\.com\/next/);
});

test("The chat browser tool closes a popup that opens a blocked site", async () => {
  let closed = false;
  const popup = { url: () => "https://blocked.example/x", close: async () => { closed = true; } };
  const tool = toolForPage(
    "https://example.com/",
    {
      locator: () => ({ first: () => ({ evaluate: async () => ({ href: "https://example.com/target", target: "_blank" }), click: async () => {} }) }),
      waitForEvent: async () => popup,
    },
    ["blocked.example"],
  );
  await assert.rejects(tool.execute("call", { action: "click_link", selector: "a" }), /blocked\.example is on the user's list/);
  assert.equal(closed, true, "the popup the tool opened is closed again");
});

test("The chat browser tool closes a popup that opens a non-web document", async () => {
  let closed = false;
  const popup = { url: () => "file:///Users/someone/notes.txt", close: async () => { closed = true; } };
  const tool = toolForPage("https://example.com/", {
    locator: () => ({ first: () => ({ evaluate: async () => ({ href: "https://example.com/target", target: "_blank" }), click: async () => {} }) }),
    waitForEvent: async () => popup,
  });
  await assert.rejects(tool.execute("call", { action: "click_link", selector: "a" }), /not a web page address/);
  assert.equal(closed, true, "the popup the tool opened is closed again");
});

test("The chat browser tool reports the tab a popup opens instead of silently losing it", async () => {
  let closed = false;
  const popup = { url: () => "https://example.com/article", close: async () => { closed = true; } };
  const tool = toolForPage("https://example.com/", {
    locator: () => ({ first: () => ({ evaluate: async () => ({ href: "https://example.com/article", target: "_blank" }), click: async () => {} }) }),
    waitForEvent: async () => popup,
  });
  const result = await tool.execute("call", { action: "click_link", selector: "a" });
  assert.match(result.content[0].text, /opened a new tab at https:\/\/example\.com\/article/);
  assert.equal(closed, false, "an allowed popup stays open for the model to read");
});

test("The chat browser tool re-checks a popup's address after it leaves about:blank", async () => {
  let settled = false;
  let closed = false;
  const popup = {
    url: () => (settled ? "https://blocked.example/late" : "about:blank"),
    waitForLoadState: async () => {
      settled = true;
    },
    close: async () => {
      closed = true;
    },
  };
  const tool = toolForPage(
    "https://example.com/",
    {
      locator: () => ({ first: () => ({ evaluate: async () => ({ href: "https://example.com/target", target: "_blank" }), click: async () => {} }) }),
      waitForEvent: async () => popup,
    },
    ["blocked.example"],
  );
  await assert.rejects(tool.execute("call", { action: "click_link", selector: "a" }), /blocked\.example is on the user's list/);
  assert.equal(closed, true, "the popup the tool opened is closed again");
});

test("The chat browser tool caps a markdown read at 200000 characters", async () => {
  let asked = 0;
  const tool = toolForPage("https://example.com/", {
    title: async () => "Example",
    evaluate: async (_fn, maxChars) => {
      asked = maxChars;
      return "Body";
    },
  });
  const result = await tool.execute("call", { action: "markdown", maxChars: 300_000 });
  assert.equal(asked, 200_000, "the page read receives the capped limit, not the caller's number");
  assert.match(result.content[0].text, /Body/);
});

test("The list_tabs action returns the tab registry as JSON text", async () => {
  const tools = new Map();
  const host = {
    adapter: {
      activeTab: () => ({ id: "tab-2" }),
      tabs: () => [
        { id: "tab-1", targetId: "A", url: "https://example.com/", title: "Example" },
        { id: "tab-2", targetId: "B", url: "https://example.org/", title: "Example Org" },
      ],
    },
    refreshTabs: async () => {},
    blockedSites: () => [],
  };
  createChatBrowserTool(host)({ registerTool: (tool) => tools.set(tool.name, tool) });
  const tool = tools.get("browser");
  const result = await tool.execute("call", { action: "list_tabs" });
  assert.equal(result.content[0].type, "text");
  assert.deepEqual(JSON.parse(result.content[0].text), [
    { id: "tab-1", targetId: "A", url: "https://example.com/", title: "Example", active: false },
    { id: "tab-2", targetId: "B", url: "https://example.org/", title: "Example Org", active: true },
  ]);
});

test("list_tabs stops waiting for the tab list when the prompt is aborted", async () => {
  const tools = new Map();
  const host = {
    adapter: { activeTab: () => undefined, pageFor: async () => null, tabs: () => [] },
    refreshTabs: (signal) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(new Error("The tab list request was cancelled.")), { once: true });
      }),
    blockedSites: () => [],
  };
  createChatBrowserTool(host)({ registerTool: (tool) => tools.set(tool.name, tool) });
  const controller = new AbortController();
  const pending = tools.get("browser").execute("call", { action: "list_tabs" }, controller.signal);
  controller.abort();
  await assert.rejects(pending, /cancelled/);
});

test("The chat browser tool rejects an unusable maxChars without reading the page", async () => {
  let read = false;
  const tool = toolForPage("https://example.com/", {
    locator: () => ({ first: () => ({ innerText: async () => { read = true; return "body"; } }) }),
  });
  for (const maxChars of [-1, -0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    read = false;
    await assert.rejects(tool.execute("call", { action: "read", maxChars }), /maxChars expects a non-negative number/, String(maxChars));
    assert.equal(read, false, `must not read the page for maxChars ${maxChars}`);
  }
  // markdown validates the same way, before any page access.
  await assert.rejects(tool.execute("call", { action: "markdown", maxChars: -1 }), /maxChars expects a non-negative number/);
});

test("The chat browser tool caps maxChars at 200000 even when the model asks for more", async () => {
  const body = "x".repeat(250_000);
  const tool = toolForPage("https://example.com/", {
    locator: () => ({ first: () => ({ innerText: async () => body }) }),
  });
  const result = await tool.execute("call", { action: "read", maxChars: 300_000 });
  const text = result.content[0].text;
  assert.equal(text.slice(0, 200_000), "x".repeat(200_000), "the body is cut at the cap");
  assert.match(text, /\[truncated, 50000 more chars\]/);
});

test("A read stops waiting for the page text when the prompt is aborted", async () => {
  let reads = 0;
  let readStarted;
  const started = new Promise((resolve) => { readStarted = resolve; });
  const tool = toolForPage("https://example.com/", {
    locator: () => ({
      first: () => ({
        // Hangs forever unless the signal the tool passed in aborts the read.
        innerText: (options) => {
          reads++;
          readStarted();
          return new Promise((_resolve, reject) => {
            options?.signal?.addEventListener("abort", () => reject(new Error("The page read was cancelled.")), { once: true });
          });
        },
      }),
    }),
  });
  const controller = new AbortController();
  const pending = tool.execute("call", { action: "read" }, controller.signal);
  await started; // the read is in flight now; abort must end it
  controller.abort();
  await assert.rejects(pending, /cancelled/);
  // The stopped prompt's next action rejects immediately instead of reading again.
  await assert.rejects(tool.execute("call", { action: "read" }, controller.signal));
  assert.equal(reads, 1, "an aborted prompt starts no further page read");
});
