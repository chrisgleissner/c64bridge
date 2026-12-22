/**
 * Reads a served document, whole or by the parts that the #fragment of its URI names. A client keeps what it read in its
 * context, so a long document read without a fragment answers with its opening and the names of its parts.
 */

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

/** A document up to this size is returned whole without a fragment. */
export const WHOLE_DOCUMENT_CHARS = 4_000;
/** A document up to this size fills the space with its first sections instead of only naming them; a skill always does. */
const FILLED_DOCUMENT_CHARS = 8_000;
/** A named section above this size with subsections answers with its opening and their names. */
export const WHOLE_SECTION_CHARS = 8_000;
/** Names of left-out sections that a section read repeats; longer lists are in the answer without a fragment. */
const OMITTED_NAMES_CHARS = 300;
/** The fragment that returns the whole document. */
const ALL = "all";
const HOW_TO_READ = "Read a section with #number or #name, several with commas, all with #all";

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

interface Section {
  readonly heading: Heading;
  readonly end: number;
}

interface Outline {
  readonly lines: readonly string[];
  readonly headings: readonly Heading[];
  readonly title?: Heading;
  readonly opening: string;
  /** The headings of the highest level below the title. */
  readonly sections: readonly Section[];
}

function outlineOf(text: string): Outline {
  const lines = text.split("\n");
  const headings = headingsOf(lines);
  const title = headings[0]?.level === 1 ? headings[0] : undefined;
  const below = headings.filter((heading) => heading !== title);
  const topLevel = Math.min(...below.map(({ level }) => level));
  return {
    lines,
    headings,
    ...(title ? { title } : {}),
    // A skill has no title; what precedes its first heading is front matter.
    opening: title ? lines.slice(title.line + 1, below[0]?.line ?? lines.length).join("\n").trim() : "",
    sections: below.filter(({ level }) => level === topLevel).map((heading) => ({ heading, end: endOf(heading, headings, lines) })),
  };
}

const endOf = (heading: Heading, headings: readonly Heading[], lines: readonly string[]): number =>
  headings.find(({ line, level }) => line > heading.line && level <= heading.level)?.line ?? lines.length;

const sectionText = ({ lines }: Outline, { heading, end }: Section): string => lines.slice(heading.line, end).join("\n").trim();

const kilobytes = (characters: number): string => `${(characters / 1000).toFixed(1)} KB`;

/** `1. Raster IRQ (7.5 KB); 2. Sprites (3.1 KB)` */
const namesWithSizes = (outline: Outline, sections: readonly Section[]): string =>
  sections.map((section) => `${plainTitle(section.heading)} (${kilobytes(sectionText(outline, section).length)})`).join("; ");

/** A long document without a fragment: its opening, as many first sections as fit when `fill` is set, and the names of the others. */
function shortDocument(outline: Outline, characters: number, fill: boolean): string {
  const { title, opening, sections, lines } = outline;
  const head = title ? [lines[title.line]!, ...(opening ? [opening] : [])] : [];
  const shown: string[] = [];
  let rest = sections;
  const note = (): string => `> The document has ${kilobytes(characters)}. ${HOW_TO_READ}. ${shown.length > 0 ? "Not shown here" : "Sections"}: ${namesWithSizes(outline, rest)}.`;
  while (fill && rest.length > 0) {
    const next = sectionText(outline, rest[0]!);
    if ([...head, ...shown, next, ...(rest.length > 1 ? [note()] : [])].join("\n\n").length > WHOLE_DOCUMENT_CHARS) break;
    shown.push(next);
    rest = rest.slice(1);
  }
  return [...head, ...shown, ...(rest.length > 0 ? [note()] : [])].join("\n\n");
}

/** A section, or its opening and the names of its subsections when it is long. */
function shownSection(outline: Outline, section: Section): string {
  const text = sectionText(outline, section);
  if (text.length <= WHOLE_SECTION_CHARS) return text;
  const inside = outline.headings.filter(({ line }) => line > section.heading.line && line < section.end);
  const level = Math.min(...inside.map((heading) => heading.level));
  const parts = inside.filter((heading) => heading.level === level).map((heading) => ({ heading, end: endOf(heading, outline.headings, outline.lines) }));
  if (parts.length < 2) return text;
  return `${outline.lines.slice(section.heading.line, parts[0]!.heading.line).join("\n").trim()}\n\n> This section has ${kilobytes(text.length)}. Read its parts with #name: ${namesWithSizes(outline, parts)}.`;
}

/** What `resources/read` returns for a Markdown document. `fill`: see shortDocument. */
export function readDocument(text: string, fragment: string | undefined, fill = text.length <= FILLED_DOCUMENT_CHARS): { text: string; found: boolean } {
  if (fragment) return readDocumentSections(text, fragment);
  if (text.length <= WHOLE_DOCUMENT_CHARS) return { text, found: true };
  const outline = outlineOf(text);
  return { text: outline.sections.length < 2 ? text : shortDocument(outline, text.length, fill), found: true };
}

