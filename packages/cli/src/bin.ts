// Process entry for pibrowser-cli: reads argv and stdio, runs cliMain, and exits with its code.
// Both packages/cli/bin/pibrowser-cli.mjs (development) and the app's bundled out/cli copy use it.

import { cliMain, defaultUserData } from "./index.js";

process.exit(await cliMain(process.argv.slice(2), {
  userData: process.env.PI_BROWSER_USER_DATA ?? defaultUserData(),
  stdin: process.stdin,
  stdout: process.stdout,
  stderr: process.stderr,
}));
