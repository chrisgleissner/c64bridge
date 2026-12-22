/** Reads one or more sections of a served Markdown document, named by the #fragment of its URI. */

interface Heading {
  readonly line: number;
  readonly level: number;
  readonly title: string;
  readonly id?: string;
}

function headingsOf(lines: readonly string[]): Heading[] {
  const headings: Heading[] = [];
  let fence: string | undefined;
  for (const [line, text] of lines.entries()) {
    const mark = /^\s*(```+|~~~+)/.exec(text)?.[1];
    if (mark) {
      if (fence === undefined) fence = mark;
      else if (mark.startsWith(fence)) fence = undefined;
      continue;
    }
    const match = fence === undefined ? /^(#{1,6})\s+(.+?)\s*$/.exec(text) : null;
    if (!match) continue;
    const id = /\{#([\w-]+)\}\s*$/.exec(match[2]!)?.[1];
    headings.push({ line, level: match[1]!.length, title: match[2]!.replace(/\s*\{#[\w-]+\}\s*$/, "").trim(), ...(id ? { id } : {}) });
  }
  return headings;
}

const slug = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");

const plainTitle = (heading: Heading): string => heading.title.replace(/`/g, "");

/** A document up to this size is returned whole when the named section does not exist. */
export const WHOLE_DOCUMENT_CHARS = 16_000;

/** The heading a name means: its id, its title, its number, or the start of its title with or without the number. */
function findHeading(headings: readonly Heading[], name: string): Heading | undefined {
  const wanted = slug(name.replace(/\{#[\w-]+\}/, ""));
  if (!wanted) return undefined;
  const titles = headings.map((heading) => ({ heading, full: slug(heading.title), plain: slug(heading.title.replace(/^\w{1,2}\.\s+/, "")) }));
  const exact = titles.find(({ heading, full, plain }) => heading.id === wanted || full === wanted || plain === wanted);
  if (exact) return exact.heading;
  return titles.find(({ full, plain }) => full.startsWith(`${wanted}-`) || plain.startsWith(`${wanted}-`))?.heading;
}

function decode(fragment: string): string {
  try { return decodeURIComponent(fragment); } catch { return fragment; }
}

/**
 * The part of a document that a fragment names: the document title, its opening paragraph, a line with
 * the sections that were left out, and the section itself. "#1,4,5" names several sections. An unknown
 * name returns the whole document with a note, or, for a document of more than WHOLE_DOCUMENT_CHARS, its opening and the
 * names of all sections.
 */
export function readDocumentSections(text: string, fragment: string): { text: string; found: boolean } {
  const name = decode(fragment).trim();
  const lines = text.split("\n");
  const headings = headingsOf(lines);
  const [first] = headings;
  const title = first?.level === 1 ? first : undefined;
  const nextHeading = headings.find((heading) => heading !== title)?.line ?? lines.length;
  // A skill has no title; what precedes its first heading is front matter.
  const opening = title ? lines.slice(title.line + 1, nextHeading).join("\n").trim() : "";
  const topLevel = Math.min(...headings.filter((heading) => heading !== title).map(({ level }) => level));
  const whole = findHeading(headings, name);
  const chosen = whole ? [whole] : name.split(",").map((part) => findHeading(headings, part));
  if (chosen.length === 0 || chosen.some((heading) => heading === undefined)) {
    const sections = headings.filter((heading) => heading !== title && heading.level === topLevel).map(plainTitle);
    if (text.length <= WHOLE_DOCUMENT_CHARS || sections.length < 2) {
      return { text: `> This document has no section "${name}"; here is the whole document.\n\n${text}`, found: false };
    }
    return {
      text: [
        `> This document has no section "${name}". It has ${Math.round(text.length / 1000)} KB, so here are its opening and its sections (read one with #name, all without #): ${sections.join("; ")}.`,
        ...(title ? [lines[title.line]!] : []), ...(opening ? [opening] : []),
      ].join("\n\n"),
      found: false,
    };
  }
  const ranges = [...new Set(chosen as Heading[])]
    // The title alone stands for the opening; a section inside another chosen one is not repeated.
    .filter((heading) => heading !== title)
    .map((heading) => ({ heading, end: headings.find(({ line, level }) => line > heading.line && level <= heading.level)?.line ?? lines.length }))
    .filter((range, _index, all) => !all.some((other) => other !== range && other.heading.line <= range.heading.line && other.end >= range.end))
    .sort((a, b) => a.heading.line - b.heading.line);
  const omitted = headings
    .filter((heading) => heading !== title && heading.level === topLevel)
    .filter(({ line }) => !ranges.some(({ heading, end }) => line >= heading.line && line < end))
    .map(plainTitle);
  return {
    text: [
      ...(title ? [lines[title.line]!] : []),
      ...(opening ? [ranges.length > 0 ? opening.split(/\n\s*\n/)[0]! : opening] : []),
      ...(omitted.length > 0 ? [`> Sections left out (read one with #name, all without #): ${omitted.join("; ")}.`] : []),
      ...ranges.map(({ heading, end }) => lines.slice(heading.line, end).join("\n").trim()),
    ].join("\n\n"),
    found: true,
  };
}
