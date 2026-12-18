// Table rows of the agent panel's Markdown. GFM splits a row at every pipe that is not escaped,
// even one inside an inline code span, and drops the cells beyond the header. Models quote button
// labels and command lines in table cells (`已选 0 项 | 全选 | 删除`), so this parser keeps a pipe
// inside a code span in its cell and folds a row that is still too wide into the header's columns.

/** Cells of one table row, given the text between the row's outer pipes. */
export function splitTableRow(inner: string): string[] {
  const cells: string[] = [];
  let cell = "";
  for (let index = 0; index < inner.length; index += 1) {
    const char = inner[index]!;
    if (char === "\\" && inner[index + 1] === "|") {
      cell += "|";
      index += 1;
    } else if (char === "|") {
      cells.push(cell.trim());
      cell = "";
    } else if (char === "`") {
      // An unclosed backtick is text: while a row streams, its code span is open for a moment.
      const end = inner.indexOf("`", index + 1);
      if (end === -1) {
        cell += char;
      } else {
        cell += inner.slice(index, end + 1);
        index = end;
      }
    } else {
      cell += char;
    }
  }
  cells.push(cell.trim());
  return cells;
}

/** A row with more cells than the header keeps its first cells and joins the rest into the last
 * header column, so no column appears without a header. A shorter row is returned unchanged. */
export function fitTableRow(cells: string[], width: number): string[] {
  if (cells.length <= width) return cells;
  return [...cells.slice(0, width - 1), cells.slice(width - 1).join(" | ")];
}

/** A cell as Markdown table source: a pipe in it is escaped, so other GFM renderers keep it in
 * the cell when the copied table is pasted. */
export function tableSourceCell(cell: string): string {
  return cell.replace(/\\?\|/g, "\\|");
}
