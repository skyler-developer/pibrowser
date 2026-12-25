// Host-only operations in a page's isolated world. The page gets no IPC bridge.
(function () {
  "use strict";
  if (window.__piPageElements) return window.__piPageElements;
  const testAttributes = ["data-testid", "data-test-id", "data-test", "data-cy", "data-qa"];
  const controls = "button, a[href], input, select, textarea, summary, [role~='button'], [role~='link'], [role~='checkbox'], [role~='radio'], [role~='tab'], [role~='menuitem'], [role~='switch']";
  const headings = "h1,h2,h3,h4,h5,h6,legend,[role='heading']";
  const nodes = new Map();
  let picker;

  const compact = (text, max = 120) => (text || "").replace(/\s+/g, " ").trim().slice(0, max);
  const tag = (element) => element.localName.toLowerCase();
  const eligible = (element) => Boolean(element?.isConnected && element.getRootNode() === document
    && element !== document.body && element !== document.documentElement && element !== picker?.host
    && /^[a-z][a-z0-9-]{0,79}$/.test(tag(element)) && element.checkVisibility({ visibilityProperty: true }));
  function visibleText(element, descendants = true) {
    if (!element) return "";
    const privateText = "script,style,template,input,textarea,select,[contenteditable]:not([contenteditable='false']),[hidden],[aria-hidden='true']";
    if (element.closest(privateText)) return "";
    if (!descendants) return compact(Array.from(element.childNodes).filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent).join(" "));
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => node.parentElement?.closest(privateText) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    });
    let text = "";
    let visited = 0;
    for (let node = walker.nextNode(); node && text.length < 240 && visited++ < 300; node = walker.nextNode()) {
      const prefix = compact(node.textContent);
      if (prefix && node.parentElement.checkVisibility({ visibilityProperty: true, contentVisibilityAuto: true })) text += " " + prefix;
    }
    return compact(text);
  }

  function explicitName(element) {
    const labels = (element.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean).slice(0, 4);
    return compact(labels.map((id) => visibleText(document.getElementById(id))).join(" ")) || compact(element.getAttribute("aria-label"));
  }

  function details(element) {
    const type = element.getAttribute("type")?.toLowerCase();
    const tagName = tag(element);
    let implicitRole = { button: "button", textarea: "textbox", select: "combobox", img: "img", summary: "button" }[tagName] ?? "";
    if (element.matches("a[href]")) implicitRole = "link";
    if (tagName === "input") {
      implicitRole = { checkbox: "checkbox", radio: "radio", range: "slider", search: "searchbox", submit: "button", reset: "button", button: "button" }[type] ?? "textbox";
    }
    if (/^h[1-6]$/.test(tagName)) implicitRole = "heading";
    const role = compact(element.getAttribute("role") || implicitRole, 40).split(" ")[0];
    const name = explicitName(element) || compact(Array.from(element.labels ?? []).slice(0, 4).map((label) => visibleText(label)).join(" "))
      || compact(element.getAttribute("alt")) || compact(element.getAttribute("title"))
      || visibleText(element, element.matches(controls + "," + headings));
    return { tag: tagName, role, name };
  }

  function regionName(element) {
    let parent = element.parentElement;
    for (let depth = 0; parent && parent !== document.body && depth < 12; depth++, parent = parent.parentElement) {
      const heading = Array.from(parent.children).find((child) => child.matches(headings));
      const header = parent.querySelector(":scope > header");
      const firstCell = parent.matches("tr, [role='row']") ? parent.firstElementChild : null;
      const firstItemLabel = parent.matches("li, [role='listitem']") ? parent.firstElementChild : null;
      const anchor = heading ?? header?.querySelector(headings) ?? firstCell ?? firstItemLabel;
      const name = explicitName(parent) || (anchor && !anchor.contains(element) ? visibleText(anchor) : "");
      if (name) return name;
    }
    return "";
  }

  function attributeSelectors(element) {
    const selectors = [];
    for (const attribute of testAttributes) {
      const value = element.getAttribute(attribute);
      if (value && value.length <= 120) selectors.push("[" + attribute + "=" + CSS.escape(value) + "]");
    }
    const id = element.id;
    if (/^[a-z][a-z0-9_-]{0,119}$/i.test(id) && !/^(radix-|headlessui-|react-aria-|_r_)/i.test(id)) selectors.push("#" + CSS.escape(id));
    return selectors;
  }

  function matchesTarget(element, signature) {
    if (!eligible(element) || tag(element) !== signature.tag) return false;
    const identity = details(element);
    return identity.role === signature.role && identity.name === signature.name && regionName(element) === signature.region;
  }

  function uniqueMatch(selector, match, signature) {
    const results = document.querySelectorAll(selector);
    if (match === "attribute") return results.length === 1 && matchesTarget(results[0], signature) ? results[0] : null;
    if (results.length > 400) return null;
    let candidate = null;
    for (const element of results) {
      if (!matchesTarget(element, signature)) continue;
      if (candidate) return null;
      candidate = element;
    }
    return candidate;
  }

  function positionSelector(element) {
    const parts = [];
    for (let current = element; current && current !== document.body; current = current.parentElement) {
      const anchor = attributeSelectors(current).find((selector) => document.querySelectorAll(selector).length === 1);
      if (anchor) return [anchor, ...parts].join(" > ");
      const siblings = Array.from(current.parentElement?.children ?? []).filter((sibling) => sibling.localName === current.localName);
      const segment = CSS.escape(current.localName);
      parts.unshift(siblings.length > 1 ? segment + ":nth-of-type(" + (siblings.indexOf(current) + 1) + ")" : segment);
    }
    return ["body", ...parts].join(" > ");
  }

  function describe(element, nodeId) {
    const signature = { ...details(element), region: regionName(element) };
    const attribute = attributeSelectors(element).find((selector) => uniqueMatch(selector, "attribute", signature) === element);
    if (attribute) return { ...signature, selector: attribute, match: "attribute", nodeId };
    const selector = CSS.escape(element.localName);
    if (signature.name) {
      for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        const scope = attributeSelectors(parent).find((candidate) => document.querySelectorAll(candidate).length === 1);
        if (!scope) continue;
        const scopedSelector = scope + " " + selector;
        if (scopedSelector.length <= 1024 && uniqueMatch(scopedSelector, "semantic", signature) === element) {
          return { ...signature, selector: scopedSelector, match: "semantic", nodeId };
        }
        const path = positionSelector(element);
        return path.length <= 1024 ? { ...signature, selector: path, match: "node", nodeId } : null;
      }
      if (uniqueMatch(selector, "semantic", signature) === element) return { ...signature, selector, match: "semantic", nodeId };
    }
    const path = positionSelector(element);
    return path.length <= 1024 ? { ...signature, selector: path, match: "node", nodeId } : null;
  }

  function verify(signature) {
    const remembered = nodes.get(signature.nodeId)?.deref();
    // A connected node may have been recycled for another row. Keep its original locator as
    // evidence of identity. A positional locator also needs the original node to remain present.
    const sameNode = remembered?.isConnected ? remembered : null;
    let target;
    if (signature.match === "node") {
      if (!sameNode || document.querySelector(signature.selector) !== sameNode || !matchesTarget(sameNode, signature)) return null;
      target = sameNode;
    } else {
      target = uniqueMatch(signature.selector, signature.match, signature);
    }
    if (!target || (sameNode && target !== sameNode)) return null;
    const refreshed = describe(target, signature.nodeId);
    if (refreshed) remember(signature.nodeId, target);
    return refreshed;
  }

  function remember(id, element) {
    nodes.delete(id);
    nodes.set(id, new WeakRef(element));
    if (nodes.size > 128) nodes.delete(nodes.keys().next().value);
  }

  function findTarget(x, y) {
    let element = document.elementFromPoint(x, y);
    element = element?.closest(controls) ?? element;
    for (; element; element = element.parentElement) {
      if (!eligible(element)) continue;
      const { width, height } = element.getBoundingClientRect();
      if (width > 0 && height > 0) return element;
    }
    return null;
  }

  function focusedTarget() {
    return eligible(document.activeElement) ? document.activeElement : null;
  }

  function ancestor(element, levels) {
    let target = element;
    for (let level = 0; target && level < levels && eligible(target.parentElement); level++) target = target.parentElement;
    return target;
  }

  function start() {
    const host = document.createElement("div");
    host.setAttribute("data-pibrowser-element-picker", "");
    host.setAttribute("aria-hidden", "true");
    host.setAttribute("popover", "manual");
    const root = host.attachShadow({ mode: "closed" });
    const box = document.createElement("div");
    const label = document.createElement("div");
    box.className = "outline";
    label.className = "label";
    const style = new CSSStyleSheet();
    style.replaceSync([
      ":host {all:initial;position:fixed;inset:0 auto auto 0;width:0;height:0;margin:0;padding:0;border:0;overflow:visible;background:none;pointer-events:none!important;z-index:2147483647}",
      ".outline,.label {position:fixed;box-sizing:border-box;pointer-events:none}",
      ".outline {border:2px solid #2563eb;box-shadow:inset 0 0 0 1px #fff;background:rgb(37 99 235 / 9%)}",
      ".label {border-radius:5px;background:#1f1f23;color:#fff;padding:2px 6px;font:500 12px/18px system-ui,sans-serif;max-width:min(240px,calc(100vw - 8px));white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
    ].join("\n"));
    root.adoptedStyleSheets = [style];
    root.append(box, label);
    box.hidden = label.hidden = true;
    document.documentElement.append(host);
    host.showPopover();

    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    let frame = 0;
    let point = null;
    let base = null;
    let level = 0;
    let focus = true;

    function current() {
      const next = focus ? focusedTarget() : point && findTarget(point.x, point.y);
      if (next !== base) level = 0;
      base = next;
      return ancestor(base, level);
    }

    function paint() {
      frame = 0;
      const element = current();
      const rect = element?.getBoundingClientRect();
      const left = rect ? Math.max(0, rect.left) : 0;
      const top = rect ? Math.max(0, rect.top) : 0;
      const right = rect ? Math.min(window.innerWidth, rect.right) : 0;
      const bottom = rect ? Math.min(window.innerHeight, rect.bottom) : 0;
      if (!element || right <= left || bottom <= top) {
        box.hidden = label.hidden = true;
        return;
      }
      const { tag: tagName, role, name } = details(element);
      label.textContent = name ? (role || tagName) + " · " + name : tagName;
      box.style.cssText = "left:" + left + "px;top:" + top + "px;width:" + (right - left) + "px;height:" + (bottom - top) + "px";
      box.hidden = label.hidden = false;
      label.style.left = Math.max(4, Math.min(left, window.innerWidth - label.offsetWidth - 4)) + "px";
      label.style.top = Math.max(4, top >= 28 ? top - 26 : Math.min(bottom + 4, window.innerHeight - 26)) + "px";
    }

    const repaint = () => { if (!frame) frame = requestAnimationFrame(paint); };
    window.addEventListener("pointermove", (event) => {
      focus = false;
      point = { x: event.clientX, y: event.clientY };
      repaint();
    }, options);
    window.addEventListener("pointerout", (event) => {
      if (!focus && !event.relatedTarget) { point = null; repaint(); }
    }, options);
    window.addEventListener("focusin", () => { focus = true; repaint(); }, options);
    window.addEventListener("blur", () => { focus = false; point = null; repaint(); }, options);
    window.addEventListener("scroll", repaint, options);
    window.addEventListener("resize", repaint, options);
    repaint();
    return {
      host,
      step(direction) {
        const target = current();
        if (target && direction > 0 && eligible(target.parentElement)) level++;
        if (direction < 0 && level > 0) level--;
        repaint();
      },
      pick(pointAtClick) {
        if (pointAtClick) { focus = false; point = pointAtClick; }
        return current();
      },
      stop() {
        listeners.abort();
        cancelAnimationFrame(frame);
        host.remove();
      },
    };
  }

  window.__piPageElements = (operation, request) => {
    if (operation === "stop") {
      if (picker?.id === request.id) { picker.stop(); picker = undefined; }
      return true;
    }
    if (request.url !== location.href) return null;
    if (operation === "start") {
      picker?.stop();
      picker = { ...start(), id: request.id };
      return true;
    }
    if (operation === "verify") {
      return request.elements.map((signature) => {
        try { return verify(signature); } catch { return null; }
      });
    }
    if (picker?.id !== request.id) return null;
    if (operation === "step") { picker.step(request.direction); return true; }
    if (operation !== "pick") return null;
    const element = picker.pick(request.point);
    if (!eligible(element)) return false;
    const result = describe(element, request.id);
    if (result) remember(request.id, element);
    return result || false;
  };
  return window.__piPageElements;
})()
