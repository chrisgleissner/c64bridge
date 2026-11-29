// Small DOM helpers of the renderer.
import { wrapWords } from "./json.js";

/** `h("div", { class: "panel", style: { left: "4px" }, "data-fit": "" }, child, "text")` */
export function h(tag, attributes = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === undefined || value === false) continue;
    if (name === "style") {
      for (const [property, entry] of Object.entries(value)) element.style.setProperty(property, entry);
    } else {
      element.setAttribute(name, value === true ? "" : String(value));
    }
  }
  for (const child of children.flat(Infinity)) {
    if (child === undefined || child === null || child === false) continue;
    element.append(typeof child === "string" || typeof child === "number" ? richText(String(child)) : child);
  }
  return element;
}

export function svg(tag, attributes = {}, ...children) {
  const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, String(value));
  element.append(...children.filter(Boolean));
  return element;
}

const ARROWS = {
  "→": "M1 7H19M13 2L19 7L13 12",
  "↔": "M1 7H19M7 2L1 7L7 12M13 2L19 7L13 12",
};

/** Text with the glyphs that the vendored font subsets lack: arrows, and the shade block of screen text. */
export function richText(text) {
  const fragment = document.createDocumentFragment();
  for (const part of text.split(/([→↔▒])/)) {
    if (part === "") continue;
    if (part === "▒") {
      const shade = document.createElement("span");
      shade.className = "shade";
      fragment.append(shade);
    } else if (ARROWS[part]) {
      fragment.append(svg("svg", { class: "arrow", viewBox: "0 0 20 14", "aria-label": part }, svg("path", { d: ARROWS[part] })));
    } else {
      fragment.append(document.createTextNode(part));
    }
  }
  return fragment;
}

export function box(rect) {
  return { left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.w}px`, height: `${rect.h}px` };
}

/** The advance of one JetBrains Mono character, in em. */
export const MONO_ADVANCE = 0.6;

/** How many monospaced characters of `size` px fit into `width` px. */
export function columnsFor(width, size) {
  return Math.floor(width / (size * MONO_ADVANCE));
}

/** A shell command as lines: it breaks before each long option and before `--`, then between words if needed. */
export function commandLines(command, columns) {
  return command.split(/ (?=--)/).reduce((lines, part) => {
    const joined = lines.length ? `${lines.at(-1)} ${part}` : part;
    if (lines.length && joined.length <= columns && !part.startsWith("--")) lines[lines.length - 1] = joined;
    else lines.push(...wrapWords(part, columns));
    return lines;
  }, []);
}
