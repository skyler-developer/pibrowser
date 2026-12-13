// Shared helpers for driving the agent composer from the Electron verification scripts. The composer
// is a contenteditable editor (Lexical), not a textarea, so its value is set through the DOM
// selection and read from its text nodes.
//
// `js` helpers serialise the function they are given into the page, so page code cannot close over
// this module. Call `js(composerInstall)` once per window; `composerSet` and `composerText` then
// forward to what it defined.

/** Selector of the composer's editable root in either panel variant. */
const COMPOSER = "[role='textbox'][aria-label='输入任务']";

/** Page side: defines `window.__piBrowserComposerSet` and `window.__piBrowserComposerText`. */
function composerInstall() {
  // The editor learns about a DOM selection change on the next selectionchange turn, so each step
  // that moves the selection waits a moment before the next one acts on it.
  window.__piBrowserComposerSet = async (selector, text) => {
    const field = document.querySelector(selector);
    const settle = () => new Promise((resolve) => setTimeout(resolve, 40));
    field.focus();
    await settle();
    document.execCommand("selectAll");
    await settle();
    if (text) document.execCommand("insertText", false, text);
    else document.execCommand("delete");
    await settle();
  };
  // The typed text: text nodes and line breaks, mirroring the product's readText — a tab reference
  // chip reads as its `@title`, a quote chip as its excerpt, and a pasted-image chip as nothing
  // (the image travels as its own prompt block, never as text). A `<br>` that only terminates a
  // paragraph (so the caret has a line to sit on) is not a line break.
  window.__piBrowserComposerText = (selector) => {
    const root = document.querySelector(selector);
    if (!root) return null;
    return [...root.querySelectorAll("p")].map((paragraph) => {
      const line = [...paragraph.childNodes].map((node) => {
        // Lexical renders a text node as a span marked data-lexical-text.
        if (node.nodeType === 3 || node instanceof Element && node.hasAttribute("data-lexical-text")) return node.textContent;
        if (node.nodeName === "BR") return "\n";
        if (node.classList.contains("composer-chip-node")) {
          if (node.querySelector(".composer-chip-reference")) return `@${node.querySelector(".composer-chip-label")?.textContent ?? ""}`;
          if (node.querySelector(".quote-chip")) return node.querySelector(".quote-chip-text")?.textContent.replace(/^“|”$/g, "") ?? "";
          // A pasted-image chip is not text: the image travels as its own prompt block.
          return "";
        }
        return "";
      }).join("");
      // The editor has one paragraph, so trailing `<br>`s (the state's final line break node and the
      // paragraph terminator) carry no text; a new or cleared editor reports empty text.
      const trimmed = line.replace(/\n+$/, "");
      return trimmed;
    }).join("\n");
  };
}

/** Sets the composer's text the way typing does: the DOM selection covers the content and
 * `insertText` replaces it; an empty text deletes the content instead. */
const composerSet = (selector, text) => window.__piBrowserComposerSet(selector, text);

/** The typed text of the composer under `selector`, or null when there is none. */
const composerText = (selector) => window.__piBrowserComposerText(selector);

module.exports = { COMPOSER, composerInstall, composerSet, composerText };
