// What the permission prompt says and shows for each kind (E4). Chrome's prompt is the reference: a chip in the
// omnibox asks a short question, the bubble under it names the site and lists what it wants, and the chip
// confirms the decision afterwards. Chrome's camera and microphone lines are plural, and its Chinese copy is
// taken from its zh-CN strings.

import { t } from "./ui-text";
import type { PermissionDecision, PermissionKind } from "../../shared/ipc";

/** Whether the request offers a one-time grant. Chrome offers it for location, camera and microphone only. */
export function isOneTimeGrant(kinds: readonly PermissionKind[]): boolean {
  return kinds.some((kind) => kind === "geolocation" || kind === "camera" || kind === "microphone");
}

/** The kind whose icon and question the chip shows: the first one asked for. */
export function primaryKind(kinds: readonly PermissionKind[]): PermissionKind {
  return kinds[0] ?? "other";
}

/** The chip's short question while the request waits, in Chrome's wording. */
export function chipText(kinds: readonly PermissionKind[], permission: string): string {
  if (kinds.includes("camera") && kinds.includes("microphone")) return t("使用摄像头和麦克风？", "Use camera & microphone?");
  return kindQuestion(kinds[0] ?? "other", permission);
}

function kindQuestion(kind: PermissionKind, permission: string): string {
  switch (kind) {
    case "geolocation": return t("允许使用位置信息？", "Use your location?");
    case "camera": return t("使用摄像头？", "Use camera?");
    case "microphone": return t("使用麦克风？", "Use microphone?");
    case "notifications": return t("接收通知？", "Get notifications?");
    case "clipboard-read": return t("分享剪贴板？", "Share clipboard?");
    case "midi": return t("控制 MIDI 设备以及为其重新编程？", "Control & reprogram MIDI devices?");
    default:
      if (permission === "pointerLock") return t("锁定您的鼠标？", "Lock your mouse?");
      if (permission === "keyboardLock") return t("允许覆盖键盘？", "Allow keyboard override?");
      if (permission === "idle-detection") return t("了解您的设备使用情况？", "Know your device use?");
      if (permission === "local-network" || permission === "local-network-access") return t("访问本地网络？", "Access local network?");
      return t("允许此页面请求的权限？", "Allow this page's request?");
  }
}

/** One bubble line per kind, in Chrome's wording. */
export function permissionLine(kind: PermissionKind, permission: string): string {
  switch (kind) {
    case "geolocation": return t("使用位置信息", "Know your location");
    case "camera": return t("使用您的摄像头", "Use your cameras");
    case "microphone": return t("使用您的麦克风", "Use your microphones");
    case "notifications": return t("显示通知", "Show notifications");
    case "clipboard-read": return t("查看复制到剪贴板的文字和图片", "See text and images copied to the clipboard");
    case "midi": return t("控制 MIDI 设备以及为其重新编程", "Control and reprogram your MIDI devices");
    default:
      if (permission === "pointerLock") return t("锁定并使用您的鼠标", "Lock and use your mouse");
      if (permission === "keyboardLock") return t("覆盖键盘上的某些按键（如 Esc）", "Override some keys on your keyboard, like Esc");
      if (permission === "idle-detection") return t("了解您何时在积极使用此设备", "Know when you're actively using this device");
      if (permission === "local-network" || permission === "local-network-access") return t("访问本地网络中的其他设备", "Access other devices on your local network");
      if (permission === "loopback-network") return t("访问此设备上的其他应用和服务", "Access other apps and services on this device");
      if (permission === "window-management") return t("管理您所有显示屏上的窗口", "Manage windows on all your displays");
      if (permission === "sensors") return t("使用您的运动和光传感器", "Use your motion and light sensors");
      if (permission === "local-fonts") return t("使用您计算机上的字体", "Use the fonts on your computer");
      if (permission === "storage-access") return t("使用其 Cookie 和站点数据", "Access cookies and site data");
      return t("使用此页面请求的权限", "Use the permission this page asked for");
  }
}

/** What the chip says for Chrome's four seconds after a decision. */
export function confirmationText(decision: PermissionDecision): string {
  if (decision === "allow-once") return t("这次已允许", "Allowed this time");
  if (decision === "allow-always") return t("已允许", "Allowed");
  return t("不允许", "Not allowed");
}

/** Chrome's icon for a kind, drawn like the shell's other toolbar icons. */
export function PermissionIcon({ kind, size = 16 }: { kind: PermissionKind; size?: number }) {
  const paths: Record<PermissionKind, React.ReactNode> = {
    geolocation: <><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" /><circle cx="12" cy="10" r="3" /></>,
    camera: <><path d="m22 8-6 4 6 4V8Z" /><rect width="14" height="12" x="2" y="6" rx="2" ry="2" /></>,
    microphone: <><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" /><path d="M19 10v2a7 7 0 0 1-14 0v-2" /><path d="M12 19v3" /></>,
    notifications: <><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" /></>,
    "clipboard-read": <><rect width="8" height="4" x="8" y="2" rx="1" ry="1" /><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" /></>,
    midi: <><path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" /></>,
    other: <><path d="m12 3 8 3v6c0 4-4 7-8 9-4-2-8-5-8-9V6Z" /><path d="M12 8v5m0 3h.01" /></>,
  };
  return <svg className="toolbar-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{paths[kind]}</svg>;
}
