// Wrapping text to a column count. Pure.

const segment = (text, cls) => ({ text, cls });
const length = (line) => line.reduce((sum, part) => sum + [...part.text].length, 0);

/** Splits `text` into pieces of at most `width` characters, preferably after a space. */
export function wrapWords(text, width) {
  if (width < 1) throw new Error(`cannot wrap to ${width} columns`);
  const pieces = [];
  let rest = text;
  while ([...rest].length > width) {
    const characters = [...rest];
    const space = characters.slice(0, width + 1).lastIndexOf(" ");
    const cut = space > 0 ? space : width;
    pieces.push(characters.slice(0, cut).join("").trimEnd());
    rest = characters.slice(space > 0 ? cut + 1 : cut).join("");
  }
  pieces.push(rest);
  return pieces;
}

/** A string literal in pieces: one per escaped newline, each wrapped to `width`. Nothing is removed or added. */
function literalPieces(literal, width) {
  const parts = literal.split(/(?<=\\n)/);
  return parts.flatMap((part) => {
    const pieces = [];
    let rest = [...part];
    while (rest.length > width) {
      const space = rest.slice(0, width).lastIndexOf(" ");
      const cut = space > width / 3 ? space + 1 : width;
      pieces.push(rest.slice(0, cut).join(""));
      rest = rest.slice(cut);
    }
    pieces.push(rest.join(""));
    return pieces;
  });
}

/** `value` pretty-printed with two-space indentation. `path` of a line names the keys that lead to it. */
export function jsonLines(value, { columns = 80 } = {}) {
  const lines = [];
  const walk = (node, indent, key, comma, trail) => {
    const pad = " ".repeat(indent);
    const head = key === undefined ? [segment(pad, "punct")] : [segment(pad, "punct"), segment(JSON.stringify(key), "key"), segment(": ", "punct")];
    const push = (line) => lines.push(Object.assign(line, { path: trail }));
    if (node !== null && typeof node === "object") {
      const array = Array.isArray(node);
      const entries = array ? node.map((item) => [undefined, item]) : Object.entries(node);
      const [open, close] = array ? ["[", "]"] : ["{", "}"];
      if (entries.length === 0) {
        push([...head, segment(`${open}${close}${comma}`, "punct")]);
        return;
      }
      push([...head, segment(open, "punct")]);
      entries.forEach(([name, item], i) => walk(item, indent + 2, name, i < entries.length - 1 ? "," : "", [...trail, name ?? i]));
      push([segment(`${pad}${close}${comma}`, "punct")]);
      return;
    }
    const literal = JSON.stringify(node);
    const whole = [...head, segment(literal, "value"), segment(comma, "punct")];
    const multiline = literal.includes("\\n");
    if (length(whole) <= columns && !multiline) {
      push(whole);
      return;
    }
    // The value moves to its own lines below the key when it does not fit beside it.
    let inner = indent;
    if (key !== undefined) {
      push([segment(pad, "punct"), segment(JSON.stringify(key), "key"), segment(":", "punct")]);
      inner = indent + 1;
    }
    const width = Math.max(8, columns - inner - 2);
    const pieces = literalPieces(literal, width);
    pieces.forEach((piece, i) => {
      // Continuation lines line up behind the opening quote.
      push([segment(" ".repeat(inner + (i > 0 ? 1 : 0)), "punct"), segment(piece, "value"), segment(i === pieces.length - 1 ? comma : "", "punct")]);
    });
  };
  walk(value, 0, undefined, "", []);
  return lines;
}

export const moreLines = (n) => `... +${n} ${n === 1 ? "line" : "lines"}`;

/** At most `max` lines; the rest are summarised as "... +N lines" (SPEC.md section 7.5). */
export function limitLines(lines, max) {
  if (lines.length <= max) return lines;
  const kept = lines.slice(0, Math.max(1, max - 1));
  return [...kept, [segment(moreLines(lines.length - kept.length), "more")]];
}

/**
 * The lines of a text that surround the lines containing one of `needles`, with the rest summarised. Returns
 * [{ text, index }] where `index` is the line number in the text, and { more: n } for summaries.
 */
export function excerpt(text, needles, { before = 2, after = 2, max = 9 } = {}) {
  const all = text.split("\n");
  const hits = needles.map((needle) => {
    // The last occurrence: on a C64 screen the program output is below the earlier text.
    const index = all.findLastIndex((line) => line.includes(needle));
    if (index < 0) throw new Error(`the recorded text does not contain ${JSON.stringify(needle)}`);
    return index;
  });
  let from = Math.max(0, Math.min(...hits) - before);
  let to = Math.min(all.length, Math.max(...hits) + after + 1);
  const size = () => to - from + (from > 0 ? 1 : 0) + (to < all.length ? 1 : 0);
  while (size() > max && to - 1 > Math.max(...hits)) to -= 1;
  while (size() > max && from < Math.min(...hits)) from += 1;
  return [
    ...(from > 0 ? [{ more: from }] : []),
    ...all.slice(from, to).map((line, i) => ({ text: line, index: from + i })),
    ...(to < all.length ? [{ more: all.length - to }] : []),
  ];
}