/**
 * The part of a document that a fragment names: the document title, its opening paragraph, a line with
 * the sections that were left out, and the section itself. "#1,4,5" names several sections, "#all" the whole document.
 * An unknown name returns the document as without a fragment, with a note.
 */
export function readDocumentSections(text: string, fragment: string): { text: string; found: boolean } {
  const name = decode(fragment).trim();
  if (name.toLowerCase() === ALL) return { text, found: true };
  const outline = outlineOf(text);
  const { lines, headings, title, opening } = outline;
  const whole = findHeading(headings, name);
  const chosen = whole ? [whole] : name.split(",").map((part) => findHeading(headings, part));
  if (chosen.length === 0 || chosen.some((heading) => heading === undefined)) {
    return { text: `> This document has no section "${name}".\n\n${readDocument(text, undefined).text}`, found: false };
  }
  const ranges = [...new Set(chosen as Heading[])]
    // The title alone stands for the opening; a section inside another chosen one is not repeated.
    .filter((heading) => heading !== title)
    .map((heading) => ({ heading, end: endOf(heading, headings, lines) }))
    .filter((range, _index, all) => !all.some((other) => other !== range && other.heading.line <= range.heading.line && other.end >= range.end))
    .sort((a, b) => a.heading.line - b.heading.line);
  const omitted = outline.sections
    .filter(({ heading: { line } }) => !ranges.some(({ heading, end }) => line >= heading.line && line < end))
    .map(({ heading }) => plainTitle(heading));
  const names = omitted.join("; ");
  return {
    text: [
      ...(title ? [lines[title.line]!] : []),
      ...(opening ? [ranges.length > 0 ? opening.split(/\n\s*\n/)[0]! : opening] : []),
      ...(omitted.length === 0 ? [] : [names.length <= OMITTED_NAMES_CHARS
        ? `> Other sections (read one with #name, all with #all): ${names}.`
        : `> ${omitted.length} other sections; the URI without # lists them.`]),
      ...ranges.map((range) => shownSection(outline, range)),
    ].join("\n\n"),
    found: true,
  };
}

/** The blocks of a YAML file: its keys without indentation. */
function yamlBlocks(lines: readonly string[]): Array<{ name: string; from: number; to: number }> {
  const starts = lines.flatMap((line, index) => {
    const name = /^([\w-]+):/.exec(line)?.[1];
    return name ? [{ name, from: index + 1 }] : [];
  });
  return starts.map(({ name, from }, index) => ({ name, from, to: (starts[index + 1]?.from ?? lines.length + 1) - 1 }));
}

/**
 * What `resources/read` returns for a source file, a score or another file that is not Markdown: the whole file when it is
 * short or with #all, the lines of #120-160, the YAML blocks of #instruments,patterns, and else the first lines with a note.
 */
export function readFileParts(text: string, fragment: string | undefined, yaml: boolean): { text: string; found: boolean } {
  const name = decode(fragment ?? "").trim();
  if (name.toLowerCase() === ALL || (!name && text.length <= WHOLE_DOCUMENT_CHARS)) return { text, found: true };
  const lines = text.split("\n");
  const blocks = yaml ? yamlBlocks(lines) : [];
  const parts = name.split(",").map((part) => {
    const range = /^(\d+)(?:-(\d+))?$/.exec(part.trim());
    if (range) return { from: Number(range[1]), to: Number(range[2] ?? range[1]) };
    return blocks.find((block) => block.name === part.trim());
  });
  if (name && parts.every((part) => part !== undefined && part.from >= 1 && part.from <= lines.length && part.to >= part.from)) {
    return { text: parts.map((part) => lines.slice(part!.from - 1, part!.to).join("\n")).join("\n"), found: true };
  }
  const named = blocks.filter(({ from, to }) => to > from);
  // A comment, so that a copied part stays a valid file.
  const note = [
    yaml ? "#" : ";",
    ...(name ? [`This file has no part "${name}".`] : []),
    `The file has ${lines.length} lines and ${kilobytes(text.length)}. Read lines with #120-160${named.length > 0 ? `, blocks with ${named.map((block) => `#${block.name} (lines ${block.from}-${block.to})`).join(", ")}` : ""}, everything with #all.`,
  ].join(" ");
  if (text.length <= WHOLE_DOCUMENT_CHARS) return { text: `${note}\n\n${text}`, found: false };
  let end = text.lastIndexOf("\n", WHOLE_DOCUMENT_CHARS - note.length - 2);
  if (end < 0) end = WHOLE_DOCUMENT_CHARS - note.length - 2;
  return { text: `${note}\n\n${text.slice(0, end)}`, found: !name };
}
