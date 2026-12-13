// Reads the keychain item Chrome encrypts cookies with on macOS. The value only ever lives in the
// main process's memory: it is not logged, not persisted and not sent to the renderer.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { deriveChromeCookieKey as deriveKey } from "./chrome-import";

const execFileAsync = promisify(execFile);

/**
 * The AES key for Chrome's cookie values, or null when this is not macOS. Reading the keychain item
 * makes macOS ask the user once for their login password; declining fails with a message saying so.
 */
export async function readChromeCookieKey(): Promise<Buffer | null> {
  // Verification scripts name a key so they never read the user's keychain.
  const override = process.env.PI_BROWSER_CHROME_COOKIE_KEY;
  if (override) {
    const key = Buffer.from(override, "hex");
    if (key.length !== 16) throw new Error("PI_BROWSER_CHROME_COOKIE_KEY must be 32 hex characters");
    return key;
  }
  if (process.platform !== "darwin") return null;
  try {
    const { stdout } = await execFileAsync("/usr/bin/security", ["find-generic-password", "-wa", "Chrome", "-s", "Chrome Safe Storage"], { timeout: 120_000 });
    const password = stdout.replace(/\r?\n$/, "");
    if (!password) throw new Error("empty");
    return deriveKey(password);
  } catch (error) {
    const timedOut = typeof error === "object" && error !== null && "killed" in error && error.killed === true;
    throw new Error(timedOut ? "等待钥匙串授权超时，未导入登录状态" : "未获得钥匙串授权，无法导入登录状态");
  }
}
