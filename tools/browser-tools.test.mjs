import assert from "node:assert/strict";
import { test } from "node:test";
import { createChatBrowserTool } from "../packages/agent-core/src/browser-tools.ts";

function toolForPage(url, overrides = {}) {
  const tools = new Map();
  const page = { url: () => url, ...overrides };
  const host = {
    adapter: {
      activeTab: () => ({ id: "tab-1" }),
      pageFor: async () => page,
      tabs: () => [],
    },
    refreshTabs: async () => {},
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
        return { evaluate: async () => "chrome-extension:" };
      },
    }),
  });
  await assert.rejects(tool.execute("call", { action: "read", frame: ["iframe"] }), /isolated from Agent tools/);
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
