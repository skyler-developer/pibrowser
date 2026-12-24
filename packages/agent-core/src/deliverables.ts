// Deliverable tools for the local mode: create_docx and create_xlsx. The agent passes structured
// content; the files are written under the session's working directory (the selected project, else
// the deliverables directory), and every produced file is
// reported so the shell can show it. Plain text, markdown and self-contained HTML go through pi's
// built-in `write` tool instead.

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { isPathInside, normalizePathSegment } from "./path-utils.js";
import { Document, HeadingLevel, Packer, Paragraph, Table, TableCell, TableRow, TextRun } from "docx";
import ExcelJS from "exceljs";
import type { ExtensionFactory, ToolDefinition } from "@earendil-works/pi-coding-agent";

export const DELIVERABLE_TOOL_NAMES = ["create_docx", "create_xlsx"] as const;

export interface DeliverableToolsOptions {
  /** Deliverables directory; every path is resolved inside it. */
  workspaceDir: string;
  /** Called with the absolute path of every file produced. */
  onFile(path: string): void;
}

type Block =
  | { type: "heading"; level: 1 | 2 | 3; text: string }
  | { type: "paragraph"; text: string }
  | { type: "bullets"; items: string[] }
  | { type: "table"; header: string[]; rows: string[][] };

interface DocxInput {
  path: string;
  title?: string;
  blocks: Block[];
}

interface XlsxInput {
  path: string;
  sheetName?: string;
  header?: (string | number)[];
  rows: (string | number | null)[][];
}

const HEADING_LEVEL = { 1: HeadingLevel.HEADING_1, 2: HeadingLevel.HEADING_2, 3: HeadingLevel.HEADING_3 } as const;

// Complex JSON schemas cannot be inferred back into parameter types, so the inputs are checked here.
const asDocxInput = (input: unknown): DocxInput => input as DocxInput;
const asXlsxInput = (input: unknown): XlsxInput => input as XlsxInput;

/** Resolves a path inside the deliverables directory and creates its parent folder. */
export async function resolveDeliverablePath(workspaceDir: string, requested: string): Promise<string> {
  const root = path.resolve(workspaceDir);
  const resolved = path.resolve(root, requested);
  if (!isPathInside(root, resolved)) throw new Error(`path must be inside ${root}: ${requested}`);
  const local = path.relative(root, resolved);
  const target = local ? path.join(root, ...local.split(path.sep).map((segment) => normalizePathSegment(segment))) : resolved;
  await mkdir(path.dirname(target), { recursive: true });
  return target;
}

async function writeDocx(workspaceDir: string, input: DocxInput): Promise<string> {
  const target = await resolveDeliverablePath(workspaceDir, input.path);
  const children: (Paragraph | Table)[] = [];
  if (input.title) children.push(new Paragraph({ text: input.title, heading: HeadingLevel.TITLE }));
  for (const block of input.blocks) {
    if (block.type === "heading") children.push(new Paragraph({ text: block.text, heading: HEADING_LEVEL[block.level] }));
    else if (block.type === "paragraph") children.push(new Paragraph({ children: [new TextRun(block.text)] }));
    else if (block.type === "bullets") {
      for (const item of block.items) children.push(new Paragraph({ text: item, bullet: { level: 0 } }));
    } else {
      const cell = (value: string, bold = false) => new TableCell({ children: [new Paragraph({ children: [new TextRun({ text: value, bold })] })] });
      const headerRow = new TableRow({ children: block.header.map((h) => cell(h, true)) });
      const bodyRows = block.rows.map((row) => new TableRow({ children: row.map((value) => cell(value)) }));
      children.push(new Table({ width: { size: 100, type: "pct" }, rows: [headerRow, ...bodyRows] }));
    }
  }
  const doc = new Document({ sections: [{ children }] });
  await Packer.toBuffer(doc).then((buffer) => writeFile(target, buffer));
  return target;
}

async function writeXlsx(workspaceDir: string, input: XlsxInput): Promise<string> {
  const target = await resolveDeliverablePath(workspaceDir, input.path);
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(input.sheetName?.slice(0, 31) || "Sheet1");
  if (input.header?.length) sheet.addRow(input.header);
  for (const row of input.rows) sheet.addRow(row);
  sheet.columns.forEach((column) => {
    let width = 10;
    for (const cell of column.values ?? []) {
      const length = String(cell ?? "").length;
      if (length > width) width = Math.min(length + 2, 60);
    }
    column.width = width;
  });
  if (input.header?.length) sheet.getRow(1).font = { bold: true };
  await workbook.xlsx.writeFile(target);
  return target;
}

const DOCX_PARAMETERS: ToolDefinition["parameters"] = {
  type: "object",
  properties: {
    path: { type: "string", description: "File path relative to the working directory, ending in .docx." },
    title: { type: "string" },
    blocks: {
      type: "array",
      description: "Document content in order.",
      items: {
        oneOf: [
          { type: "object", properties: { type: { const: "heading" }, level: { type: "integer", enum: [1, 2, 3] }, text: { type: "string" } }, required: ["type", "level", "text"] },
          { type: "object", properties: { type: { const: "paragraph" }, text: { type: "string" } }, required: ["type", "text"] },
          { type: "object", properties: { type: { const: "bullets" }, items: { type: "array", items: { type: "string" } } }, required: ["type", "items"] },
          { type: "object", properties: { type: { const: "table" }, header: { type: "array", items: { type: "string" } }, rows: { type: "array", items: { type: "array", items: { type: "string" } } } }, required: ["type", "header", "rows"] },
        ],
      },
    },
  },
  required: ["path", "blocks"],
};

const XLSX_PARAMETERS: ToolDefinition["parameters"] = {
  type: "object",
  properties: {
    path: { type: "string", description: "File path relative to the working directory, ending in .xlsx." },
    sheetName: { type: "string" },
    header: { type: "array", items: { type: ["string", "number"] } },
    rows: { type: "array", items: { type: "array", items: { type: ["string", "number", "null"] } } },
  },
  required: ["path", "rows"],
};

/** Registers create_docx and create_xlsx. Register them only in the local session. */
export function createDeliverableTools(options: DeliverableToolsOptions): ExtensionFactory {
  const done = (target: string, what: string) => {
    options.onFile(target);
    return { content: [{ type: "text" as const, text: `${what} written to ${target}` }], details: {} };
  };
  return (pi) => {
    pi.registerTool({
      name: "create_docx",
      label: "Create docx",
      description: "Writes a Word document from structured blocks (headings, paragraphs, bullet lists, tables). Use it for reports. `path` is relative to the working directory.",
      parameters: DOCX_PARAMETERS,
      async execute(_id, raw) {
        return done(await writeDocx(options.workspaceDir, asDocxInput(raw)), "docx");
      },
    });

    pi.registerTool({
      name: "create_xlsx",
      label: "Create xlsx",
      description: "Writes an Excel workbook with one sheet from a header row and data rows. Use it for structured data extracted from pages. `path` is relative to the working directory.",
      parameters: XLSX_PARAMETERS,
      async execute(_id, raw) {
        return done(await writeXlsx(options.workspaceDir, asXlsxInput(raw)), "xlsx");
      },
    });
  };
}
