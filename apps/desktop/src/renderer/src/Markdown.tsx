import { t } from "./ui-text";
// Lightweight Markdown renderer for agent/user messages (panel UI v1 spec §5).
// Supported subset, deliberately small: headings h1–h3, paragraphs, unordered/ordered/task lists,
// fenced code blocks, blockquotes, horizontal rules and simple tables; inline code, bold, italic,
// strikethrough, links and bare URLs. Everything becomes React nodes, so text is escaped by React
// itself: no dangerouslySetInnerHTML, no HTML pass-through, no third-party parser.
// Each block ends with a "\n" text node so the row's textContent keeps paragraph breaks
// (the capability bench asserts on that text).
// Code blocks and tables carry their own actions (download, copy, fold or expand) the way the
// reference panel does: the action sits on the block, separate from the message-level footer.

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { PanelIcon } from "./PanelIcon";
import { highlightCode } from "./highlight";
import { tableSourceCell } from "./markdown-table";
import { parseBlocks, parseInlineTokens, type Block } from "./markdown-parse";

type TableBlock = Extract<Block, { type: "table" }>;

/** A code block longer than this gets a fold toggle; short blocks never need one. */
const CODE_FOLD_LINES = 10;

/** What a local-file link announces after its own label; kept out of the attribute's template so the
 * UI-text gate reads it as one translated string. */
const PREVIEW_ACTION = t("预览本地文件", "Preview local file");

const CODE_EXTENSIONS: Record<string, string> = {
  js: "js", javascript: "js", mjs: "js", cjs: "js", ts: "ts", typescript: "ts", jsx: "jsx", tsx: "tsx",
  python: "py", py: "py", bash: "sh", sh: "sh", shell: "sh", zsh: "sh", console: "sh",
  json: "json", html: "html", css: "css", md: "md", markdown: "md", yaml: "yaml", yml: "yaml",
  toml: "toml", rust: "rs", go: "go", java: "java", c: "c", cpp: "cpp", sql: "sql", xml: "xml",
};

/** `onOpenLocalFile` opens a link whose target is a local file; without it such a link stays a
 * plain label (a chat-mode reply, a replay, a tooltip). It gets the link itself as the trigger, so
 * a dialog opened from it can hand focus back. */
export type OpenLocalFile = (path: string, trigger: HTMLElement) => void;

export function Markdown({ text, onOpenLocalFile }: { text: string; onOpenLocalFile?: OpenLocalFile }) {
  const blocks = useMemo(() => parseBlocks(text), [text]);
  // The table shown in the expanded dialog, kept as the block itself: streaming re-parses the text and
  // would move an index onto another block, while the opened table stays what the user expanded.
  const [expandedTable, setExpandedTable] = useState<TableBlock | null>(null);
  // The element the dialog is portalled into: the panel the table belongs to.
  const [tableLayer, setTableLayer] = useState<Element | null>(null);
  const expandTrigger = useRef<HTMLElement | null>(null);

  const expandTable = (block: TableBlock, trigger: HTMLElement) => {
    expandTrigger.current = trigger;
    // A modal within the panel, like the drawer's delete confirm: the message scroller clips an
    // in-place layer, and a viewport-fixed one is centred on the window, where the page view covers
    // its left part. A table rendered outside a panel falls back to the document.
    setTableLayer(trigger.closest(".agent-panel") ?? document.body);
    setExpandedTable(block);
  };
  const closeTable = () => {
    setExpandedTable(null);
    expandTrigger.current?.focus({ preventScroll: true });
  };

  return (
    <div className="md">
      {blocks.map((block, index) => (
        <MdBlock key={index} block={block} onExpandTable={expandTable} onOpenLocalFile={onOpenLocalFile} />
      ))}
      {expandedTable && tableLayer
        ? createPortal(<MdTableDialog block={expandedTable} onClose={closeTable} onOpenLocalFile={onOpenLocalFile} />, tableLayer)
        : null}
    </div>
  );
}

