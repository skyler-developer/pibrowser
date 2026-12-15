// Resolution hook for plain-Node tests that import agent-core/desktop TS sources directly: retries a
// relative import the way the TypeScript build does — extensionless gets a .ts suffix, a .js
// specifier maps to its .ts source. Workspace package names resolve to their src entry (they have
// no built dist in the test tree). Loaded via module.register() from the tools tests; not part of
// app code.

const WORKSPACE_PREFIX = "@pibrowser/agent-core/src/";

export async function resolve(specifier, context, next) {
  if (specifier === "@pibrowser/agent-core/cli") {
    const source = new URL("../packages/agent-core/src/cli-protocol.ts", import.meta.url).href;
    return await next(source, context);
  }
  if (specifier.startsWith(WORKSPACE_PREFIX) && specifier.endsWith(".js")) {
    const source = new URL(`../packages/agent-core/src/${specifier.slice(WORKSPACE_PREFIX.length).replace(/\.js$/u, ".ts")}`, import.meta.url).href;
    return await next(source, context);
  }
  try {
    return await next(specifier, context);
  } catch (error) {
    if (error?.code !== "ERR_MODULE_NOT_FOUND" || !specifier.startsWith(".")) throw error;
    if (/\.js$/.test(specifier)) return await next(specifier.replace(/\.js$/u, ".ts"), context);
    if (!/\.[cm]?[jt]s$/.test(specifier)) return await next(`${specifier}.ts`, context);
    throw error;
  }
}
