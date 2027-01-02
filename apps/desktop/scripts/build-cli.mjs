// Bundles pibrowser-cli and its skill package into out/ so the app can install a self-contained
// launcher in ~/.local/bin/pibrowser-cli (ADR 0028) and run it with Electron in Node mode.
// The bundle sits at out/cli/pibrowser-cli.js; the skill is its sibling at out/skill, which is
// where `pibrowser-cli skill install` looks (`../skill` relative to the entry module).

import { cpSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(desktop, "../..");
const cliOut = join(desktop, "out", "cli");
const skillOut = join(desktop, "out", "skill");
const { version } = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));

rmSync(cliOut, { recursive: true, force: true });
rmSync(skillOut, { recursive: true, force: true });

await build({
  configFile: false,
  logLevel: "warn",
  root: repo,
  ssr: { noExternal: true },
  // The MCP server reports the app release; replacing the identifier keeps source tests at 0.0.0.
  define: { __PI_BROWSER_VERSION__: JSON.stringify(version) },
  build: {
    ssr: join(repo, "packages", "cli", "src", "bin.ts"),
    outDir: cliOut,
    emptyOutDir: true,
    target: "node22",
    minify: false,
    rollupOptions: { output: { format: "es", entryFileNames: "pibrowser-cli.js" } },
  },
});

await import("./build-cli-pipe.mjs");
cpSync(join(repo, "packages", "cli", "skill"), skillOut, { recursive: true });
console.log("bundled out/cli/pibrowser-cli.js and out/skill");
