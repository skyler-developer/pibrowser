#!/usr/bin/env node
// pibrowser-cli launcher. Runs from the built package (dist/); the bin is what the app installs
// to ~/.local/bin (ADR 0028).
import { cliMain, defaultUserData } from "../dist/index.js";

process.exit(await cliMain(process.argv.slice(2), {
  userData: process.env.PI_BROWSER_USER_DATA ?? defaultUserData(),
  stdin: process.stdin,
  stdout: process.stdout,
  stderr: process.stderr,
}));
