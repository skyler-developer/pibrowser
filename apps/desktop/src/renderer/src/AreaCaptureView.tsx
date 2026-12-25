import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { MAX_PROMPT_IMAGE_BYTES, type AreaCaptureApi } from "../../shared/ipc";
import { PanelIcon, type PanelIconName } from "./PanelIcon";
import { t } from "./ui-text";

type Point = { x: number; y: number };
type Rect = Point & { width: number; height: number };
const EDGES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;
type Edge = typeof EDGES[number];
const MARKUP_TOOLS = {
  rectangle: [t("矩形", "Rectangle"), "rectangle"],
  ellipse: [t("椭圆", "Ellipse"), "ellipse"],
  arrow: [t("箭头", "Arrow"), "arrow"],
  line: [t("直线", "Line"), "line"],
  pen: [t("画笔", "Pen"), "edit"],
  mosaic: [t("马赛克", "Mosaic"), "mosaic"],
  text: [t("文字", "Text"), "text"],
} satisfies Record<string, [string, PanelIconName]>;
type Tool = keyof typeof MARKUP_TOOLS;
type Ink = { color: string; width: number };
type ShapeMark = Ink & { tool: "rectangle" | "ellipse" | "arrow" | "line" | "mosaic"; from: Point; to: Point };
type PenMark = Ink & { tool: "pen"; points: Point[] };
type TextMark = Ink & { tool: "text"; at: Point; value: string };
type Mark = ShapeMark | PenMark | TextMark;
type Gesture = { pointerId: number; start: Point } & (
  | { kind: "select"; previous: Rect | null }
  | { kind: "move"; area: Rect }
  | { kind: "resize"; area: Rect; edge: Edge }
  | { kind: "draw"; mark: ShapeMark | PenMark }
);
const COLORS = [
  ["#f34d4d", t("红色", "Red")], ["#ff9829", t("橙色", "Orange")], ["#ffdb45", t("黄色", "Yellow")], ["#5ad354", t("绿色", "Green")],
  ["#53a3ff", t("蓝色", "Blue")], ["#b981ff", t("紫色", "Purple")], ["#ffffff", t("白色", "White")], ["#202020", t("黑色", "Black")],
] as const;
const STROKES = [[2, t("细", "Thin")], [4, t("中", "Medium")], [6, t("粗", "Thick")]] as const;
const MIN_EDGE = 3;

