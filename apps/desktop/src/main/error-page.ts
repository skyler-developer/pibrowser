import type { NavigationError } from "../shared/ipc";

const NET_ERRORS: Record<number, string> = {
  [-100]: "连接已关闭。请检查网络后重试。",
  [-102]: "服务器拒绝了连接。",
  [-105]: "找不到此网站的服务器地址。",
  [-106]: "网络连接已断开。",
  [-118]: "服务器响应时间过长。",
  [-202]: "此网站的安全证书无效，无法建立连接。",
};

/** Chromium lets the user bypass these certificate errors (a remembered exception, ADR 0036);
 * pinning/HSTS-class failures stay hard errors and the error surface hides 仍要访问 for them. */
const BYPASSABLE_CERT_ERRORS = new Set([
  "ERR_CERT_AUTHORITY_INVALID",
  "ERR_CERT_COMMON_NAME_INVALID",
  "ERR_CERT_DATE_INVALID",
  "ERR_CERT_INVALID",
  "ERR_CERT_WEAK_SIGNATURE_ALGORITHM",
]);

/** Keep the error separate from the URL so Chromium owns the real navigation and its history. */
export function describeNavigationError(code: number, description: string, url: string): NavigationError {
  return {
    url,
    detail: NET_ERRORS[code] ?? "页面未能加载。请检查网址或网络连接。",
    code: description || `错误 ${code}`,
    certificate: BYPASSABLE_CERT_ERRORS.has(description) || undefined,
  };
}