function MdBlock({ block, onExpandTable, onOpenLocalFile }: { block: Block; onExpandTable: (block: TableBlock, trigger: HTMLElement) => void; onOpenLocalFile?: OpenLocalFile }) {
  switch (block.type) {
    case "heading": {
      const Tag = (`h${block.level}`) as "h1" | "h2" | "h3";
      return (
        <>
          <Tag className={`md-h${block.level}`}>{parseInline(block.text, onOpenLocalFile)}</Tag>
          {"\n"}
        </>
      );
    }
    case "paragraph":
      return (
        <>
          <p className="md-p">
            {block.lines.map((line, index) => (
              <span key={index}>
                {index > 0 ? <br /> : null}
                {parseInline(line, onOpenLocalFile)}
              </span>
            ))}
          </p>
          {"\n"}
        </>
      );
    case "code":
      return <MdCode lang={block.lang} code={block.code} />;
    case "list": {
      const items = block.items.map((item, index) =>
        item.checked === undefined ? (
          <li key={index}>{parseInline(item.text, onOpenLocalFile)}</li>
        ) : (
          <li key={index} className="md-task">
            <span className={`md-task-box${item.checked ? " done" : ""}`} role="img" aria-label={item.checked ? t("已完成", "Completed") : t("未完成", "Unfinished")}>
              {item.checked ? <PanelIcon name="check" /> : null}
            </span>
            <span>{parseInline(item.text, onOpenLocalFile)}</span>
          </li>
        ),
      );
      // A task item is a flex row, so it shows its checkbox instead of the list marker.
      const Tag = block.ordered ? "ol" : "ul";
      return (
        <>
          <Tag className="md-list">{items}</Tag>
          {"\n"}
        </>
      );
    }
    case "quote":
      return (
        <>
          <blockquote className="md-quote">
            {block.lines.map((line, index) => (
              <p key={index}>{parseInline(line, onOpenLocalFile)}</p>
            ))}
          </blockquote>
          {"\n"}
        </>
      );
    case "hr":
      return (
        <>
          <hr className="md-hr" />
          {"\n"}
        </>
      );
    case "table":
      return (
        <>
          <MdTable block={block} onExpand={onExpandTable} onOpenLocalFile={onOpenLocalFile} />
          {"\n"}
        </>
      );
  }
}

function MdCode({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const foldable = code.split("\n").length > CODE_FOLD_LINES;
  // Streaming re-renders the block on every token, so colouring is keyed to the code it colours.
  const tokens = useMemo(() => highlightCode(lang, code), [lang, code]);
  const copy = () => {
    void copyText(code).then((ok) => {
      if (!ok) return;
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    });
  };
  return (
    <div className="md-code">
      <div className="md-code-head">
        <span className="md-code-lang">{lang.toUpperCase() || "CODE"}</span>
        <div className="md-code-actions">
          <button
            className="md-code-action"
            aria-label={t("下载代码", "Download code")}
            onClick={() => downloadText(codeFileName(lang), code)}
          >
            <PanelIcon name="download" />
            {t("下载", "Download")}</button>
          <button className="md-code-action" aria-label={t("复制代码", "Copy code")} onClick={copy}>
            <PanelIcon name={copied ? "check" : "copy"} />
            {copied ? t("已复制", "Copied") : t("复制", "Copy")}
          </button>
          {foldable ? (
            <button
              className="md-code-action"
              title={collapsed ? t("展开代码", "Expand code") : t("收起代码", "Collapse code")}
              aria-label={collapsed ? t("展开代码", "Expand code") : t("收起代码", "Collapse code")}
              aria-expanded={!collapsed}
              onClick={() => setCollapsed((value) => !value)}
            >
              <PanelIcon name={collapsed ? "down" : "up"} />
            </button>
          ) : null}
        </div>
      </div>
      {/* A folded block keeps its text in the tree so copying the conversation still includes it. */}
      <pre className="md-code-pre" tabIndex={0} hidden={collapsed}>
        <code>
          {tokens
            ? tokens.map((token, index) => token.kind === "text" ? token.text : (
                <span className={`tok tok-${token.kind}`} key={index}>{token.text}</span>
              ))
            : code}
        </code>
      </pre>
    </div>
  );
}

function MdTable({ block, onExpand, onOpenLocalFile }: { block: TableBlock; onExpand: (block: TableBlock, trigger: HTMLElement) => void; onOpenLocalFile?: OpenLocalFile }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void copyText(tableMarkdown(block)).then((ok) => {
      if (!ok) return;
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    });
  };
  return (
    <div className="md-table-box">
      <div className="md-table-actions" role="toolbar" aria-label={t("表格操作", "Table actions")}>
        <button className="md-table-action" title={t("展开表格", "Expand table")} aria-label={t("展开表格", "Expand table")} onClick={(event) => onExpand(block, event.currentTarget)}>
          <PanelIcon name="expand" />
        </button>
        <button className="md-table-action" title={t("下载表格为 CSV", "Download table as CSV")} aria-label={t("下载表格为 CSV", "Download table as CSV")} onClick={() => downloadText("table.csv", tableCsv(block))}>
          <PanelIcon name="download" />
        </button>
        <button className="md-table-action" title={t("复制表格", "Copy table")} aria-label={t("复制表格", "Copy table")} onClick={copy}>
          <PanelIcon name={copied ? "check" : "copy"} />
        </button>
      </div>
      <div className="md-table-wrap" tabIndex={0}>
        <MdTableBody block={block} onOpenLocalFile={onOpenLocalFile} />
      </div>
    </div>
  );
}

