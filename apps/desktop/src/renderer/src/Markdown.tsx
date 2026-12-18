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
import { fitTableRow, splitTableRow, tableSourceCell } from "./markdown-table";

type ListItem = { text: string; checked?: boolean };

type Block =
  | { type: "heading"; level: 1 | 2 | 3; text: string }
  | { type: "paragraph"; lines: string[] }
  | { type: "code"; lang: string; code: string }
  | { type: "list"; ordered: boolean; items: ListItem[] }
  | { type: "quote"; lines: string[] }
  | { type: "hr" }
  | { type: "table"; header: string[]; rows: string[][] };

type TableBlock = Extract<Block, { type: "table" }>;

/** A code block longer than this gets a fold toggle; short blocks never need one. */
const CODE_FOLD_LINES = 10;

const CODE_EXTENSIONS: Record<string, string> = {
  js: "js", javascript: "js", mjs: "js", cjs: "js", ts: "ts", typescript: "ts", jsx: "jsx", tsx: "tsx",
  python: "py", py: "py", bash: "sh", sh: "sh", shell: "sh", zsh: "sh", console: "sh",
  json: "json", html: "html", css: "css", md: "md", markdown: "md", yaml: "yaml", yml: "yaml",
  toml: "toml", rust: "rs", go: "go", java: "java", c: "c", cpp: "cpp", sql: "sql", xml: "xml",
};

export function Markdown({ text }: { text: string }) {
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
        <MdBlock key={index} block={block} onExpandTable={expandTable} />
      ))}
      {expandedTable && tableLayer
        ? createPortal(<MdTableDialog block={expandedTable} onClose={closeTable} />, tableLayer)
        : null}
    </div>
  );
}

