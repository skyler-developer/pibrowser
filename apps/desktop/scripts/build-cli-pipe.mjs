// Uses the .NET Framework compiler supplied with x64 Windows. Never compile on app startup.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform === "win32") {
  // A running dev or verification instance locks its executable on Windows.
  const dir = process.argv.includes("--test") ? "../out/test-cli/" : "../out/cli/";
  const out = fileURLToPath(new URL(dir, import.meta.url));
  mkdirSync(out, { recursive: true });
  const csc = join(process.env.SystemRoot, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
  execFileSync(csc, ["/nologo", "/optimize+", "/platform:x64", "/target:exe", "/out:" + join(out, "local-cli-pipe.exe"),
    fileURLToPath(new URL("../src/main/LocalCliPipe.cs", import.meta.url))], { windowsHide: true, stdio: "inherit" });
}