function ToolButton({ label, icon, onClick, className, disabled, pressed, tooltip = false }: {
  label: string; icon: PanelIconName; onClick: () => void; className?: string; disabled?: boolean; pressed?: boolean; tooltip?: boolean;
}) {
  return <button type="button" className={className} aria-label={label} title={tooltip ? label : undefined} aria-pressed={pressed} disabled={disabled} onClick={onClick}>
    <PanelIcon name={icon} />
  </button>;
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

function between(from: Point, to: Point): Rect {
  return { x: Math.min(from.x, to.x), y: Math.min(from.y, to.y), width: Math.abs(to.x - from.x), height: Math.abs(to.y - from.y) };
}

function inside(area: Rect, point: Point): boolean {
  return point.x >= area.x && point.x <= area.x + area.width && point.y >= area.y && point.y <= area.y + area.height;
}

function resize(area: Rect, edge: Edge, delta: Point): Rect {
  const right = area.x + area.width;
  const bottom = area.y + area.height;
  const x = edge.includes("w") ? clamp(area.x + delta.x, 0, right - MIN_EDGE) : area.x;
  const y = edge.includes("n") ? clamp(area.y + delta.y, 0, bottom - MIN_EDGE) : area.y;
  return {
    x, y,
    width: (edge.includes("e") ? clamp(right + delta.x, x + MIN_EDGE, innerWidth) : right) - x,
    height: (edge.includes("s") ? clamp(bottom + delta.y, y + MIN_EDGE, innerHeight) : bottom) - y,
  };
}

function move(area: Rect, delta: Point): Rect {
  return { ...area, x: clamp(area.x + delta.x, 0, innerWidth - area.width), y: clamp(area.y + delta.y, 0, innerHeight - area.height) };
}

function moveMarks(marks: readonly Mark[], from: Rect, to: Rect): Mark[] {
  const shift = (point: Point) => ({ x: point.x + to.x - from.x, y: point.y + to.y - from.y });
  return marks.map((mark) => {
    if (mark.tool === "pen") return { ...mark, points: mark.points.map(shift) };
    if (mark.tool === "text") return { ...mark, at: shift(mark.at) };
    return { ...mark, from: shift(mark.from), to: shift(mark.to) };
  });
}

function snappedLine(from: Point, to: Point): Point {
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  const angle = Math.round(Math.atan2(to.y - from.y, to.x - from.x) / (Math.PI / 4)) * Math.PI / 4;
  return { x: from.x + Math.cos(angle) * length, y: from.y + Math.sin(angle) * length };
}

const scaleOf = (frame: HTMLImageElement) => ({ x: frame.naturalWidth / innerWidth, y: frame.naturalHeight / innerHeight });

function pixelBounds(frame: HTMLImageElement, area: Rect): Rect {
  const scale = scaleOf(frame);
  const x = Math.round(area.x * scale.x);
  const y = Math.round(area.y * scale.y);
  return { x, y, width: Math.round((area.x + area.width) * scale.x) - x, height: Math.round((area.y + area.height) * scale.y) - y };
}

const textSize = (ink: Ink) => 16 + ink.width * 2;

function drawText(ctx: CanvasRenderingContext2D, mark: TextMark, available: number) {
  const size = textSize(mark);
  ctx.font = size + "px system-ui";
  ctx.textBaseline = "top";
  let y = mark.at.y;
  for (const paragraph of mark.value.split("\n")) {
    let line = "";
    for (const char of paragraph) {
      if (line && ctx.measureText(line + char).width > available) {
        ctx.fillText(line, mark.at.x, y);
        y += size * 1.25;
        line = "";
      }
      line += char;
    }
    ctx.fillText(line, mark.at.x, y);
    y += size * 1.25;
  }
}

function drawMark(ctx: CanvasRenderingContext2D, frame: HTMLImageElement, area: Rect, mark: Mark) {
  ctx.lineWidth = mark.width;
  ctx.lineCap = ctx.lineJoin = "round";
  ctx.fillStyle = ctx.strokeStyle = mark.color;
  ctx.beginPath();
  if (mark.tool === "text") {
    drawText(ctx, mark, area.x + area.width - mark.at.x);
    return;
  }
  if (mark.tool === "pen") {
    const [first, ...rest] = mark.points;
    if (!first) return;
    if (!rest.length) {
      ctx.arc(first.x, first.y, mark.width / 2, 0, Math.PI * 2);
      ctx.fill();
      return;
    }
    ctx.moveTo(first.x, first.y);
    for (const point of rest) ctx.lineTo(point.x, point.y);
    ctx.stroke();
    return;
  }
  const { from, to } = mark;
  const rect = between(from, to);
  switch (mark.tool) {
    case "rectangle":
      ctx.rect(rect.x, rect.y, rect.width, rect.height);
      break;
    case "ellipse":
      ctx.ellipse(rect.x + rect.width / 2, rect.y + rect.height / 2, rect.width / 2, rect.height / 2, 0, 0, Math.PI * 2);
      break;
    case "line": case "arrow": {
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
      if (mark.tool === "arrow") {
        const angle = Math.atan2(to.y - from.y, to.x - from.x);
        const head = Math.min(8 + mark.width * 2, Math.hypot(to.x - from.x, to.y - from.y) / 2);
        ctx.moveTo(to.x - head * Math.cos(angle - Math.PI / 6), to.y - head * Math.sin(angle - Math.PI / 6));
        ctx.lineTo(to.x, to.y);
        ctx.lineTo(to.x - head * Math.cos(angle + Math.PI / 6), to.y - head * Math.sin(angle + Math.PI / 6));
      }
      break;
    }
    case "mosaic": {
      if (rect.width < 1 || rect.height < 1) return;
      const pixels = pixelBounds(frame, rect);
      if (!pixels.width || !pixels.height) return;
      const sample = document.createElement("canvas");
      const block = mark.width * 3;
      sample.width = Math.max(1, Math.floor(rect.width / block));
      sample.height = Math.max(1, Math.floor(rect.height / block));
      sample.getContext("2d")?.drawImage(frame, pixels.x, pixels.y, pixels.width, pixels.height, 0, 0, sample.width, sample.height);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(sample, rect.x, rect.y, rect.width, rect.height);
      ctx.imageSmoothingEnabled = true;
      return;
    }
  }
  ctx.stroke();
}

/** The selection uses logical screen points. The canvas keeps the captured pixel density. */
function paint(canvas: HTMLCanvasElement, frame: HTMLImageElement, area: Rect, marks: readonly Mark[]) {
  const pixels = pixelBounds(frame, area);
  if (canvas.width !== pixels.width) canvas.width = pixels.width;
  if (canvas.height !== pixels.height) canvas.height = pixels.height;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) return;
  ctx.resetTransform();
  ctx.drawImage(frame, pixels.x, pixels.y, pixels.width, pixels.height, 0, 0, pixels.width, pixels.height);
  const scale = scaleOf(frame);
  ctx.setTransform(scale.x, 0, 0, scale.y, -pixels.x, -pixels.y);
  for (const mark of marks) drawMark(ctx, frame, area, mark);
}

