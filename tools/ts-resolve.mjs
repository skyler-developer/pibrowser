// Resolution hook for plain-Node tests that import agent-core/desktop TS sources directly: retries a
// relative import the way the TypeScript build does — extensionless gets a .ts suffix, a .js
// specifier maps to its .ts source, a `?raw` import reads the file as text. Workspace package names
// resolve to their src entry (they have no built dist in the test tree). Main-process modules that
// import electron at runtime get a stub with the locale, so tests can reach the logic around it.
// Loaded via module.register() from the tools tests; not part of app code.

import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

const WORKSPACE_PREFIX = "@pibrowser/agent-core/src/";
const ELECTRON_STUB = "pibrowser-test:electron";
const RAW_SUFFIX = "?raw";
const typescript = process.env.PI_BROWSER_TEST_REAL_ELECTRON === "1"
  ? createRequire(new URL("../package.json", import.meta.url))("typescript") : null;

export async function resolve(specifier, context, next) {
  if (specifier === "electron") return process.env.PI_BROWSER_TEST_REAL_ELECTRON === "1" ? next(specifier, context) : { url: ELECTRON_STUB, shortCircuit: true };
  if (specifier.startsWith(".") && specifier.endsWith(RAW_SUFFIX)) {
    const file = new URL(specifier.slice(0, -RAW_SUFFIX.length), context.parentURL);
    return { url: file.href + RAW_SUFFIX, shortCircuit: true };
  }
  if (specifier === "@pibrowser/agent-core/cli") {
    const source = new URL("../packages/agent-core/src/cli-protocol.ts", import.meta.url).href;
    return await next(source, context);
  }
  if (specifier === "@pibrowser/external-agent" || specifier === "@pibrowser/external-agent/") {
    const source = new URL("../packages/external-agent/src/index.ts", import.meta.url).href;
    return await next(source, context);
  }
  if (specifier.startsWith(WORKSPACE_PREFIX) && specifier.endsWith(".js")) {
    const source = new URL(`../packages/agent-core/src/${specifier.slice(WORKSPACE_PREFIX.length).replace(/\.js$/u, ".ts")}`, import.meta.url).href;
    return await next(source, context);
  }
  try {
    return await next(specifier, context);
  } catch (error) {
    if (error?.code !== "ERR_MODULE_NOT_FOUND" && error?.code !== "ERR_UNSUPPORTED_DIR_IMPORT") throw error;
    if (!specifier.startsWith(".")) throw error;
    if (/\.js$/.test(specifier)) return await next(specifier.replace(/\.js$/u, ".ts"), context);
    if (!/\.[cm]?[jt]s$/.test(specifier)) {
      try {
        return await next(`${specifier}.ts`, context);
      } catch (error) {
        // Only a failed resolution falls through to the directory's index; a real error inside
        // the module must still fail the test.
        if (error?.code !== "ERR_MODULE_NOT_FOUND" && error?.code !== "ERR_UNSUPPORTED_DIR_IMPORT") throw error;
        // A directory that holds the module: its index, the way the bundler resolves it.
        return await next(`${specifier}/index.ts`, context);
      }
    }
    throw error;
  }
}

export async function load(url, context, next) {
  if (url === ELECTRON_STUB) {
    return { format: "module", source: 'export const app = { getLocale: () => "zh-CN" };\nexport const dialog = {};\n', shortCircuit: true };
  }
  if (url.endsWith(RAW_SUFFIX)) {
    const text = await readFile(new URL(url.slice(0, -RAW_SUFFIX.length)), "utf8");
    return { format: "module", source: `export default ${JSON.stringify(text)};`, shortCircuit: true };
  }
  if (typescript && url.endsWith(".ts")) {
    const source = await readFile(new URL(url), "utf8");
    return { format: "module", source: typescript.transpileModule(source, { compilerOptions: { target: typescript.ScriptTarget.ES2023, module: typescript.ModuleKind.ESNext } }).outputText, shortCircuit: true };
  }
  return next(url, context);
}
