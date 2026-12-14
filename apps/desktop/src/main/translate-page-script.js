// Page translation DOM ops, run inside the page by the main process's webContents.executeJavaScript
// (devtools semantics: no page CSP applies and no script tag is left behind). The main process loads
// this file as raw text, so it is plain JS with no imports and nothing but the page to talk to.
// One expression: an async function of (op, payload) that returns what the caller needs.
//   op "extract": [{ i, text }] for the translatable paragraphs. A paragraph is a leaf block:
//     whitelisted tags (p/h1-h6/li/blockquote/figcaption/dd/dt) or any container whose computed
//     display is block-level (block/flex/grid/list-item/table-cell/table-row/table-caption), holding
//     no further block that itself qualifies. The display path is what lets marketing pages
//     translate: their headings and hero copy are spans inside flex blocks (KISS Translator's
//     approach). The collected node then descends to the deepest single text carrier, so the block
//     lands right under the text instead of under the whole hero. i is the index in the paragraph
//     enumeration below, so "insert" can find the same element again; the enumeration is recomputed,
//     so insert re-checks the node's text against the extracted source and skips a paragraph the
//     page restructured in between, rather than mistranslating it).
//   op "insert": payload { results: [{ i, text, source }] } adds one translation block at the end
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
  const BLOCK_TAGS = ["p", "h1", "h2", "h3", "h4", "h5", "h6", "li", "blockquote", "figcaption", "dd", "dt"];
  // Computed displays that count as a block container even when the tag is a div or a span.
  const BLOCK_DISPLAY = { block: 1, "flow-root": 1, flex: 1, grid: 1, "list-item": 1, "table-cell": 1, "table-row": 1, "table-caption": 1 };
  const SKIP_SELECTOR =
    "nav,header,footer,aside,form,select,button,input,textarea,pre,code,kbd,samp," +
    "script,style,noscript,template,[contenteditable],[translate='no' i]";
  const MIN_TEXT = 10;
  const MAX_PARAGRAPHS = 300;

  // Whether the element has a layout box. display:contents generates none, but its children are
  // very much rendered — it is a transparent shell, not hidden content, so it gets its own check.
  function transparent(el) {
    return getComputedStyle(el).display === "contents";
  }

  function visible(el) {
    if (transparent(el)) return true;
    if (el.getClientRects().length === 0) return false;
    // Screen-reader-only text sits in a 1px clipped box; it is not content to show a translation of.
    return el.offsetWidth > 1 && el.offsetHeight > 1;
  }

  function textOf(el) {
    return (el.innerText || "").trim();
  }

  function isBlockElement(el) {
    if (BLOCK_TAGS.indexOf(el.tagName.toLowerCase()) >= 0) return true;
    return !!BLOCK_DISPLAY[getComputedStyle(el).display];
  }

  // Within a leaf block, descend while exactly one child carries the block's whole text, so a
  // span-titled flex hero resolves to the span itself and the block lands right under the title.
  // Never descends into a semantic text tag (p/li/…): inserting a block there would split it.
  // Note: after a block lands, the parent's text includes the translation, so a later enumeration
  // resolves to the parent instead of the carrier. That is safe here because the slot count never
  // changes and a translated slot is never inserted again, but it means node identity is not stable
  // across calls once blocks exist.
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

  /** The page's translatable paragraphs in document order: leaf blocks with enough text, outside
   * the skipped regions, visible and not already translated. A block that holds another block
   * which itself qualifies is a container, so the walk goes inside and only the innermost blocks
   * surface. The enumeration is what the indices mean, so it must stay deterministic across calls. */
  function paragraphs() {
    const found = [];
    collect(document.body, found);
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
      if (textOf(child).length >= MIN_TEXT) return true;
    }
    return false;
  }

  function collect(el, out) {
    // Never walk a block we inserted: it would enter the enumeration and shift every later index.
    if (el.classList.contains(BLOCK)) return;
    if (el.closest(SKIP_SELECTOR)) return;
    // No layout box means display:none and never-rendered content, whose subtree is hidden too —
    // except display:contents, which has no box of its own but renders its children.
    if (!visible(el)) return;
    if (isBlockElement(el)) {
      if (hasContentBlock(el)) {
        for (const child of el.children) collect(child, out);
        return;
      }
      if (textOf(el).length >= MIN_TEXT) out.push(deepestCarrier(el));
      return;
    }
    for (const child of el.children) collect(child, out);
  }

  if (op === "extract") {
    const items = [];
    let previous = "";
    const nodes = paragraphs();
    for (let i = 0; i < nodes.length; i++) {
      if (items.length >= MAX_PARAGRAPHS) break;
      const text = (nodes[i].innerText || "").trim();
      if (text.length < MIN_TEXT) continue;
      // Adjacent duplicate texts (repeated captions, template loops) translate once.
      if (text === previous) continue;
      previous = text;
      items.push({ i: i, text: text });
    }
    return items;
  }

  if (op === "insert") {
    const results = payload && payload.results ? payload.results : [];
    const nodes = paragraphs();
    let inserted = 0;
    for (const result of results) {
      const node = result && typeof result.i === "number" ? nodes[result.i] : null;
      if (!node || typeof result.text !== "string" || !result.text) continue;
      // Reconcile: a page that restructured between extract and insert must not get a translation
      // under a paragraph it no longer matches (the indices alone cannot prove identity).
      if (typeof result.source !== "string" || (node.innerText || "").trim() !== result.source) continue;
      // Idempotent: the block this paragraph already got is its last child.
      const existing = node.lastElementChild;
      if (existing && existing.classList.contains(BLOCK) && existing.getAttribute("data-pibrowser-source") === String(result.i)) continue;
      const block = document.createElement("div");
      block.className = BLOCK;
      block.setAttribute("data-pibrowser-source", String(result.i));
      // textContent only: a translation is text, never markup from the model.
      block.textContent = result.text;
      // Inline styles so the page's own rules do not restyle the block: slightly smaller, lighter
      // (the page's own colour, faded), not bold even when the source paragraph is a heading.
      block.style.cssText = "font-size:0.9em;font-weight:400;color:inherit;opacity:0.72;margin:0.3em 0 0.8em";
      // Append inside the source: the block follows its paragraph into any grid/flex placement.
      // DOM appendChild never reparses, so a div inside a p stays put (the p does not split).
      node.appendChild(block);
      inserted++;
    }
    return inserted;
  }

  if (op === "restore") {
    const blocks = document.querySelectorAll("." + BLOCK);
    for (const block of blocks) block.remove();
    return blocks.length;
  }

  return null;
})