function Magnifier({ frame, at, colorRef }: { frame: HTMLImageElement; at: Point; colorRef: { current: string } }) {
  const lens = useRef<HTMLCanvasElement>(null);
  const label = useRef<HTMLSpanElement>(null);
  const scale = scaleOf(frame);
  const x = clamp(Math.floor(at.x * scale.x), 0, frame.naturalWidth - 1);
  const y = clamp(Math.floor(at.y * scale.y), 0, frame.naturalHeight - 1);
  useLayoutEffect(() => {
    const ctx = lens.current?.getContext("2d", { alpha: false, willReadFrequently: true });
    if (!ctx) return;
    ctx.clearRect(0, 0, 130, 112);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(frame, x - 7, y - 6, 15, 13, 0, 0, 130, 112);
    const rgb = ctx.getImageData(65, 56, 1, 1).data;
    const hex = "#" + Array.from(rgb.slice(0, 3), (c) => c.toString(16).padStart(2, "0")).join("");
    colorRef.current = hex;
    if (label.current) label.current.textContent = hex;
  }, [x, y, frame, colorRef]);
  return <div className="capture-magnifier" aria-hidden="true" style={{
    left: at.x + 144 < innerWidth ? at.x + 14 : Math.max(0, at.x - 144),
    top: at.y + 222 < innerHeight ? at.y + 14 : Math.max(0, at.y - 222),
  }}>
    <canvas ref={lens} width={130} height={112} />
    <span className="capture-magnifier-cross" />
    <div className="capture-magnifier-info">
      <span>{t("坐标", "Position")}</span><span>{x}, {y}</span>
      <span>{t("色值", "Color")}</span><span ref={label} />
      <small>{t("按", "Press")} {navigator.platform.includes("Mac") ? "⌘" : "Ctrl"}+C {t("复制色值", "to copy color")}</small>
    </div>
  </div>;
}