function MdBlock({ block, onExpandTable }: { block: Block; onExpandTable: (block: TableBlock, trigger: HTMLElement) => void }) {
  switch (block.type) {
    case "heading": {
      const Tag = (`h${block.level}`) as "h1" | "h2" | "h3";
      return (
        <>
          <Tag className={`md-h${block.level}`}>{parseInline(block.text)}</Tag>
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
                {parseInline(line)}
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
          <li key={index}>{parseInline(item.text)}</li>
        ) : (
          <li key={index} className="md-task">
            <span className={`md-task-box${item.checked ? " done" : ""}`} role="img" aria-label={item.checked ? t("已完成", "Completed") : t("未完成", "Unfinished")}>
              {item.checked ? <PanelIcon name="check" /> : null}
            </span>
            <span>{parseInline(item.text)}</span>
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
              <p key={index}>{parseInline(line)}</p>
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
          <MdTable block={block} onExpand={onExpandTable} />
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
            title={t("下载代码", "Download code")}
            aria-label={t("下载代码", "Download code")}
            onClick={() => downloadText(codeFileName(lang), code)}
          >
            <PanelIcon name="download" />
            {t("下载", "Download")}</button>
          <button className="md-code-action" title={t("复制代码", "Copy code")} aria-label={t("复制代码", "Copy code")} onClick={copy}>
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

function MdTable({ block, onExpand }: { block: TableBlock; onExpand: (block: TableBlock, trigger: HTMLElement) => void }) {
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
        <MdTableBody block={block} />
      </div>
    </div>
  );
}

function MdTableBody({ block }: { block: TableBlock }) {
  return (
    <table className="md-table">
      <thead>
        <tr>
          {block.header.map((cell, index) => (
            <th key={index}>{parseInline(cell)}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {block.rows.map((row, rowIndex) => (
          <tr key={rowIndex}>
            {row.map((cell, cellIndex) => (
              <td key={cellIndex}>{parseInline(cell)}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function MdTableDialog({ block, onClose }: { block: TableBlock; onClose: () => void }) {
  const dialog = useRef<HTMLDivElement | null>(null);
  const closeButton = useRef<HTMLButtonElement | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    closeButton.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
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
              {t("下载", "Download")}</button>
            <button className="md-code-action" title={t("复制表格", "Copy table")} aria-label={t("复制表格", "Copy table")} onClick={copy}>
              <PanelIcon name={copied ? "check" : "copy"} />
              {copied ? t("已复制", "Copied") : t("复制表格", "Copy table")}
            </button>
            <button ref={closeButton} className="md-code-action" title={t("关闭", "Close")} aria-label={t("关闭", "Close")} onClick={onClose}>
              <PanelIcon name="close" />
            </button>
          </div>
        </div>
        <div className="md-table-dialog-scroll">
          <MdTableBody block={block} />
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

const FENCE = /^\s*```(\w*)\s*$/;
const HEADING = /^(#{1,3})\s+(.*)$/;
const HR = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const UL = /^\s*[-*+]\s+(.*)$/;
const OL = /^\s*(\d+)[.)]\s+(.*)$/;
const TASK = /^\[([ xX])\]\s+(.*)$/;
const QUOTE = /^\s*>\s?(.*)$/;
const TABLE_ROW = /^\s*\|(.+)\|\s*$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function parseBlocks(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let index = 0;
  const takeWhile = (test: (line: string) => boolean): string[] => {
    const out: string[] = [];
    while (index < lines.length && test(lines[index]!)) out.push(lines[index++]!);
    return out;
  };

  while (index < lines.length) {
    const line = lines[index]!;
    if (!line.trim()) {
      index += 1;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const lang = fence[1] ?? "";
      index += 1;
      const body: string[] = [];
      // An unclosed fence degrades to "rest of the message is code".
      while (index < lines.length && !FENCE.test(lines[index]!)) body.push(lines[index++]!);
      if (index < lines.length) index += 1;
      blocks.push({ type: "code", lang, code: body.join("\n") });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ type: "heading", level: Math.min(3, heading[1]!.length) as 1 | 2 | 3, text: heading[2]!.trim() });
      index += 1;
      continue;
    }

    if (HR.test(line)) {
      blocks.push({ type: "hr" });
      index += 1;
      continue;
    }

    if (TABLE_ROW.test(line) && index + 1 < lines.length && TABLE_SEP.test(lines[index + 1]!)) {
      const header = splitRow(line);
      index += 2;
      const rows = takeWhile((candidate) => TABLE_ROW.test(candidate)).map((candidate) => fitTableRow(splitRow(candidate), header.length));
      blocks.push({ type: "table", header, rows });
      continue;
    }

    if (QUOTE.test(line)) {
      const quoted = takeWhile((candidate) => QUOTE.test(candidate)).map((row) => QUOTE.exec(row)![1] ?? "");
      blocks.push({ type: "quote", lines: quoted });
      continue;
    }

    if (UL.test(line)) {
      const items = takeWhile((candidate) => UL.test(candidate)).map((row) => {
        const text = UL.exec(row)![1] ?? "";
        const task = TASK.exec(text);
        return task ? { text: task[2] ?? "", checked: task[1] !== " " } : { text };
      });
      blocks.push({ type: "list", ordered: false, items });
      continue;
    }

    if (OL.test(line)) {
      const items = takeWhile((candidate) => OL.test(candidate)).map((row) => ({ text: OL.exec(row)![2] ?? "" }));
      blocks.push({ type: "list", ordered: true, items });
      continue;
    }

    // Paragraph: consecutive plain lines until a blank line or another block start.
    const start = index;
    while (index < lines.length && lines[index]!.trim() && !startsBlock(lines[index]!)) index += 1;
    // Guard: a line that starts a block we did not match is still emitted as text, not dropped.
    if (index === start) index += 1;
    blocks.push({ type: "paragraph", lines: lines.slice(start, index) });
  }
  return blocks;
}

function startsBlock(line: string): boolean {
  return FENCE.test(line) || HEADING.test(line) || HR.test(line) || UL.test(line) || OL.test(line) || QUOTE.test(line) || TABLE_ROW.test(line);
}

function splitRow(line: string): string[] {
  return splitTableRow(TABLE_ROW.exec(line)?.[1] ?? line);
}

/** Inline pass: code spans win over everything (their content is literal), then bold, italic,
 * strikethrough, links and bare URLs. Anything else stays text; React escapes it. Only
 * http(s)/mailto links become anchors; a bare URL is the same anchor in a monospace chip. */
function parseInline(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const pattern = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\n]+\*)|(~~[^~\n]+~~)|(\[[^\]]+\]\(([^)\s]+)\))|(https?:\/\/[^\s<>()[\]`'“”‘’，。；：！？、]+)/g;
  let last = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const raw = match[0]!;
    const token = trimUrlEnd(raw);
    if (match.index > last) nodes.push(text.slice(last, match.index));
    if (token.startsWith("`")) {
      nodes.push(
        <code className="md-inline-code" key={nodes.length}>
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("**")) {
      nodes.push(<strong key={nodes.length}>{parseInline(token.slice(2, -2))}</strong>);
    } else if (token.startsWith("*")) {
      nodes.push(<em key={nodes.length}>{parseInline(token.slice(1, -1))}</em>);
    } else if (token.startsWith("~~")) {
      nodes.push(<del className="md-del" key={nodes.length}>{parseInline(token.slice(2, -2))}</del>);
    } else if (token.startsWith("[")) {
      const label = /\[([^\]]+)\]/.exec(token)?.[1] ?? token;
      nodes.push(linkNode(match[6] ?? "", label, nodes.length));
    } else {
      nodes.push(linkNode(token, token, nodes.length, true));
    }
    if (raw.length > token.length) nodes.push(raw.slice(token.length));
    last = match.index + raw.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

/** Sentence punctuation right after a bare URL belongs to the sentence, not the address. */
function trimUrlEnd(token: string): string {
  return /^https?:\/\//.test(token) ? token.replace(/[.,;:!?]+$/, "") : token;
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
