import { t } from "./ui-text";
// Stand-in traffic lights for native macOS fullscreen. The system hides the real buttons there
// (and reveals them only with the menu bar), so the strip draws its own set in the clearance it
// already reserves for the native buttons; each one drives the window through the main process.
const GLYPHS = {
  close: "M3.5 3.5l5 5m0-5-5 5",
  minimize: "M2.5 6h7",
  toggleFullScreen: "M3.5 6.5V4.5a1 1 0 0 1 1-1h2M6.5 9.5h2a1 1 0 0 0 1-1v-2",
} as const;

const LIGHTS = [
  { action: "close", label: t("关闭窗口", "Close window") },
  { action: "minimize", label: t("最小化", "Minimize") },
  { action: "toggleFullScreen", label: t("退出全屏", "Exit full screen") },
] as const;

export function TrafficLights() {
  return (
    <div className="window-lights" role="group" aria-label={t("窗口控制", "Window controls")}>
      {LIGHTS.map(({ action, label }) => (
        <button key={action} type="button" className={`light ${action}`} aria-label={label} title={label}
          onClick={() => void window.piBrowser.shell.performWindowControl(action)}>
          <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d={GLYPHS[action]} />
          </svg>
        </button>
      ))}
    </div>
  );
}
