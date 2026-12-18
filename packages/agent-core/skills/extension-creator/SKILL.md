---
name: extension-creator
description: Write and maintain pi extensions that give PI 浏览器's local agent new callable tools. Use when a capability should become a new tool with structured input (保存为工具, 保存为扩展, save as a tool/extension), or when improving or fixing a saved extension.
---

# Extension Creator

How to write a pi extension that registers a new tool for this app's local agent.

## Skill or extension?

- A **skill** (see the skill-creator skill) is guidance the agent reads on demand — the right choice for procedures, site playbooks and formats.
- An **extension** is code that registers a **new tool** with structured parameters — the right choice when the capability is a callable action the model should invoke as a tool (convert, validate, query, generate with a fixed input contract).

If guidance alone is enough, write a skill instead. Extensions exist only for genuinely new callable tools.

## Where extensions live and when they load

The system prompt names this app's extensions directory. Write the extension to `<extensions directory>/<name>/index.ts` with the `write` tool (absolute paths are fine; it creates parent directories).

Extensions load when a **new local conversation starts** — the conversation you are in keeps its current tools, and chat mode loads none. A broken extension does not break the session: it only logs a load error and its tools stay missing; fix the file and it loads in the next conversation. To remove an extension, delete its directory.

Show the user the complete source in your reply and write only after they agree.

## Anatomy of an extension

An extension is one ESM module whose default export receives `pi` and registers what it contributes. For a saved capability that is exactly one `pi.registerTool`:

```js
export default function (pi) {
  pi.registerTool({
    name: "cny-amount-words",
    label: "CNY amount in words",
    description: "Convert an amount in yuan to Chinese capital numerals (大写金额). Use when the user asks for 大写金额 or a formal Chinese amount.",
    parameters: {
      type: "object",
      properties: { amount: { type: "number", description: "Amount in yuan, e.g. 1234.56" } },
      required: ["amount"],
    },
    async execute(_toolCallId, params) {
      if (!Number.isFinite(params.amount)) throw new Error(`amount must be a finite number: ${params.amount}`);
      const words = toWords(params.amount); // helper defined in this module
      return { content: [{ type: "text", text: words }], details: {} };
    },
  });
}
```

The rules that matter:

- **One file, one default export.** The module runs once at load; register tools there and nowhere else.
- **`name` is the tool name** the model calls — lowercase and unique across every installed extension and built-in tool. Check the existing tool names before choosing one.
- **`description` is the trigger.** It is the only thing the model sees when deciding to call the tool; say what it does and when to use it, in the user's words.
- **`parameters` is a JSON schema** the model fills in. Keep it small — every field is prompt surface.
- **`execute(toolCallId, params)` returns the tool result** `{ content: [{ type: "text", text }], details: {} }`. Throw an `Error` with a helpful message for bad input — the message reaches the model. `execute` may be async.
- **Do the work in `execute`, not at module load.** A top-level throw marks the whole extension broken.

`pi.registerTool` is the only API a saved capability needs. Richer extension surfaces (event subscriptions, renderers, commands) exist in pi, but they go beyond consolidating a repeated procedure.

## Writing and testing

1. Extract the logic from the conversation (or write it fresh) and confirm the input contract with the user: what parameters, what result.
2. Show the complete source; write it after the user agrees.
3. Test in a **new local conversation**: ask for the tool by its job and check that it triggers with the right arguments. If the tool does not appear, the extension failed to load — reread the file for syntax or shape errors and fix them.
4. To update, tell the user what changes, rewrite the same file, and test again in another new conversation.
