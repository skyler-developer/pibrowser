// Page translation DOM ops, run inside the page by the main process's webContents.executeJavaScript
// (devtools semantics: no page CSP applies and no script tag is left behind). The main process loads
// this file as raw text, so it is plain JS with no imports and nothing but the page to talk to.
// One expression: an async function of (op, payload) that returns what the caller needs.
//   op "extract": [{ i, text }] for the translatable paragraphs (i is the index in the paragraph
//     enumeration below, so "insert" can find the same element again; the enumeration is recomputed,
//     so insert re-checks the node's text against the extracted source and skips a paragraph the
//     page restructured in between, rather than mistranslating it).
//   op "insert": payload { results: [{ i, text, source }] } adds one translation block after each
//     paragraph (textContent only; never innerHTML), skipping indices that no longer resolve, whose
//     node no longer holds the source text (the page changed), or that already have their block
//     (idempotent).
//   op "restore": removes every translation block the page holds.
// The whole file is that one expression: the main process wraps it as (script)(op, payload), which
// is why it is never invoked here. (eslint-disable-next-line applies to the expression line below.)
// eslint-disable-next-line @typescript-eslint/no-unused-expressions
((op, payload) => {
  "use strict";
  const BLOCK = "pibrowser-translation-block";
  const BLOCK_TAGS = ["p", "h1", "h2", "h3", "h4", "h5", "h6", "li", "blockquote", "figcaption", "dd", "dt"];
  const SKIP_SELECTOR =
    "nav,header,footer,aside,form,select,button,input,textarea,pre,code,kbd,samp," +
    "script,style,noscript,template,[contenteditable],[translate='no' i]";
  const MIN_TEXT = 10;
  const MAX_PARAGRAPHS = 300;

  /** The page's translatable paragraphs in document order. Whitelisted block tags only, nothing
   * inside navigation or other skipped containers, nothing hidden, nothing already translated. The
   * enumeration is what the indices mean, so it must stay deterministic across calls. */
  function paragraphs() {
    const found = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT, {
      acceptNode(node) {
        const tag = node.tagName.toLowerCase();
        if (BLOCK_TAGS.indexOf(tag) < 0) return NodeFilter.FILTER_SKIP;
        if (node.closest(SKIP_SELECTOR)) return NodeFilter.FILTER_REJECT;
        // No layout box: display:none and never-rendered content. Its subtree cannot be visible either.
        if (node.getClientRects().length === 0) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let node;
    while ((node = walker.nextNode())) found.push(node);
    return found;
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
      // Idempotent: the block this paragraph already got sits right after it.
      const existing = node.nextElementSibling;
      if (existing && existing.classList.contains(BLOCK) && existing.getAttribute("data-pibrowser-source") === String(result.i)) continue;
      const block = document.createElement("div");
      block.className = BLOCK;
      block.setAttribute("data-pibrowser-source", String(result.i));
      // textContent only: a translation is text, never markup from the model.
      block.textContent = result.text;
      // Inline styles so the page's own rules do not restyle the block: slightly smaller, lighter
      // (the page's own colour, faded), not bold even when the source paragraph is a heading.
      block.style.cssText = "font-size:0.9em;font-weight:400;color:inherit;opacity:0.72;margin:0.3em 0 0.8em";
      node.parentNode.insertBefore(block, node.nextSibling);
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