export function AreaCaptureView({ api }: { api: AreaCaptureApi }) {
  const [snapshot, setSnapshot] = useState<Awaited<ReturnType<AreaCaptureApi["snapshot"]>>>(null);
  const [frame, setFrame] = useState<HTMLImageElement | null>(null);
  const [hover, setHover] = useState<Point | null>(null);
  const [area, setArea] = useState<Rect | null>(null);
  const [drag, setDrag] = useState<Gesture | null>(null);
  const [tool, setTool] = useState<Tool | null>(null);
  const [ink, setInk] = useState<Ink>({ color: COLORS[0][0], width: STROKES[1][0] });
  const [marks, setMarks] = useState<Mark[]>([]);
  const [pendingMark, setPendingMark] = useState<ShapeMark | PenMark | null>(null);
  const [textDraft, setTextDraft] = useState<TextMark | null>(null);
  const [error, setError] = useState("");
  const [waiting, setWaiting] = useState(false);
  const completing = useRef(false);
  const gesture = useRef<Gesture | null>(null);
  const surface = useRef<HTMLDivElement>(null);
  const preview = useRef<HTMLCanvasElement>(null);
  const magnifierColor = useRef("");
  const toolbar = useRef<HTMLDivElement>(null);
  const [toolbarSize, setToolbarSize] = useState({ width: 0, height: 48 });

  useEffect(() => {
    let current = true;
    void api.snapshot().then((next) => { if (current) setSnapshot(next); }).catch(() => api.cancel());
    return () => { current = false; };
  }, [api]);

  useLayoutEffect(() => {
    if (!frame) return;
    surface.current?.focus();
    api.ready();
  }, [frame, api]);

  const showTools = area !== null && area.width >= MIN_EDGE && area.height >= MIN_EDGE && !drag;
  useLayoutEffect(() => {
    const bar = toolbar.current;
    if (!showTools || !bar) return;
    const measure = () => setToolbarSize({ width: bar.offsetWidth, height: bar.offsetHeight });
    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(bar);
    return () => observer.disconnect();
  }, [showTools]);

  useLayoutEffect(() => {
    if (!frame || !area || area.width < MIN_EDGE || area.height < MIN_EDGE || !preview.current) return;
    const visible = drag?.kind === "move" ? moveMarks(marks, drag.area, area) : marks;
    paint(preview.current, frame, area, pendingMark ? [...visible, pendingMark] : visible);
  }, [frame, area, marks, drag, pendingMark]);

  function commitText() {
    if (textDraft?.value.trim()) setMarks((items) => [...items, textDraft]);
    setTextDraft(null);
  }

  function beginGesture(event: PointerEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement;
    if (!frame || event.button !== 0 || completing.current || gesture.current || target.closest("[data-capture-control]")) return;
    const start = { x: event.clientX, y: event.clientY };
    setError("");
    surface.current?.focus();
    const base = { pointerId: event.pointerId, start };
    const edge = target.closest<HTMLElement>("[data-edge]")?.dataset.edge as Edge | undefined;
    let next: Gesture;
    if (area && edge) next = { ...base, kind: "resize", area, edge };
    else if (area && inside(area, start)) {
      if (tool === "text") {
        setTextDraft({ ...ink, tool, at: start, value: "" });
        return;
      }
      if (tool) {
        const mark: ShapeMark | PenMark = tool === "pen" ? { ...ink, tool, points: [start] } : { ...ink, tool, from: start, to: start };
        next = { ...base, kind: "draw", mark };
        setPendingMark(mark);
      } else next = { ...base, kind: "move", area };
    } else {
      next = { ...base, kind: "select", previous: area };
      setArea(between(start, start));
      setTool(null);
    }
    gesture.current = next;
    setDrag(next);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function dragGesture(event: PointerEvent<HTMLDivElement>, release = false) {
    const point = { x: clamp(event.clientX, 0, innerWidth), y: clamp(event.clientY, 0, innerHeight) };
    const current = gesture.current;
    if (!current || event.pointerId !== current.pointerId) {
      if (!area) setHover(point);
      return;
    }
    const delta = { x: point.x - current.start.x, y: point.y - current.start.y };
    switch (current.kind) {
      case "select": {
        const rect = between(current.start, point);
        if (release) {
          setMarks([]);
          setHover(point);
        }
        setArea(release && (rect.width < MIN_EDGE || rect.height < MIN_EDGE) ? null : rect);
        break;
      }
      case "move": {
        const rect = move(current.area, delta);
        setArea(rect);
        if (release) setMarks((items) => moveMarks(items, current.area, rect));
        break;
      }
      case "resize":
        setArea(resize(current.area, current.edge, delta));
        break;
      case "draw": {
        if (!area) break;
        const to = { x: clamp(point.x, area.x, area.x + area.width), y: clamp(point.y, area.y, area.y + area.height) };
        const mark = current.mark;
        current.mark = mark.tool === "pen"
          ? { ...mark, points: [...mark.points, to] }
          : { ...mark, to: event.shiftKey && (mark.tool === "line" || mark.tool === "arrow") ? snappedLine(mark.from, to) : to };
        if (release) {
          const finished = current.mark;
          setMarks((items) => [...items, finished]);
          setPendingMark(null);
        } else setPendingMark(current.mark);
        break;
      }
    }
    if (release) {
      gesture.current = null;
      setDrag(null);
    }
  }

  function cancelGesture() {
    const current = gesture.current;
    if (!current) return;
    if (current.kind === "select") setArea(current.previous);
    else if (current.kind !== "draw") setArea(current.area);
    gesture.current = null;
    setPendingMark(null);
    setDrag(null);
  }

  async function complete(action: Parameters<AreaCaptureApi["complete"]>[0]) {
    if (!frame || !showTools || !area || completing.current) return;
    completing.current = true;
    setWaiting(true);
    setError("");
    try {
      const canvas = document.createElement("canvas");
      paint(canvas, frame, area, textDraft?.value.trim() ? [...marks, textDraft] : marks);
      const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!png) throw new Error("PNG encoding failed");
      if (png.size > MAX_PROMPT_IMAGE_BYTES) {
        setError(t("截图超过 20 MB。请缩小选区后重试。", "The screenshot exceeds 20 MB. Select a smaller area and try again."));
        return;
      }
      const result = await api.complete(action, new Uint8Array(await png.arrayBuffer()));
      if (result === "failed") throw new Error("Screenshot action failed");
    } catch {
      setError(t("无法处理截图，请重试。", "Could not process the screenshot. Try again."));
    } finally {
      completing.current = false;
      setWaiting(false);
    }
  }

  const undo = () => setMarks((items) => items.slice(0, -1));

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      if (textDraft) {
        setTextDraft(null);
        requestAnimationFrame(() => surface.current?.focus());
      }
      else if (!completing.current) api.cancel();
      return;
    }
    if (event.key === "Tab" && surface.current) {
      const available = surface.current.querySelectorAll<HTMLElement>("button:not(:disabled), textarea");
      const last = available[available.length - 1];
      if ((event.shiftKey && event.target === surface.current) || (!event.shiftKey && event.target === (last ?? surface.current))) {
        event.preventDefault();
        (event.shiftKey ? last ?? surface.current : surface.current).focus();
        return;
      }
    }
    if (event.target instanceof HTMLTextAreaElement) return;
    const modifier = event.metaKey || event.ctrlKey;
    if (modifier && !event.shiftKey && event.key.toLowerCase() === "c") {
      event.preventDefault();
      if (showTools) void complete("copy");
      else if (!area && magnifierColor.current) api.copyColor(magnifierColor.current);
      return;
    }
    if (modifier && !event.shiftKey && event.key.toLowerCase() === "z" && !completing.current && !drag) { event.preventDefault(); undo(); return; }
    if (event.target !== surface.current || drag || completing.current) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (area) void complete("attach");
      else setArea({ x: Math.round(innerWidth / 4), y: Math.round(innerHeight / 4), width: Math.round(innerWidth / 2), height: Math.round(innerHeight / 2) });
      return;
    }
    if (!area) return;
    const directions: Record<string, Point> = { ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 } };
    const direction = directions[event.key];
    if (!direction) return;
    event.preventDefault();
    const step = event.altKey ? 10 : 1;
    const delta = { x: direction.x * step, y: direction.y * step };
    if (event.shiftKey) setArea(resize(area, "se", delta));
    else {
      const next = move(area, delta);
      setArea(next);
      setMarks((items) => moveMarks(items, area, next));
    }
  }

  const bottom = area ? area.y + area.height : 0;
  const toolbarTop = area ? (bottom + toolbarSize.height + 8 <= innerHeight ? bottom + 8 : Math.max(8, area.y - 8 - toolbarSize.height)) : 0;
  const dimensions = frame && area ? pixelBounds(frame, area) : null;

  return <div className="capture-surface" ref={surface} role="dialog" aria-modal="true" aria-label={t("截图对话", "Screenshot Chat")}
    aria-describedby="capture-instructions" tabIndex={0} data-tool={tool ?? undefined}
    onPointerDown={beginGesture} onPointerMove={(event) => dragGesture(event)} onPointerUp={(event) => dragGesture(event, true)}
    onPointerLeave={() => setHover(null)}
    onPointerCancel={cancelGesture} onLostPointerCapture={cancelGesture}
    onContextMenu={(event) => { event.preventDefault(); if (!completing.current) api.cancel(); }} onKeyDown={keyDown}>
    <span id="capture-instructions" className="capture-sr-only">
      {t("拖拽选择截图区域。按空格创建选区，方向键移动，Shift 加方向键调整大小，回车添加到对话，Esc 取消。", "Drag to select an area. Press Space to create a selection, arrows to move it, Shift and arrows to resize, Enter to attach, or Escape to cancel.")}
    </span>
    {snapshot && <img className="capture-frame" src={snapshot.dataUrl} alt="" draggable={false} onLoad={(event) => setFrame(event.currentTarget)} onError={api.cancel} />}
    {!area && <div className="capture-shade" />}
    {frame && !area && <div className="capture-hint">{t("拖拽选择截图区域", "Drag to select a screenshot area")}</div>}
    {!area && frame && snapshot && <Magnifier frame={frame} at={hover ?? snapshot.cursor} colorRef={magnifierColor} />}
    {area && <div className="capture-selection" style={{ top: area.y, left: area.x, width: area.width, height: area.height }}>
      {drag?.kind !== "select" && (marks.length > 0 || pendingMark) && <canvas ref={preview} className="capture-preview" />}
      {showTools && EDGES.map((edge) => <span key={edge} className="capture-handle" data-edge={edge} aria-hidden="true" />)}
    </div>}
    {dimensions && dimensions.width > 0 && dimensions.height > 0 && area && <span className="capture-size" style={{
      left: clamp(area.x, 0, innerWidth - 115), top: area.y >= 36 ? area.y - 36 : area.y + 4,
    }}>{dimensions.width} × {dimensions.height}</span>}
    {showTools && area && <div ref={toolbar} className="capture-tools" data-capture-control style={{
      top: toolbarTop, left: clamp(area.x + area.width - toolbarSize.width, 8, innerWidth - toolbarSize.width - 8),
    }}>
      <div className="capture-toolbar" role="group" aria-label={t("截图工具栏", "Screenshot toolbar")}>
        <button type="button" className="capture-ask" aria-label={t("添加到 PI 浏览器对话", "Attach to PI Browser chat")}
          title={t("添加到对话（Enter）", "Attach to chat (Enter)")} disabled={waiting} onClick={() => void complete("attach")}>
          <PanelIcon name="chat" />Chat
        </button>
        <span className="capture-divider" />
        {(Object.entries(MARKUP_TOOLS) as [Tool, typeof MARKUP_TOOLS[Tool]][]).map(([key, [label, icon]]) =>
          <ToolButton key={key} label={label} icon={icon} onClick={() => setTool(tool === key ? null : key)} pressed={tool === key} disabled={waiting} tooltip={key === "mosaic"} />)}
        <ToolButton label={t("下载", "Save")} icon="download" onClick={() => void complete("save")} disabled={waiting} tooltip />
        <ToolButton label={t("撤销", "Undo")} icon="undo" onClick={undo} disabled={waiting || !marks.length} />
        <ToolButton label={t("关闭", "Close")} icon="close" onClick={api.cancel} className="capture-cancel" disabled={waiting} />
        <ToolButton label={t("复制", "Copy")} icon="check" onClick={() => void complete("copy")} className="capture-copy" disabled={waiting} tooltip />
      </div>
      {tool && <div className="capture-style" role="group" aria-label={t("标注样式", "Annotation style")}>
        {STROKES.map(([width, label]) => <button key={width} type="button" aria-label={label}
          aria-pressed={ink.width === width} disabled={waiting} onClick={() => setInk({ ...ink, width })}><span style={{ width: width + 2, height: width + 2 }} /></button>)}
        {tool !== "mosaic" && COLORS.map(([color, label]) => <button key={color} type="button" className="capture-color"
          aria-label={label} aria-pressed={ink.color === color} disabled={waiting} onClick={() => setInk({ ...ink, color })}><span style={{ background: color }} /></button>)}
      </div>}
      {error && <p className="capture-error" role="alert">{error}</p>}
    </div>}
    {textDraft && area && <textarea autoFocus data-capture-control className="capture-text" aria-label={t("截图标注文字", "Screenshot annotation text")}
      style={{ left: textDraft.at.x, top: textDraft.at.y, width: area.x + area.width - textDraft.at.x,
        maxHeight: area.y + area.height - textDraft.at.y, color: textDraft.color, fontSize: textSize(textDraft) } satisfies CSSProperties}
      value={textDraft.value} maxLength={600} onChange={(event) => setTextDraft({ ...textDraft, value: event.target.value })} onBlur={commitText}
      onKeyDown={(event) => { if (!event.nativeEvent.isComposing && event.key === "Enter" && (event.metaKey || event.ctrlKey)) surface.current?.focus(); }} />}
  </div>;
}
