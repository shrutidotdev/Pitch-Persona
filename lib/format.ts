// The small slice of markdown chat models still send, turned into styled text.
// No HTML is ever produced from model output, so nothing it writes can inject markup.

export interface Span {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
}

/** "# Title" becomes a bold line; "- item" and "* item" become "• item". */
export function normalizeLines(text: string): string[] {
  return text.split("\n").map((line) =>
    line.replace(/^\s*#{1,6}\s+(.+)$/, "**$1**").replace(/^(\s*)[-*]\s+/, "$1• ")
  );
}

/** **bold**, *italic* and `code` within one line; everything else stays plain. */
export function parseInline(line: string): Span[] {
  const spans: Span[] = [];
  const pattern = /\*\*(.+?)\*\*|`([^`]+)`|(?<![\w*])\*(?!\s)([^*\n]+?)\*(?![\w*])/g;
  let last = 0;
  for (const m of line.matchAll(pattern)) {
    if (m.index > last) spans.push({ text: line.slice(last, m.index) });
    if (m[1] !== undefined) spans.push({ text: m[1], bold: true });
    else if (m[2] !== undefined) spans.push({ text: m[2], code: true });
    else spans.push({ text: m[3], italic: true });
    last = m.index + m[0].length;
  }
  if (last < line.length) spans.push({ text: line.slice(last) });
  return spans;
}
