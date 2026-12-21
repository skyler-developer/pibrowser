#!/usr/bin/env node
// pibrowser-cli development launcher. Runs the built package (dist/bin.js); the app bundles the
// same entry into out/cli and installs a launcher in ~/.local/bin pointing at it (ADR 0028).
import "../dist/bin.js";
