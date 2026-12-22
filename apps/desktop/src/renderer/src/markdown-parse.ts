// The Markdown subset's parser, shared by the panel's renderer (Markdown.tsx) and the replay export
// (replay-export.ts). Supported: headings h1–h3, paragraphs, unordered/ordered/task lists, fenced
// code blocks, blockquotes, horizontal rules and simple tables; inline code, bold, italic,
// strikethrough, links and bare URLs. Pure functions over strings, so plain Node can load it for tests.

import { fitTableRow, splitTableRow } from "./markdown-table";

export type ListItem = { text: string; checked?: boolean };

/** One block of the supported Markdown subset. */
export type Block =
  | { type: "heading"; level: 1 | 2 | 3; text: string }
  | { type: "paragraph"; lines: string[] }
  | { type: "code"; lang: string; code: string }
  | { type: "list"; ordered: boolean; items: ListItem[] }
  | { type: "quote"; lines: string[] }
  | { type: "hr" }
  | { type: "table"; header: string[]; rows: string[][] };

const FENCE = /^\s*```(\w*)\s*$/;
const HEADING = /^(#{1,3})\s+(.*)$/;
const HR = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const UL = /^\s*[-*+]\s+(.*)$/;
const OL = /^\s*(\d+)[.)]\s+(.*)$/;
const TASK = /^\[([ xX])\]\s+(.*)$/;
const QUOTE = /^\s*>\s?(.*)$/;
const TABLE_ROW = /^\s*\|(.+)\|\s*$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

/** The message's blocks in order. */
export function parseBlocks(text: string): Block[] {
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

/** One inline token of the supported subset: code spans win over everything (their content is
 * literal), then bold, italic, strikethrough, links and bare URLs. `strong`, `em` and `del` carry
 * their inner text for another pass. */
export type InlineToken =
  | { kind: "text" | "code" | "strong" | "em" | "del"; text: string }
  | { kind: "link"; href: string; label: string; bare: boolean };

/** Inline pass over one line; only http(s) addresses become links, a bare URL as the same link. */
export function parseInlineTokens(text: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  const pattern = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\n]+\*)|(~~[^~\n]+~~)|(\[[^\]]+\]\(([^)\s]+)\))|(https?:\/\/[^\s<>()[\]`'“”‘’，。；：！？、]+)/g;
  let last = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const raw = match[0]!;
    const token = trimUrlEnd(raw);
    if (match.index > last) tokens.push({ kind: "text", text: text.slice(last, match.index) });
    if (token.startsWith("`")) tokens.push({ kind: "code", text: token.slice(1, -1) });
    else if (token.startsWith("**")) tokens.push({ kind: "strong", text: token.slice(2, -2) });
    else if (token.startsWith("*")) tokens.push({ kind: "em", text: token.slice(1, -1) });
    else if (token.startsWith("~~")) tokens.push({ kind: "del", text: token.slice(2, -2) });
    else if (token.startsWith("[")) tokens.push({ kind: "link", href: match[6] ?? "", label: /\[([^\]]+)\]/.exec(token)?.[1] ?? token, bare: false });
    else tokens.push({ kind: "link", href: token, label: token, bare: true });
    // Sentence punctuation right after a bare URL belongs to the sentence, not the address.
    if (raw.length > token.length) tokens.push({ kind: "text", text: raw.slice(token.length) });
    last = match.index + raw.length;
  }
  if (last < text.length) tokens.push({ kind: "text", text: text.slice(last) });
  return tokens;
}

/** Sentence punctuation right after a bare URL belongs to the sentence, not the address. */
function trimUrlEnd(token: string): string {
  return /^https?:\/\//.test(token) ? token.replace(/[.,;:!?]+$/, "") : token;
}
