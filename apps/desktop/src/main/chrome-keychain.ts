// Reads the key Chrome encrypts its cookie values with: on macOS the keychain item "Chrome Safe
// Storage", on Windows the legacy DPAPI-protected key in <userDataDir>/Local State. The key only
// ever lives in the main process's memory: it is not logged, not persisted and not sent to the renderer.
//
// Chrome 127+ on Windows normally encrypts cookies with App-Bound Encryption (v20): that key is
// wrapped for Chrome's elevation service and path-validated to the Chrome installation, so this
// reader does not try to open it. `readChromeCookies` counts those cookies separately.

import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { deriveChromeCookieKey as deriveKey, type ChromeCookieCipher } from "./chrome-import";

const execFileAsync = promisify(execFile);

/** PowerShell that unwraps one base64 DPAPI blob (current user) from stdin and prints base64 plaintext. */
const DPAPI_UNPROTECT = [
  "$ErrorActionPreference = 'Stop'",
  "Add-Type -AssemblyName System.Security",
  "$in = [Console]::In.ReadToEnd().Trim()",
  "try {",
  "  $blob = [Convert]::FromBase64String($in)",
  "  $plain = [System.Security.Cryptography.ProtectedData]::Unprotect($blob, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)",
  "  [Console]::Out.Write([Convert]::ToBase64String($plain))",
  "} catch {",
  "  [Console]::Error.Write($_.Exception.Message)",
  "  exit 2",
  "}",
].join("\n");

/** A verification key given as hex: 32 chars is macOS AES-128, 64 chars is Windows AES-256. */
function decodeHexKey(hex: string): ChromeCookieCipher {
  const key = Buffer.from(hex, "hex");
  if (key.length === 16) return { scheme: "darwin-cbc", key };
  if (key.length === 32) return { scheme: "windows-gcm", key };
  throw new Error("PI_BROWSER_CHROME_COOKIE_KEY must be 32 or 64 hex characters");
}

/** Unprotects a DPAPI blob for the current Windows user through PowerShell's ProtectedData. */
function unprotectWithDpapi(blob: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const encoded = Buffer.from(DPAPI_UNPROTECT, "utf16le").toString("base64");
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("Windows DPAPI 解密超时"));
    }, 30_000);
    child.stdout.on("data", (chunk: Buffer) => { out += chunk.toString("utf8"); });
    // Drain stderr so PowerShell can never block on a full pipe; its text is not user-facing.
    child.stderr.resume();
    // If PowerShell exits before reading stdin, the write must not surface as an unhandled EPIPE.
    child.stdin.on("error", () => undefined);
    child.on("error", () => {
      clearTimeout(timer);
      reject(new Error("无法启动 Windows DPAPI 解密"));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error("无法通过 Windows DPAPI 解密 Chrome 的 Cookie 密钥"));
        return;
      }
      const plain = Buffer.from(out.trim(), "base64");
      if (plain.length === 0) reject(new Error("Windows DPAPI 返回了空的 Chrome Cookie 密钥"));
      else resolve(plain);
    });
    child.stdin.end(blob.toString("base64"));
  });
}

/** The legacy Windows cookie key (AES-256-GCM for `v10` cookies) from Chrome's Local State. */
async function readWindowsCookieKey(userDataDir: string): Promise<ChromeCookieCipher | null> {
  const path = join(userDataDir, "Local State");
  if (!existsSync(path)) return null;
  let encoded: unknown;
  try {
    encoded = (JSON.parse(readFileSync(path, "utf8")) as { os_crypt?: { encrypted_key?: unknown } }).os_crypt?.encrypted_key;
  } catch {
    throw new Error("无法读取 Chrome 的 Local State，登录状态未导入");
  }
  if (typeof encoded !== "string" || !encoded) return null;
  const wrapped = Buffer.from(encoded, "base64");
  // Chrome prefixes the DPAPI blob with the ASCII magic "DPAPI".
  if (wrapped.subarray(0, 5).toString("latin1") !== "DPAPI") throw new Error("Chrome 的 Cookie 密钥格式无法识别");
  const key = await unprotectWithDpapi(wrapped.subarray(5));
  if (key.length !== 32) throw new Error("Chrome 的 Cookie 密钥长度无效");
  return { scheme: "windows-gcm", key };
}

/**
 * The key material for Chrome's cookie values, or null when this platform has no supported reader.
 * Reading the macOS keychain asks the user once; reading Windows Local State asks no prompt because
 * DPAPI is bound to the current user's logon. Verification scripts name a hex key so they never
 * touch the user's keychain or DPAPI store.
 */
export async function readChromeCookieKey(userDataDir?: string): Promise<ChromeCookieCipher | null> {
  const override = process.env.PI_BROWSER_CHROME_COOKIE_KEY;
  if (override) return decodeHexKey(override);
  if (process.platform === "win32") return userDataDir ? readWindowsCookieKey(userDataDir) : null;
  if (process.platform !== "darwin") return null;
  try {
    const { stdout } = await execFileAsync("/usr/bin/security", ["find-generic-password", "-wa", "Chrome", "-s", "Chrome Safe Storage"], { timeout: 120_000 });
    const password = stdout.replace(/\r?\n$/, "");
    if (!password) throw new Error("empty");
    return { scheme: "darwin-cbc", key: deriveKey(password) };
  } catch (error) {
    const timedOut = typeof error === "object" && error !== null && "killed" in error && error.killed === true;
    throw new Error(timedOut ? "等待钥匙串授权超时，未导入登录状态" : "未获得钥匙串授权，无法导入登录状态");
  }
}
