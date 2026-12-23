// Page translation DOM ops, run inside the page by the main process. The main process loads this
// file as raw text, so it is plain JS with no imports and nothing but the page to talk to.
// One expression: a function of (op, payload) that returns what the caller needs.
//   op "languageSample": a bounded sample of translatable paragraphs for language detection.
//   op "extract": records the document's candidate paragraphs and returns their count. A paragraph is a leaf block:
//     whitelisted tags (p/h1-h6/li/blockquote/figcaption/dd/dt) or any container whose computed
//     display is block-level (block/flex/grid/list-item/table-cell/table-row/table-caption), holding
//     no further block that itself qualifies. The display path is what lets marketing pages
//     translate: their headings and hero copy are spans inside flex blocks (KISS Translator's
//     approach). The collected node then descends to the deepest single text carrier, so the block
//     lands right under the text instead of under the whole hero. Extraction retains the source
//     nodes in the isolated world and rechecks their contents before inserting any result.
//   op "insert": payload { run, display, target, results: [{ i, text }] } adds a translation block at the end
//     of each paragraph, as its last child (textContent only; never innerHTML), skipping indices
//     that no longer resolve, whose node no longer holds the source text (the page changed), or
//     that already have their block (idempotent). Child insertion, not sibling insertion: a new
//     sibling in a grid or flex row is placed by the layout (auto-placed at the end of a grid),
//     which is how translations once all landed at the bottom of the page.
//   op "restore": removes every translation block the page holds.
// The whole file is that one expression: the main process wraps it as (script)(op, payload), which
// is why it is never invoked here. (eslint-disable-next-line applies to the expression line below.)
// eslint-disable-next-line @typescript-eslint/no-unused-expressions
((op, payload) => {
  "use strict";
  const BLOCK = "pibrowser-translation-block";
  const ONLY = "data-pibrowser-translation-only";
  const BLOCK_TAGS = ["p", "h1", "h2", "h3", "h4", "h5", "h6", "li", "blockquote", "figcaption", "dd", "dt"];
  // Computed displays that count as a block container even when the tag is a div or a span.
  const BLOCK_DISPLAY = { block: 1, "flow-root": 1, flex: 1, grid: 1, "list-item": 1, "table-cell": 1, "table-row": 1, "table-caption": 1 };
  const PROTECTED = "form,input,textarea,select,script,style,noscript,template,[contenteditable],[translate='no' i]";
  const SKIP_SELECTOR = PROTECTED + ",." + BLOCK + ",pre,code,kbd,samp" + (payload?.scope === "all" ? "" : ",nav,header,footer,aside,button");
  const MAX_VIEWPORT_ITEMS = 300;
  const state = globalThis.piBrowserPageTranslation ??= { run: null, nodes: new Map(), blocks: new Map(), known: new WeakMap(), candidates: [], next: 0, hover: null, sheet: null, observer: null, dirty: false, scope: null, filterKey: null };

  // Whether the element has a layout box. display:contents generates none, but its children are
  // very much rendered — it is a transparent shell, not hidden content, so it gets its own check.
  function transparent(el) {
    return getComputedStyle(el).display === "contents";
  }

  function visible(el) {
    if (transparent(el)) return true;
    if (el.getClientRects().length === 0) return false;
    const style = getComputedStyle(el);
    if ((style.visibility !== "visible" && !state.blocks.has(el)) || style.opacity === "0") return false;
    // Screen-reader-only text sits in a 1px clipped box; it is not content to show a translation of.
    return el.offsetWidth > 1 && el.offsetHeight > 1;
  }

  function textOf(el) {
    if (el.closest(SKIP_SELECTOR)) return "";
    const translated = state.blocks.get(el);
    if (translated?.block.isConnected) return translated.source;
    if (!el.querySelector(SKIP_SELECTOR)) return (el.innerText || "").trim();

    // Walk text when excluded descendants are present. A translated inline carrier still
    // contributes its original text to its parent's paragraph, including in translation-only mode.
    const parts = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, { acceptNode(node) {
      if (node instanceof Element) {
        if (node.matches(SKIP_SELECTOR)) return NodeFilter.FILTER_REJECT;
        const record = state.blocks.get(node);
        if (record?.block.isConnected) {
          parts.push(record.source);
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_SKIP;
      }
      const parent = node.parentElement;
      const style = getComputedStyle(parent);
      return style.visibility === "visible" && parent.getClientRects().length ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    } });
    for (let node = walker.nextNode(); node; node = walker.nextNode()) parts.push(node.textContent);
    return parts.join("").trim();
  }

  function hasText(el) { return /\p{L}/u.test(textOf(el)); }

  function removeRecord(record) {
    record.node.removeAttribute(ONLY);
    record.block.remove();
    state.blocks.delete(record.node);
  }

  function originalText(record) {
    return Array.from(record.node.childNodes, (child) => child === record.block ? "" : child.textContent).join("");
  }

  const presets = {
    default: "", blur: "filter:blur(4px)", quote: "border-inline-start:3px solid currentColor;padding-inline-start:8px",
    muted: "opacity:.65", dashed: "text-decoration:underline dashed;text-underline-offset:4px",
    border: "border:1px solid currentColor;border-radius:4px;padding:2px 6px", color: "color:light-dark(#255dc4,#8bb5ff)",
    background: "background-color:color-mix(in srgb, currentColor 10%, transparent);border-radius:4px;padding:2px 6px",
  };
  const allowedStyle = /^(?:color|background-color|font-(?:style|weight|size|family)|line-height|opacity|letter-spacing|word-spacing|text-decoration(?:-[a-z-]+)?|text-underline-offset|border(?:-[a-z-]+)?|border-radius|padding(?:-[a-z-]+)?|margin(?:-[a-z-]+)?)$/;

  function display(record, { display: mode, preset, customStyle, styleText }) {
    const only = mode === "translation-only";
    const { node, block, originalStyle } = record;
    if (only && !state.sheet) {
      state.sheet = new CSSStyleSheet();
      // Suppress original text without reparenting any site-owned DOM nodes. The same node can
      // still receive SPA updates and existing event listeners survive showing the original again.
      state.sheet.replaceSync(`
        [${ONLY}] { visibility: hidden !important; font-size: 0 !important; line-height: 0 !important; letter-spacing: 0 !important; word-spacing: 0 !important; color: transparent !important; text-shadow: none !important; user-select: none !important; }
        [${ONLY}] > :is(.${BLOCK}, img, svg, picture, video) { visibility: visible !important; }
        [${ONLY}] > :not(.${BLOCK}, img, svg, picture, video) { display: none !important; }
      `);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, state.sheet];
    }
    node.toggleAttribute(ONLY, only);
    block.title = only ? record.source : "";
    block.style.cssText = only
      ? `font-size:${originalStyle.fontSize};line-height:${originalStyle.lineHeight};font-weight:${originalStyle.fontWeight};color:${originalStyle.color};white-space:pre-wrap;user-select:text`
      : "font:inherit;color:inherit;margin:8px 0;white-space:pre-wrap;display:block";
    block.style.cssText += ";" + (presets[preset] ?? "");
    block.onpointerenter = preset === "blur" ? () => { block.style.filter = "none"; } : null;
    block.onpointerleave = preset === "blur" ? () => { block.style.filter = "blur(4px)"; } : null;
    if (customStyle && typeof styleText === "string") {
      const declarations = document.createElement("span").style;
      declarations.cssText = styleText;
      for (const name of declarations) {
        const value = declarations.getPropertyValue(name);
        if (allowedStyle.test(name) && !/url\s*\(/i.test(value)) block.style.setProperty(name, value);
      }
    }
  }

  function insert(node, original, source, text, options) {
    if (!node?.isConnected || !text || node.textContent !== original || node.closest(PROTECTED) || state.blocks.has(node)) return false;
    const { fontSize, lineHeight, fontWeight, color } = getComputedStyle(node);
    const block = document.createElement("div");
    block.className = BLOCK;
    block.textContent = text;
    block.lang = options.target;
    block.dir = "auto";
    const record = { node, block, source, original, originalStyle: { fontSize, lineHeight, fontWeight, color } };
    node.appendChild(block);
    state.blocks.set(node, record);
    display(record, options);
    return true;
  }

  function selectionSnapshot() {
    const active = document.activeElement;
    if (active?.matches("input, textarea")) {
      if (active.matches('input[type="password"], [autocomplete*="password" i], [autocomplete="one-time-code" i]')) return null;
      const { selectionStart, selectionEnd } = active;
      const text = typeof selectionStart === "number" && selectionEnd > selectionStart ? active.value.slice(selectionStart, selectionEnd).trim() : "";
      return text ? selectionAt(text, active.getBoundingClientRect(), true) : null;
    }
    const selection = window.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed) return null;
    const range = selection.getRangeAt(0);
    const focus = selection.focusNode;
    const focusElement = focus instanceof Element ? focus : focus?.parentElement;
    if (!focus || !focusElement || focusElement.closest("[translate='no' i]")) return null;
    const end = document.createRange();
    end.setStart(focus, selection.focusOffset);
    end.collapse(true);
    const rect = end.getClientRects()[0] ?? range.getBoundingClientRect();
    return selectionAt(selection.toString().trim(), rect, focusElement.isContentEditable === true);
  }

  function selectionAt(text, rect, editable) {
    if (!text || rect.bottom < 0 || rect.top >= innerHeight || rect.right < 0 || rect.left >= innerWidth) return null;
    return { text: text.slice(0, 10000), x: rect.right, top: rect.top, bottom: rect.bottom, editable };
  }

  function isBlockElement(el) {
    if (BLOCK_TAGS.indexOf(el.tagName.toLowerCase()) >= 0) return true;
    return !!BLOCK_DISPLAY[getComputedStyle(el).display];
  }

  // Within a leaf block, descend while exactly one child carries the block's whole text, so a
  // span-titled flex hero resolves to the span itself and the block lands right under the title.
  // Never descends into a semantic text tag (p/li/…): inserting a block there would split it.
  function deepestCarrier(el) {
    let node = el;
    while (BLOCK_TAGS.indexOf(node.tagName.toLowerCase()) < 0) {
      let carrier = null;
      let count = 0;
      for (const child of node.children) {
        if (child.classList.contains(BLOCK)) continue;
        if (child.closest(SKIP_SELECTOR) || !visible(child)) continue;
        if (textOf(child).length > 0) {
          count += 1;
          carrier = child;
        }
      }
      if (count === 1 && textOf(carrier) === textOf(node)) node = carrier;
      else break;
    }
    return node;
  }

  /** A container holding another eligible block is traversed until its leaf paragraphs surface. */
  function paragraphs(root = document.body, limit = Infinity) {
    const found = [];
    if (root) collect(root, found, limit);
    return found;
  }

  // Whether the element holds a block that qualifies as a paragraph. Non-block wrappers
  // (display:contents shells, inline containers) are transparent: the search goes through them,
  // because a page that wraps its whole content in one is still a page of paragraphs, not one
  // giant leaf. A block child always carries any qualifying descendant's text in its own
  // innerText, so only the non-block path needs the recursion.
  function hasContentBlock(el) {
    for (const child of el.children) {
      if (child.classList.contains(BLOCK)) continue;
      if (child.closest(SKIP_SELECTOR) || !visible(child)) continue;
      if (!isBlockElement(child)) {
        if (hasContentBlock(child)) return true;
        continue;
      }
      if (hasText(child)) return true;
    }
    return false;
  }

  function collect(el, out, limit) {
    // Never walk a block we inserted: it would enter the enumeration and shift every later index.
    if (el.classList.contains(BLOCK)) return;
    if (el.closest(SKIP_SELECTOR)) return;
    // No layout box means display:none and never-rendered content, whose subtree is hidden too —
    // except display:contents, which has no box of its own but renders its children.
    if (!visible(el)) return;
    if (isBlockElement(el) && !hasContentBlock(el)) {
      if (hasText(el)) out.push(deepestCarrier(el));
      return;
    }
    for (const child of el.children) {
      if (out.length >= limit) break;
      collect(child, out, limit);
    }
  }

  if (op === "languageSample") {
    const main = document.querySelector("main,[role='main']");
    const limit = 24;
    const nodes = paragraphs(main || document.body, limit);
    const sample = main && nodes.length === 0 ? paragraphs(document.body, limit) : nodes;
    return sample.map((node) => textOf(node).slice(0, 500));
  }

  if (op === "extract") {
    state.run = payload.run;
    state.nodes.clear();
    state.known = new WeakMap();
    state.candidates = paragraphs();
    state.scope = payload.scope;
    state.next = 0;
    state.dirty = false;
    state.observer?.disconnect();
    state.observer = new MutationObserver((records) => {
      if (records.some((record) => {
        if (record.target.parentElement?.closest("." + BLOCK) || (record.target instanceof Element && record.target.closest("." + BLOCK))) return false;
        return record.type !== "childList" || [...record.addedNodes, ...record.removedNodes].some((node) => !(node instanceof Element && node.matches("." + BLOCK)));
      })) state.dirty = true;
    });
    state.observer.observe(document.body, {
      subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class", "style", "hidden", "translate", "contenteditable"],
    });
    return state.candidates.length;
  }

  function collectItems() {
    const viewport = innerHeight + payload.distance;
    const candidates = [];
    let previous = "";
    for (const node of state.candidates) {
      if (!node.isConnected) continue;
      const record = state.blocks.get(node);
      if (record) {
        previous = record.source;
        continue;
      }
      if (state.known.get(node) === node.textContent || node.querySelector("." + BLOCK)) continue;
      const rect = node.getBoundingClientRect();
      const height = Math.max(0, Math.min(rect.bottom, viewport) - Math.max(rect.top, -payload.distance));
      if (height <= 0 || height / Math.max(1, rect.height) < payload.threshold) continue;
      const text = textOf(node).slice(0, 10000);
      if (!text || text === previous) continue;
      previous = text;
      const original = node.textContent;
      candidates.push({ node, text, original, distance: Math.max(0, -rect.bottom, rect.top - innerHeight) });
    }
    const items = [];
    const chosen = candidates.length > MAX_VIEWPORT_ITEMS ? candidates.sort((left, right) => left.distance - right.distance).slice(0, MAX_VIEWPORT_ITEMS) : candidates;
    for (const { node, text, original } of chosen) {
      const i = state.next++;
      items.push({ i, text });
      state.nodes.set(i, { node, original, source: text });
      state.known.set(node, original);
    }
    return items;
  }

  if (op === "visible") {
    if (state.run !== payload.run) return { items: [], inserted: 0 };
    // Before the next viewport scan, reopen candidates skipped by a different paragraph filter.
    if (state.filterKey !== payload.filterKey) {
      state.known = new WeakMap();
      state.filterKey = payload.filterKey;
    }
    if (state.dirty || state.scope !== payload.scope) {
      for (const record of state.blocks.values()) {
        if (!record.node.isConnected || !record.block.isConnected || originalText(record) !== record.original) {
          state.known.delete(record.node);
          removeRecord(record);
        }
      }
      state.candidates = paragraphs();
      state.scope = payload.scope;
    }
    state.dirty = false;
    return { items: collectItems(), inserted: state.blocks.size };
  }

  if (op === "insert") {
    if (state.run !== payload.run) return 0;
    let inserted = 0;
    for (const { i, text } of payload.results) {
      const entry = state.nodes.get(i);
      state.nodes.delete(i);
      if (!entry) continue;
      if (insert(entry.node, entry.original, entry.source, text, payload)) inserted++;
      else if (entry.node.textContent !== entry.original) state.known.delete(entry.node);
    }
    return inserted;
  }

  if (op === "finish") {
    if (state.run !== payload) return 0;
    state.run = null;
    state.nodes.clear();
    state.candidates = [];
    state.observer?.disconnect();
    state.observer = null;
    return [...state.blocks.values()].filter(({ block }) => block.isConnected).length;
  }

  if (op === "skip") {
    if (state.run === payload.run) for (const i of payload.items) state.nodes.delete(i);
  }

  if (op === "display") {
    for (const record of state.blocks.values()) if (record.block.isConnected) display(record, payload);
  }

  if (op === "restore") {
    for (const record of state.blocks.values()) removeRecord(record);
    state.hover = null;
    state.run = null;
    state.nodes.clear();
    state.candidates = [];
    state.known = new WeakMap();
    state.observer?.disconnect();
    state.observer = null;
    if (state.sheet) {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => sheet !== state.sheet);
      state.sheet = null;
    }
  }

  if (op === "selection") return selectionSnapshot();

  if (op === "selection-context") {
    const anchor = window.getSelection()?.anchorNode;
    const node = anchor instanceof Element ? anchor : anchor?.parentElement;
    const paragraph = node?.closest("p,li,blockquote,h1,h2,h3,h4,h5,h6,article");
    return paragraph && !paragraph.closest(PROTECTED) ? textOf(paragraph).slice(0, 2000) : "";
  }

  if (op === "hover") {
    let node = document.elementFromPoint(payload.x, payload.y);
    if (!node || node.closest(SKIP_SELECTOR + ",." + BLOCK)) return null;
    for (; node && node !== document.body; node = node.parentElement) {
      if (!isBlockElement(node)) continue;
      if (hasContentBlock(node)) return null;
      const carrier = deepestCarrier(node);
      const text = textOf(carrier);
      if (!hasText(carrier) || state.blocks.has(carrier)) return null;
      state.hover = { id: payload.id, node: carrier, original: carrier.textContent, source: text };
      return text.slice(0, 10000);
    }
  }

  if (op === "hoverInsert" && state.hover?.id === payload.id) {
    const { node, original, source } = state.hover;
    state.hover = null;
    return insert(node, original, source, payload.text, payload);
  }

  return null;
})
