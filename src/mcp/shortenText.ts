/** Shortens a text to a number of characters without cutting what stands beside a long value. */

/** A line is cut only down to this length, so that its beginning still says what it holds. */
const MIN_LINE_CHARS = 200;
/** Share of the space for the last lines. */
const TAIL_SHARE = 0.2;

export interface ShortenedText {
  readonly text: string;
  /** Lines of the original that are shown, at least in part. */
  readonly shownLines: number;
  readonly lines: number;
}

const cutLine = (line: string, limit: number): string => {
  if (line.length <= limit) return line;
  const most = Math.max(1, limit - 24);
  // An emoji takes two units: a cut between them leaves two unreadable ones.
  const keep = most - (/[\uD800-\uDBFF]/.test(line[most - 1]!) ? 1 : 0);
  return `${line.slice(0, keep)}... (+${line.length - keep} characters)`;
};

/** The largest line length at which all lines together fit into `limit`, or undefined when they do not fit at MIN_LINE_CHARS. */
function lineLimit(lines: readonly string[], limit: number): number | undefined {
  const size = (width: number) => lines.reduce((sum, line) => sum + Math.min(line.length, width) + 1, -1);
  if (size(MIN_LINE_CHARS) > limit) return undefined;
  let low = MIN_LINE_CHARS;
  let high = limit;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (size(middle) <= limit) low = middle; else high = middle - 1;
  }
  return low;
}

/** Long lines are cut first, all to the same length. When that is not enough, the first and the last lines stay. */
export function shortenText(text: string, limit: number): ShortenedText {
  const lines = text.split("\n");
  if (text.length <= limit) return { text, shownLines: lines.length, lines: lines.length };
  const width = lineLimit(lines, limit);
  if (width !== undefined) return { text: lines.map((line) => cutLine(line, width)).join("\n"), shownLines: lines.length, lines: lines.length };
  const short = lines.map((line) => cutLine(line, MIN_LINE_CHARS));
  const take = (source: readonly string[], space: number): number => {
    let used = 0;
    let count = 0;
    while (count < source.length && used + source[count]!.length + 1 <= space) { used += source[count]!.length + 1; count += 1; }
    return count;
  };
  const tail = take([...short].reverse(), Math.floor(limit * TAIL_SHARE));
  const tailLines = tail > 0 ? short.slice(-tail) : [];
  const gap = 40;
  const head = Math.max(1, take(short, limit - tailLines.join("\n").length - gap));
  const left = lines.length - head - tail;
  return {
    text: [...short.slice(0, head), `... ${left} lines left out ...`, ...tailLines].join("\n"),
    shownLines: head + tail,
    lines: lines.length,
  };
}

/** The largest length per text at which texts of these lengths fit into `total` together. */
export function fairLimit(lengths: readonly number[], total: number): number {
  let space = total;
  const sorted = [...lengths].sort((a, b) => a - b);
  for (const [index, length] of sorted.entries()) {
    const share = Math.floor(space / (sorted.length - index));
    if (length > share) return share;
    space -= length;
  }
  return Infinity;
}
