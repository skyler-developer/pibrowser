// The agent cursor overlay (ADR 0038), injected by the shell into a page's isolated world as raw
// source (agent-cursor.ts). It is one expression that installs the overlay when missing and returns
// its API: update(event), hide() and state(). Everything lives in a closed shadow root on a top-layer
// popover host that ignores pointer events, so the page's styles cannot reach it, it never takes a
// click and it draws above page content. Labels arrive resolved (verb or model text); positions are
// viewport CSS pixels, the same coordinates the forwarded Input.* commands carry.
(function () {
  "use strict";
  if (window.__piAgentCursor) return window.__piAgentCursor;
  var IDLE_MS = 1600;
  var OFFSET_X = 14;
  var OFFSET_Y = 18;
  var EDGE = 4;
  var doc = document;
  var host = doc.createElement("div");
  host.setAttribute("data-pibrowser-agent-cursor", "");
  host.setAttribute("popover", "manual");
  host.setAttribute("aria-hidden", "true");
  var root = host.attachShadow({ mode: "closed" });
  var cursor = doc.createElement("div");
  cursor.className = "cursor";
  var svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 13 20");
  svg.setAttribute("width", "18");
  svg.setAttribute("height", "27");
  var shape = doc.createElementNS("http://www.w3.org/2000/svg", "path");
  shape.setAttribute("d", "M1 1 L1 17.2 L5.1 13.3 L8 19.4 L10.6 18.2 L7.7 12.2 L12.8 12.2 Z");
  shape.setAttribute("fill", "#2563EB");
  shape.setAttribute("stroke", "#FFFFFF");
  shape.setAttribute("stroke-width", "1.5");
  shape.setAttribute("stroke-linejoin", "round");
  svg.appendChild(shape);
  var ring = doc.createElement("div");
  ring.className = "ring";
  cursor.appendChild(svg);
  cursor.appendChild(ring);
  var chip = doc.createElement("div");
  chip.className = "chip";
  chip.hidden = true;
  root.appendChild(cursor);
  root.appendChild(chip);
  if (typeof CSSStyleSheet === "function" && typeof CSSStyleSheet.prototype.replaceSync === "function") {
    var sheet = new CSSStyleSheet();
    sheet.replaceSync([
      ":host { all: initial; position: fixed; left: 0; top: 0; width: 0; height: 0; margin: 0; border: 0; padding: 0; background: transparent; overflow: visible; pointer-events: none; z-index: 2147483647; opacity: 0; visibility: hidden; transition: opacity 120ms cubic-bezier(0.4, 0, 1, 1), visibility 120ms; }",
      ":host([data-shown]) { opacity: 1; visibility: visible; transition: opacity 160ms cubic-bezier(0.16, 1, 0.3, 1), visibility 160ms; }",
      ".cursor { position: absolute; left: 0; top: 0; width: 0; height: 0; will-change: transform; transition: transform 120ms cubic-bezier(0.16, 1, 0.3, 1); }",
      ".cursor svg { position: absolute; left: -1px; top: -1px; display: block; filter: drop-shadow(0 1px 2px rgb(0 0 0 / 35%)); }",
      ".ring { position: absolute; left: 0; top: 0; width: 24px; height: 24px; margin: -12px 0 0 -12px; border-radius: 50%; border: 2px solid #2563EB; opacity: 0; transform: scale(0.4); }",
      ".ring.pulse { animation: pib-agent-cursor-pulse 240ms cubic-bezier(0.16, 1, 0.3, 1) forwards; }",
      "@keyframes pib-agent-cursor-pulse { from { opacity: 0.9; transform: scale(0.4); } to { opacity: 0; transform: scale(1.6); } }",
      ".chip { position: absolute; left: 0; top: 0; max-width: 240px; box-sizing: border-box; padding: 3px 8px; border-radius: 9999px; background: rgb(31 31 35 / 88%); color: #FFFFFF; border: 0.5px solid rgb(255 255 255 / 17%); font: 500 12px/16px system-ui, -apple-system, 'Segoe UI', sans-serif; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; will-change: transform; transition: transform 120ms cubic-bezier(0.16, 1, 0.3, 1); }",
      ".chip[hidden] { display: none; }",
      "@media (prefers-reduced-motion: reduce) { :host, .cursor, .chip { transition: none; } .ring.pulse { animation: none; } }",
    ].join("\n"));
    root.adoptedStyleSheets = [sheet];
  }
  var state = { shown: false, x: undefined, y: undefined, label: undefined, kind: undefined };
  var idle;

  function insideViewport(x, y) {
    return x >= -1 && y >= -1 && x <= window.innerWidth + 1 && y <= window.innerHeight + 1;
  }

  /** The focused element's right end on its first line, where typing lands; undefined without one. */
  function focusPoint() {
    var active = doc.activeElement;
    if (!active || active === doc.body || active === doc.documentElement || typeof active.getBoundingClientRect !== "function") return undefined;
    var rect = active.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return undefined;
    var x = Math.min(rect.right, window.innerWidth) - 6;
    var y = rect.top + Math.min(rect.height, 24) / 2;
    return insideViewport(x, y) ? { x: x, y: y } : undefined;
  }

  /** Keeps the host in the document and on top of the top layer: a page may remove it, or open a
   * dialog above it after an earlier action (a confirmation the task keeps working in). */
  function mount() {
    if (!host.isConnected) {
      if (!doc.documentElement) return false;
      try { doc.documentElement.appendChild(host); } catch { return false; }
    }
    try {
      if (host.matches(":popover-open")) host.hidePopover();
      host.showPopover();
    } catch {
      // Without the top layer the host is still a fixed element above page content.
    }
    return true;
  }

  function hide() {
    state.shown = false;
    clearTimeout(idle);
    host.removeAttribute("data-shown");
  }

  /** Updates the overlay; true whenever it exists, false when this document has none yet, so the
   * shell can install it (a thrown error would not reach the shell as a rejection). */
  function update(event) {
    var x = event.x;
    var y = event.y;
    if (x === undefined || y === undefined) {
      var focused = event.kind === "key" || event.kind === "text" ? focusPoint() : undefined;
      x = focused ? focused.x : state.x;
      y = focused ? focused.y : state.y;
      if (x === undefined) return true;
    }
    if (!mount()) return true;
    state.shown = true;
    state.x = x;
    state.y = y;
    state.kind = event.kind;
    state.label = event.label;
    host.setAttribute("data-shown", "");
    cursor.style.transform = "translate3d(" + x + "px, " + y + "px, 0)";
    if (event.label) {
      chip.textContent = event.label;
      chip.hidden = false;
      var width = chip.offsetWidth;
      var height = chip.offsetHeight;
      var chipX = x + OFFSET_X;
      var chipY = y + OFFSET_Y;
      if (chipX + width > window.innerWidth - EDGE) chipX = x - OFFSET_X - width;
      if (chipY + height > window.innerHeight - EDGE) chipY = y - OFFSET_Y - height;
      chip.style.transform = "translate3d(" + Math.max(EDGE, chipX) + "px, " + Math.max(EDGE, chipY) + "px, 0)";
    } else {
      chip.hidden = true;
    }
    if (event.kind === "press") {
      ring.classList.remove("pulse");
      void ring.offsetWidth;
      ring.classList.add("pulse");
    }
    clearTimeout(idle);
    idle = setTimeout(hide, IDLE_MS);
    return true;
  }

  window.__piAgentCursor = { update: update, hide: hide, state: function () { return { shown: state.shown, x: state.x, y: state.y, label: state.label, kind: state.kind }; } };
  return window.__piAgentCursor;
})();