function MdTableBody({ block, onOpenLocalFile }: { block: TableBlock; onOpenLocalFile?: OpenLocalFile }) {
  return (
    <table className="md-table">
      <thead>
        <tr>
          {block.header.map((cell, index) => (
            <th key={index}>{parseInline(cell, onOpenLocalFile)}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {block.rows.map((row, rowIndex) => (
          <tr key={rowIndex}>
            {row.map((cell, cellIndex) => (
              <td key={cellIndex}>{parseInline(cell, onOpenLocalFile)}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function MdTableDialog({ block, onClose, onOpenLocalFile }: { block: TableBlock; onClose: () => void; onOpenLocalFile?: OpenLocalFile }) {
  const dialog = useRef<HTMLDivElement | null>(null);
  const closeButton = useRef<HTMLButtonElement | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    closeButton.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // A file preview opened from inside this dialog is the top layer and takes these keys itself (it
      // listens in the capture phase). This guard covers the events that reach the window as their
      // target, where both listeners run in registration order.
      if (document.querySelector(".local-preview")) return;
      if (event.key === "Escape") {
        onClose();
      } else if (event.key === "Tab") {
        // The dialog is modal for the panel: Tab cycles its buttons instead of reaching the panel behind it.
        const focusable = Array.from(dialog.current?.querySelectorAll<HTMLElement>("button:not([disabled])") ?? []);
        const current = focusable.indexOf(document.activeElement as HTMLElement);
        const next = event.shiftKey ? (current <= 0 ? focusable.length - 1 : current - 1) : (current + 1) % focusable.length;
        event.preventDefault();
        focusable[next]?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);
  const copy = () => {
    void copyText(tableMarkdown(block)).then((ok) => {
      if (!ok) return;
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    });
  };
  return (
    <div ref={dialog} className="md-table-dialog" role="dialog" aria-modal="true" aria-label={t("展开表格", "Expand table")} onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="md-table-dialog-body">
        <div className="md-table-dialog-head">
          <span className="md-table-dialog-title">{t("展开表格", "Expand table")}</span>
          <div className="md-code-actions">
            <button className="md-code-action" title={t("下载表格为 CSV", "Download table as CSV")} aria-label={t("下载表格为 CSV", "Download table as CSV")} onClick={() => downloadText("table.csv", tableCsv(block))}>
              <PanelIcon name="download" />
            </button>
            <button className="md-code-action" title={copied ? t("已复制表格", "Table copied") : t("复制表格", "Copy table")} aria-label={t("复制表格", "Copy table")} onClick={copy}>
              <PanelIcon name={copied ? "check" : "copy"} />
            </button>
            <button ref={closeButton} className="md-code-action" aria-label={t("关闭", "Close")} onClick={onClose}>
              <PanelIcon name="close" />
            </button>
          </div>
        </div>
        <div className="md-table-dialog-scroll">
          <MdTableBody block={block} onOpenLocalFile={onOpenLocalFile} />
        </div>
      </div>
    </div>
  );
}

/** Saves text as a file through the shell's download manager: the anchor starts a download on the
 * panel's own session, which the shell already tracks and lists on the Downloads page. */
function downloadText(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function codeFileName(lang: string): string {
  return `code.${CODE_EXTENSIONS[lang.toLowerCase()] ?? "txt"}`;
}

/** The table as Markdown source: what "copy table" puts on the clipboard. */
function tableMarkdown(block: TableBlock): string {
  const line = (cells: string[]) => `| ${cells.map(tableSourceCell).join(" | ")} |`;
  return [line(block.header), `| ${block.header.map(() => "---").join(" | ")} |`, ...block.rows.map(line)].join("\n");
}

/** The table as CSV with a byte-order mark, so spreadsheet apps read non-ASCII cells. */
function tableCsv(block: TableBlock): string {
  const line = (cells: string[]) => cells.map((cell) => `"${cell.replace(/"/g, '""')}"`).join(",");
  return `\uFEFF${[line(block.header), ...block.rows.map(line)].join("\n")}`;
}

/** Clipboard without IPC: the async API needs a secure context, so fall back to the legacy path
 * that also works when the shell is loaded from file://. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    try {
      return document.execCommand("copy");
    } finally {
      area.remove();
      previousFocus?.focus({ preventScroll: true });
    }
  }
}

/** Inline pass over the tokens: anything but a link stays text or a styled span; React escapes it. */
function parseInline(text: string, onOpenLocalFile?: OpenLocalFile): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  for (const token of parseInlineTokens(text)) {
    const key = nodes.length;
    switch (token.kind) {
      case "text": nodes.push(token.text); break;
      case "code": nodes.push(<code className="md-inline-code" key={key}>{token.text}</code>); break;
      case "strong": nodes.push(<strong key={key}>{parseInline(token.text, onOpenLocalFile)}</strong>); break;
      case "em": nodes.push(<em key={key}>{parseInline(token.text, onOpenLocalFile)}</em>); break;
      case "del": nodes.push(<del className="md-del" key={key}>{parseInline(token.text, onOpenLocalFile)}</del>); break;
      case "link": nodes.push(linkNode(token.href, token.label, key, token.bare)); break;
      case "file": nodes.push(fileNode(token.path, token.label, key, onOpenLocalFile)); break;
    }
  }
  return nodes;
}

/** A link to a local file: a button that opens the panel's preview when the panel can open one,
 * otherwise the label alone, as any other link that is not a web address. The path itself stays in
 * the button's tooltip, never in the label, and never reaches a reply that cannot open it. */
function fileNode(path: string, label: string, key: number, onOpenLocalFile?: OpenLocalFile): React.ReactNode {
  if (!onOpenLocalFile) return <span key={key}>{label}</span>;
  return (
    <button
      type="button"
      className="md-file-link"
      key={key}
      title={path}
      data-local-file-path={path}
      aria-label={label + " · " + PREVIEW_ACTION}
      onClick={(event) => {
        event.preventDefault();
        onOpenLocalFile(path, event.currentTarget);
      }}
    >
      {label}
    </button>
  );
}

function linkNode(href: string, label: string, key: number, bare = false): React.ReactNode {
  if (!/^(https?:|mailto:)/i.test(href)) return <span key={key}>{label}</span>;
  return (
    <a
      className={bare ? "md-link md-link-bare" : "md-link"}
      key={key}
      href={href}
      title={href}
      rel="noopener noreferrer"
      onClick={(event) => {
        // Links open in a new tab (not the current page): the panel is a reading surface.
        event.preventDefault();
        void window.piBrowser.tabs.create(href);
      }}
    >
      {label}
    </a>
  );
}
