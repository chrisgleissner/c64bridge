// An SVG that describes a movement once, as pictures. resvg does not run SMIL, so the values of each moment are written
// into the source and the animation elements are removed; every moment is then an ordinary SVG.
import { TOKEN, decode, namedColours, parseTag, rasteriseSvgFrames, writeTag, type Tag } from "../svgPicture.js";
import { ToolValidationError } from "../tools/errors.js";
import { MAX_STEPS, distinctPictures, parseSequence, realRate, type PlayMode, type Sequence, type Timing } from "./playback.js";
import { TRANSPARENT, luminance, rgbaToIndexed, type IndexedImage } from "./model.js";

const ELEMENTS = new Set(["animate", "animateColor", "animateTransform", "animateMotion", "set"]);
const SMIL = /<(?:[\w-]+:)?(?:animate|animateColor|animateTransform|animateMotion|set|discard)[\s/>]/;
const CSS = /@keyframes|(?:[;{"']|^)\s*animation(?:-[a-z]+)*\s*:/m;
/** Attributes of an animation element that are read, or that change nothing here. */
const KNOWN = new Set(["id", "class", "attributeName", "attributeType", "values", "from", "to", "by", "keyTimes", "keySplines", "calcMode", "begin", "dur",
  "repeatCount", "fill", "additive", "accumulate", "type", "path", "rotate", "href", "xlink:href", "restart"]);
const EXAMPLE = '<animateTransform attributeName="transform" type="translate" values="0 0;0 5;0 0" dur="1s" repeatCount="indefinite"/> inside the element';

/** Whether the drawing moves. */
export const isAnimatedSvg = (svg: string): boolean => {
  const source = svg.replace(/<!--[\s\S]*?-->/g, "");
  return SMIL.test(source) || CSS.test(source);
};

const fail = (message: string): never => { throw new ToolValidationError(message, { path: "$.svg" }); };

interface Element { readonly tag: Tag; readonly start: number; readonly end: number; readonly parent: Element | undefined }

interface Motion { readonly points: ReadonlyArray<readonly [number, number]>; readonly lengths: readonly number[]; readonly rotate: string }

interface Animation {
  readonly what: string;
  readonly kind: "attribute" | "transform" | "motion";
  readonly target: Element;
  readonly attribute: string;
  readonly begin: number;
  /** Undefined for a <set> that stays. */
  readonly dur: number | undefined;
  readonly repeat: number;
  readonly freeze: boolean;
  readonly sum: boolean;
  readonly mode: "linear" | "discrete" | "spline" | "paced";
  readonly values: readonly string[];
  /** from and to or by are missing their start: the value of the element is it. */
  readonly fromBase: boolean;
  readonly by: boolean;
  readonly keyTimes?: readonly number[];
  readonly splines?: ReadonlyArray<readonly number[]>;
  readonly transform?: string;
  readonly motion?: Motion;
}

function clock(text: string, what: string, name: string): number {
  const value = text.trim();
  const full = /^([+-])?(?:(\d+):)?([0-5]?\d):([0-5]\d(?:\.\d+)?)$/.exec(value);
  if (full) return (full[1] === "-" ? -1 : 1) * (Number(full[2] ?? 0) * 3600 + Number(full[3]) * 60 + Number(full[4]));
  const count = /^([+-]?(?:\d+\.?\d*|\.\d+))\s*(h|min|s|ms)?$/.exec(value);
  if (!count) return fail(`${what} ${name}="${text}" is not supported; write a time such as "0.5s" (no events, syncbases or lists).`);
  return Number(count[1]) * { h: 3600, min: 60, s: 1, ms: 0.001 }[count[2] ?? "s"]!;
}

const numbers = (text: string): number[] => text.trim().split(/[\s,]+/).map(Number);

// Motion paths ---------------------------------------------------------------------------------------------------------

const NUMBER = /^[\s,]*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)/i;

/** Points along a path, close enough that straight lines between them are the path. */
export function pathPoints(d: string): Motion["points"] {
  const points: Array<[number, number]> = [];
  const jumps = new Set<number>();
  let rest = d.trim();
  const bad = (): never => fail(`<animateMotion> path="${d.slice(0, 60)}" cannot be read.`);
  const take = (pattern = NUMBER): number => {
    const match = pattern.exec(rest) ?? bad();
    rest = rest.slice(match[0].length);
    return Number(match[1]);
  };
  let x = 0, y = 0, startX = 0, startY = 0, command = "";
  let control: [number, number, string] | undefined;
  const line = (toX: number, toY: number): void => { points.push([toX, toY]); x = toX; y = toY; };
  const curve = (at: (t: number) => [number, number], end: [number, number]): void => {
    for (let i = 1; i < 32; i += 1) points.push(at(i / 32));
    line(...end);
  };
  while ((rest = rest.replace(/^[\s,]+/, "")) !== "") {
    const letter = /^[MLHVCSQTAZ]/i.exec(rest)?.[0];
    if (letter) { command = letter; rest = rest.slice(1); } else if (!command || /z/i.test(command)) bad();
    const relative = command === command.toLowerCase();
    const point = (): [number, number] => { const a = take(), b = take(); return relative ? [x + a, y + b] : [a, b]; };
    const upper = command.toUpperCase();
    if (!points.length && upper !== "M") bad();
    const previous = control;
    control = undefined;
    if (upper === "M") {
      const [a, b] = point();
      if (points.length) jumps.add(points.length);
      line(a, b);
      startX = a; startY = b;
      command = relative ? "l" : "L";
    } else if (upper === "L") line(...point());
    else if (upper === "H") { const a = take(); line(relative ? x + a : a, y); }
    else if (upper === "V") { const a = take(); line(x, relative ? y + a : a); }
    else if (upper === "Z") line(startX, startY);
    else if (upper === "A") {
      const rx = Math.abs(take()), ry = Math.abs(take()), turn = (take() * Math.PI) / 180;
      const large = take(/^[\s,]*([01])/), sweep = take(/^[\s,]*([01])/);
      const end = point();
      if (!rx || !ry) { line(...end); continue; }
      // The centre form of SVG 1.1, appendix F.6.
      const cos = Math.cos(turn), sin = Math.sin(turn), dx = (x - end[0]) / 2, dy = (y - end[1]) / 2;
      const px = cos * dx + sin * dy, py = cos * dy - sin * dx;
      const grow = Math.max(1, Math.sqrt((px * px) / (rx * rx) + (py * py) / (ry * ry)));
      const a = rx * grow, b = ry * grow;
      const under = Math.max(0, a * a * b * b - a * a * py * py - b * b * px * px) / (a * a * py * py + b * b * px * px || 1);
      const side = (large === sweep ? -1 : 1) * Math.sqrt(under);
      const cx = (side * a * py) / b, cy = (-side * b * px) / a;
      const centreX = cos * cx - sin * cy + (x + end[0]) / 2, centreY = sin * cx + cos * cy + (y + end[1]) / 2;
      const from = Math.atan2((py - cy) / b, (px - cx) / a);
      let angle = Math.atan2((-py - cy) / b, (-px - cx) / a) - from;
      if (sweep && angle < 0) angle += 2 * Math.PI;
      if (!sweep && angle > 0) angle -= 2 * Math.PI;
      curve((t) => {
        const u = a * Math.cos(from + angle * t), v = b * Math.sin(from + angle * t);
        return [centreX + cos * u - sin * v, centreY + sin * u + cos * v];
      }, end);
    } else {
      const mirrored = (kind: string): [number, number] => (previous?.[2] === kind ? [2 * x - previous[0], 2 * y - previous[1]] : [x, y]);
      const first: [number, number] = upper === "S" ? mirrored("C") : upper === "T" ? mirrored("Q") : point();
      const second: [number, number] | undefined = upper === "C" || upper === "S" ? point() : undefined;
      const end = point();
      const from: [number, number] = [x, y];
      const hull = second ? [from, first, second, end] : [from, first, end];
      control = second ? [second[0], second[1], "C"] : [first[0], first[1], "Q"];
      curve((t) => {
        let list = hull;
        while (list.length > 1) list = list.slice(1).map((p, i) => [list[i]![0] + (p[0] - list[i]![0]) * t, list[i]![1] + (p[1] - list[i]![1]) * t]);
        return list[0]!;
      }, end);
    }
  }
  if (!points.length) bad();
  // A second M jumps: the jump takes no time.
  return points.map((p, i) => Object.assign(p, { jump: jumps.has(i) }));
}

function measured(points: Motion["points"], rotate: string): Motion {
  const lengths = [0];
  for (let i = 1; i < points.length; i += 1) {
    const jump = (points[i] as { jump?: boolean }).jump;
    lengths.push(lengths[i - 1]! + (jump ? 0 : Math.hypot(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1])));
  }
  return { points, lengths, rotate };
}

/** Position and direction after the part `f` of the way. */
function along({ points, lengths, rotate }: Motion, f: number): string {
  const at = f * lengths[lengths.length - 1]!;
  let i = 1;
  while (i < points.length - 1 && lengths[i]! <= at + 1e-9) i += 1;
  const a = points[i - 1] ?? points[0]!, b = points[i] ?? a;
  const span = (lengths[i] ?? 0) - (lengths[i - 1] ?? 0);
  const t = span > 0 ? Math.min(1, Math.max(0, (at - lengths[i - 1]!) / span)) : 0;
  const angle = rotate === "auto" || rotate === "auto-reverse"
    ? (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI + (rotate === "auto" ? 0 : 180)
    : Number(rotate);
  return `translate(${shown(a[0] + (b[0] - a[0]) * t)} ${shown(a[1] + (b[1] - a[1]) * t)})${angle ? ` rotate(${shown(angle)})` : ""}`;
}

// Values ---------------------------------------------------------------------------------------------------------------

const shown = (value: number): string => String(Math.round(value * 1e4) / 1e4);

const NAMED: Readonly<Record<string, string>> = {
  black: "000000", white: "ffffff", red: "ff0000", lime: "00ff00", green: "008000", blue: "0000ff", yellow: "ffff00", cyan: "00ffff", aqua: "00ffff",
  magenta: "ff00ff", fuchsia: "ff00ff", gray: "808080", grey: "808080", silver: "c0c0c0", maroon: "800000", olive: "808000", navy: "000080",
  purple: "800080", teal: "008080", orange: "ffa500", brown: "a52a2a", pink: "ffc0cb", gold: "ffd700", lightblue: "add8e6", lightgreen: "90ee90",
  darkgray: "a9a9a9", darkgrey: "a9a9a9", lightgray: "d3d3d3", lightgrey: "d3d3d3", darkred: "8b0000", darkgreen: "006400", darkblue: "00008b",
};

function rgb(value: string): number[] | undefined {
  const text = value.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(text)?.[1] ?? NAMED[text];
  if (hex) return [0, 1, 2].map((i) => parseInt(hex.length === 3 ? hex[i]! + hex[i]! : hex.slice(2 * i, 2 * i + 2), 16));
  const list = /^rgb\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)\s*\)$/.exec(text);
  return list ? list.slice(1).map(Number) : undefined;
}

const PARTS = /([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)/i;

/** Two values with the same text around their numbers, mixed: a * (1 - t) + b * t, or a + b. */
function combine(a: string, b: string, weightA: number, weightB: number, what: string, attribute: string): string {
  const colorA = rgb(a), colorB = rgb(b);
  if (colorA && colorB) return `#${colorA.map((v, i) => Math.max(0, Math.min(255, Math.round(v * weightA + colorB[i]! * weightB))).toString(16).padStart(2, "0")).join("")}`;
  const one = a.trim().split(PARTS), two = b.trim().split(PARTS);
  const bare = (text: string): string => text.replace(/[\s,]+|px/g, "");
  if (one.length !== two.length || one.some((part, i) => i % 2 === 0 && bare(part) !== bare(two[i]!))) {
    return fail(`${what}: "${a.slice(0, 40)}" and "${b.slice(0, 40)}" have different structure, so ${attribute} cannot move between them. `
      + `Use the same ${attribute === "d" ? "path commands and number of points" : "units and number of values"}, or calcMode="discrete".`);
  }
  return one.map((part, i) => (i % 2 ? shown(Number(part) * weightA + Number(two[i]) * weightB) : part.replace(/[\s,]+/g, " ") || (i && i < one.length - 1 ? " " : ""))).join("");
}

/** The time of a cubic Bezier of keySplines at the progress `x`. */
function spline([x1, y1, x2, y2]: readonly number[], x: number): number {
  const at = (a: number, b: number, t: number): number => 3 * a * t * (1 - t) ** 2 + 3 * b * t * t * (1 - t) + t ** 3;
  let low = 0, high = 1;
  for (let i = 0; i < 30; i += 1) {
    const mid = (low + high) / 2;
    if (at(x1!, x2!, mid) < x) low = mid;
    else high = mid;
  }
  return at(y1!, y2!, low);
}

/** The value of an animation at the part `f` of its duration; `base` is the value below it. */
function valueAt(animation: Animation, f: number, base: string | undefined): string {
  const { what, attribute, mode, keyTimes, splines } = animation;
  let values = animation.values;
  if (animation.fromBase) {
    const start = base ?? (animation.kind === "transform" ? undefined : /opacity/.test(attribute) ? "1" : /^(?:x|y|cx|cy|r|rx|ry|x1|x2|y1|y2|width|height)$/.test(attribute) ? "0" : undefined);
    if (start === undefined) return fail(`${what} has no from, and the element has no ${attribute}; write from="...".`);
    values = [start, values[0]!];
  }
  if (animation.motion) {
    const at = mode === "discrete" ? Math.floor(f * 2) / 2 : f;
    return along(animation.motion, Math.min(1, at));
  }
  const count = values.length;
  if (count === 1) return values[0]!;
  const words = values.every((value) => !/\d/.test(value) && !rgb(value));
  if (mode === "discrete" || words) {
    let i = 0;
    if (keyTimes) while (i < count - 1 && keyTimes[i + 1]! <= f + 1e-9) i += 1;
    else i = Math.min(count - 1, Math.floor(f * count + 1e-9));
    return values[i]!;
  }
  const times = keyTimes ?? values.map((_, i) => i / (count - 1));
  let i = 0;
  while (i < count - 2 && times[i + 1]! <= f + 1e-9) i += 1;
  const span = times[i + 1]! - times[i]!;
  let t = span > 0 ? Math.min(1, Math.max(0, (f - times[i]!) / span)) : 1;
  if (mode === "spline") t = spline(splines![i]!, t);
  return combine(values[i]!, values[i + 1]!, 1 - t, t, what, attribute);
}

// The drawing ----------------------------------------------------------------------------------------------------------

function read(source: string): { animations: Animation[]; removed: Array<[number, number]> } {
  const elements: Element[] = [];
  const found: Array<{ element: Element; local: string; path?: string }> = [];
  const removed: Array<[number, number]> = [];
  const stack: Element[] = [];
  let skip: { depth: number; start: number } | undefined;
  for (const match of source.matchAll(TOKEN)) {
    const tag = parseTag(match[0]);
    if (!tag) continue;
    const local = tag.name.slice(tag.name.indexOf(":") + 1);
    const end = match.index + match[0].length;
    if (tag.closing) {
      stack.pop();
      if (skip && stack.length === skip.depth) { removed.push([skip.start, end]); skip = undefined; }
      continue;
    }
    const element: Element = { tag, start: match.index, end, parent: stack[stack.length - 1] };
    if (local === "discard") fail("<discard> is not supported; use <set attributeName=\"visibility\" to=\"hidden\" begin=\"...\"/>.");
    if (skip) {
      if (local === "mpath") fail("<mpath> is not supported; write path=\"...\" on <animateMotion>.");
      if (ELEMENTS.has(local)) fail(`<${local}> inside an animation element is not supported.`);
    } else if (ELEMENTS.has(local)) {
      found.push({ element, local });
      if (tag.empty) removed.push([match.index, end]);
      else skip = { depth: stack.length, start: match.index };
    } else elements.push(element);
    if (!tag.empty) stack.push(element);
  }

  const animations = found.map(({ element, local }): Animation => {
    const attributes = new Map([...element.tag.attributes].map(([key, value]) => [key, decode(value)]));
    const get = (name: string): string | undefined => attributes.get(name)?.trim();
    const what = `<${local}${get("attributeName") ? ` attributeName="${get("attributeName")}"` : ""}>`;
    const unknown = [...attributes.keys()].filter((key) => !KNOWN.has(key) && !key.startsWith("xmlns"));
    if (unknown.length) fail(`${what}: ${unknown.map((key) => `${key}=`).join(", ")} is not supported.`);
    if (get("accumulate") === "sum") fail(`${what}: accumulate="sum" is not supported; write the values.`);

    const href = get("href") ?? get("xlink:href");
    const target = href === undefined ? element.parent! : elements.find((other) => other.tag.attributes.get("id") === href.slice(1));
    if (!target) return fail(`${what}: href="${href}" names no element.`);

    const kind = local === "animateMotion" ? "motion" : local === "animateTransform" ? "transform" : "attribute";
    const attribute = kind === "motion" ? "transform" : get("attributeName") ?? fail(`${what} has no attributeName.`);
    const set = local === "set";
    const dur = get("dur") === undefined || get("dur") === "indefinite" ? (set ? undefined : fail(`${what} needs dur, such as dur="1s".`)) : clock(get("dur")!, what, "dur");
    if (dur !== undefined && !(dur > 0)) fail(`${what}: dur="${get("dur")}" must be above 0.`);
    const count = get("repeatCount");
    const repeat = count === undefined ? 1 : count === "indefinite" ? Infinity : Number(count);
    if (!(repeat > 0)) fail(`${what}: repeatCount="${count}" must be a number above 0 or "indefinite".`);

    const calc = get("calcMode") ?? (kind === "motion" ? "paced" : "linear");
    if (!["linear", "discrete", "spline", "paced"].includes(calc) || (calc === "paced" && kind !== "motion")) fail(`${what}: calcMode="${calc}" is not supported; use linear, discrete or spline.`);
    const type = get("type") ?? "translate";
    if (kind === "transform" && !["translate", "rotate", "scale", "skewX", "skewY"].includes(type)) fail(`${what}: type="${type}" is not supported; use translate, rotate or scale.`);
    if (kind === "transform" && attribute !== "transform") fail(`${what}: animateTransform changes attributeName="transform" only.`);

    let values = get("values")?.split(";").map((value) => value.trim()).filter((value, i, list) => value !== "" || i < list.length - 1);
    let fromBase = false, by = false;
    if (set) values = [get("to") ?? fail(`${what} needs to="...".`)];
    else if (!values && get("path") === undefined) {
      const from = get("from"), to = get("to"), step = get("by");
      if (to !== undefined) { values = from === undefined ? [to] : [from, to]; fromBase = from === undefined; }
      else if (step !== undefined) {
        const zero = step.split(PARTS).map((part, i) => (i % 2 ? "0" : part)).join("");
        values = from === undefined ? [zero, step] : [from, combine(from, step, 1, 1, what, attribute)];
        by = from === undefined;
      } else fail(`${what} needs values, to or by.`);
    }

    let motion: Motion | undefined;
    if (kind === "motion") {
      if (get("keyTimes") !== undefined) fail(`${what}: keyTimes with animateMotion is not supported; split the path into several animations or use animateTransform.`);
      const path = get("path") ?? (values && `M${(fromBase ? ["0 0", ...values] : values).join(" L")}`) ?? fail(`${what} needs path="..." or values.`);
      const rotate = get("rotate") ?? "0";
      if (!/^(?:auto|auto-reverse|[+-]?\d*\.?\d+)$/.test(rotate)) fail(`${what}: rotate="${rotate}" is not supported; use auto, auto-reverse or degrees.`);
      motion = measured(pathPoints(path), rotate);
      values = [];
      fromBase = false;
    }
    if (kind === "transform") {
      // Every value with all its numbers, so that "0" and "360 12 10" mix.
      const full = values!.map((value) => {
        const list = numbers(value);
        const most = type === "rotate" ? 3 : type.startsWith("skew") ? 1 : 2;
        if (!list.length || list.length > most || !list.every(Number.isFinite)) fail(`${what}: "${value}" is not a value of type="${type}".`);
        return type === "scale" && list.length === 1 ? [list[0]!, list[0]!] : [...list, ...Array(most - list.length).fill(0)];
      });
      values = full.map((list) => list.join(" "));
    }

    const splines = calc === "spline" ? (get("keySplines") ?? "").split(";").map((part) => part.trim()).filter(Boolean).map(numbers) : undefined;
    const keyTimes = get("keyTimes")?.split(";").map((part) => part.trim()).filter(Boolean).map(Number);
    const size = values!.length + (fromBase ? 1 : 0);
    if (keyTimes && (keyTimes.length !== size || keyTimes[0] !== 0 || keyTimes.some((time, i) => !(time >= (keyTimes[i - 1] ?? 0) && time <= 1))
      || (calc !== "discrete" && keyTimes[size - 1] !== 1))) {
      fail(`${what}: keyTimes needs ${size} rising times from 0${calc === "discrete" ? "" : " to 1"}.`);
    }
    if (splines && (splines.length !== size - 1 || splines.some((s) => s.length !== 4 || !s.every((v) => v >= 0 && v <= 1)))) fail(`${what}: keySplines needs ${size - 1} groups of four numbers from 0 to 1.`);
    return {
      what, kind, target, attribute, dur, repeat, values: values!, fromBase, by, keyTimes, splines, motion,
      begin: clock(get("begin") ?? "0", what, "begin"), freeze: set && dur === undefined ? true : get("fill") === "freeze",
      sum: get("additive") === "sum" || by || (kind === "motion"), mode: calc as Animation["mode"], transform: kind === "transform" ? type : undefined,
    };
  });
  // The one that begins later has the higher priority.
  return { animations: animations.sort((a, b) => a.begin - b.begin), removed };
}

/** The part of the duration that shows at time t, or undefined when the animation does not apply. */
function progress({ begin, dur, repeat, freeze }: Animation, t: number): number | undefined {
  if (t < begin - 1e-9) return undefined;
  if (dur === undefined) return 0;
  if (t >= begin + dur * repeat - 1e-9) return freeze ? (Number.isInteger(repeat) ? 1 : repeat % 1) : undefined;
  const x = (t - begin) / dur;
  return Math.max(0, x - Math.floor(x + 1e-9));
}

function styleValue(tag: Tag, name: string): string | undefined {
  return new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`).exec(tag.attributes.get("style") ?? "")?.[1]?.trim();
}

/** The source at time t: targets rewritten, animation elements left out. */
function moment(source: string, animations: readonly Animation[], removed: ReadonlyArray<readonly [number, number]>, t: number): string {
  const changed = new Map<Element, Map<string, string>>();
  const motions = new Map<Element, string>();
  for (const animation of animations) {
    const f = progress(animation, t);
    if (f === undefined) continue;
    const { target, attribute } = animation;
    if (animation.motion) { motions.set(target, valueAt(animation, f, undefined)); continue; }
    const attributes = changed.get(target) ?? new Map<string, string>();
    changed.set(target, attributes);
    const base = attributes.get(attribute) ?? styleValue(target.tag, attribute) ?? target.tag.attributes.get(attribute);
    const value = valueAt(animation, f, animation.kind === "transform" ? undefined : base);
    if (animation.kind === "transform") {
      const step = `${animation.transform}(${value})`;
      attributes.set(attribute, animation.sum && base ? `${base} ${step}` : step);
    } else if (animation.sum && base !== undefined) attributes.set(attribute, combine(base, value, 1, 1, animation.what, attribute));
    else attributes.set(attribute, value);
  }
  const edits: Array<[number, number, string]> = removed.map(([start, end]) => [start, end, ""]);
  for (const target of new Set([...changed.keys(), ...motions.keys()])) {
    const attributes = new Map(target.tag.attributes);
    for (const [name, value] of changed.get(target) ?? []) {
      attributes.set(name, value.replace(/&/g, "&amp;").replace(/</g, "&lt;"));
      const style = attributes.get("style");
      if (style !== undefined) attributes.set("style", style.split(";").filter((part) => part.split(":")[0]!.trim() !== name).join(";"));
    }
    const motion = motions.get(target);
    if (motion !== undefined) attributes.set("transform", `${motion} ${attributes.get("transform") ?? ""}`.trim());
    edits.push([target.start, target.end, writeTag(target.tag.name, attributes, target.tag.empty)]);
  }
  let out = "", copied = 0;
  for (const [start, end, text] of edits.sort((a, b) => a[0] - b[0])) {
    out += source.slice(copied, start) + text;
    copied = end;
  }
  return out + source.slice(copied);
}

// Length and rate ------------------------------------------------------------------------------------------------------

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

/** The words of "anim name: @10fps once" without the pictures. */
function playOf(anim: string | undefined): { name: string; timing: Timing; mode: PlayMode } {
  const match = /^\s*(?:anim\s+)?(?:([A-Za-z]\w*)\s*:|(?!(?:once|pingpong)\b)([A-Za-z]\w*)(?=\s+@))?(.*)$/s.exec(anim ?? "")!;
  const words = match[3]!.trim().split(/[\s,]+/).filter(Boolean);
  let parsed: ReturnType<typeof parseSequence>;
  try { parsed = parseSequence(words); }
  catch (error) { throw new ToolValidationError(`anim: ${(error as Error).message}.`, { path: "$.anim" }); }
  if (parsed.refs.length) throw new ToolValidationError(`anim "${anim}": the pictures of an animated svg are computed; write only a name, @10fps or @6, once or pingpong.`, { path: "$.anim" });
  return { name: match[1] ?? match[2] ?? "move", timing: parsed.timing, mode: parsed.mode };
}

export interface SvgMovement {
  readonly name: string;
  readonly timing: Timing;
  readonly mode: PlayMode;
  /** The drawing at each picture's time. */
  readonly sources: readonly string[];
  readonly warnings: readonly string[];
}

export function svgMovement(svg: string, anim?: string): SvgMovement {
  const source = namedColours(svg.replace(/^\uFEFF/, "").replace(/<!--[\s\S]*?-->/g, "").trimStart());
  if (CSS.test(source)) fail(`CSS animation (@keyframes, animation:) is not evaluated; write SMIL, for example ${EXAMPLE}.`);
  const { animations, removed } = read(source);
  if (!animations.length) fail(`The svg has no animation element; write a movement in anim, "${/^\s*(?:anim\s+)?([A-Za-z]\w*)/.exec(anim ?? "")?.[1] ?? "go"}: walk @8fps" (also run, swim, wave, flicker, hop, bob, sway, flap, pulse, spin, turn), or for example ${EXAMPLE}.`);
  const { name, timing, mode } = playOf(anim);
  const warnings: string[] = [];

  const forever = animations.filter((a) => a.repeat === Infinity && a.dur !== undefined);
  const periods = [...new Set(forever.map((a) => Math.max(1, Math.round(a.dur! * 1000))))];
  const period = periods.reduce((all, one) => (all > 1e7 ? all : (all / gcd(all, one)) * one), periods.length ? 1 : 0) / 1000;
  const finite = animations.filter((a) => a.repeat !== Infinity && a.dur !== undefined).map((a) => a.begin + a.dur! * a.repeat);
  let start = 0;
  let length = Math.max(0, ...finite);
  if (period) {
    // Only endless ones: begin where all of them run, so that the loop has no seam.
    if (!finite.length) start = Math.max(0, ...forever.map((a) => a.begin));
    length = Math.max(1, Math.ceil(length / period - 1e-9)) * period;
  }
  if (!(length > 0)) {
    const last = Math.max(...animations.map((a) => a.begin));
    if (finite.length || !(last > 0)) fail("Nothing moves: no animation has a dur that ends after 0 s.");
    length = last * 2;
  }
  for (const a of animations) {
    if (a.begin >= start + length - 1e-9) warnings.push(`${a.what} begins at ${shown(a.begin)} s, after the end at ${shown(start + length)} s, so it never shows.`);
    if (a.kind === "transform" && !a.sum && a.target.tag.attributes.has("transform")) {
      const told = `${a.what} replaces transform="${a.target.tag.attributes.get("transform")}" of <${a.target.tag.name}>, as browsers do; add additive="sum" to keep it.`;
      if (!warnings.includes(told)) warnings.push(told);
    }
  }

  const rate = "fps" in timing ? timing.fps : realRate(timing).pal;
  const spans = Math.max(1, Math.round(length * rate));
  // pingpong goes to the end of the movement and back; once ends there.
  const count = mode === "pingpong" ? spans + 1 : spans;
  const steps = mode === "pingpong" ? Math.max(count, 2 * count - 2) : count;
  if (steps > MAX_STEPS) {
    throw new ToolValidationError(`${shown(length)} s at ${shown(rate)} pictures per second is ${steps} steps; the limit is ${MAX_STEPS}. Lower the rate in anim or shorten dur (durations that do not divide each other multiply the loop).`, { path: "$.anim" });
  }
  if (Math.abs(spans / rate - length) > length * 0.05) warnings.push(`${spans} pictures at ${shown(rate)} per second last ${shown(spans / rate)} s; the drawing lasts ${shown(length)} s.`);
  const time = (i: number): number => {
    if (mode === "loop") return start + (i * length) / count;
    const t = (i * length) / Math.max(1, count - 1);
    return start + Math.min(t, length - 1e-6);
  };
  return { name, timing, mode, warnings, sources: Array.from({ length: count }, (_, i) => moment(source, animations, removed, time(i))) };
}

// Pictures -------------------------------------------------------------------------------------------------------------

/** Samples of a pixel in each direction. */
export const SAMPLES = 4;

/** Samples of 16 that make a pixel part of an outline: fewer than half, so that a thin slanted line has no gaps. */
const OUTLINE_SAMPLES = 6;

/** An area of a drawing, `left` and `top` in samples and the size in pixels; `scaleX` 2 makes multicolor pixels. */
export interface SampledArea { readonly left: number; readonly top: number; readonly width: number; readonly height: number; readonly scaleX?: number }

/** Each pixel takes the colour of most of its samples; it is transparent when more than half are. `outline` is a colour that needs fewer. */
export function byMajority(big: IndexedImage, { left, top, width, height, scaleX = 1 }: SampledArea, outline?: number): Int8Array {
  const out = new Int8Array(width * height);
  const counts = new Array<number>(17);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += scaleX) {
      counts.fill(0);
      const wide = Math.min(scaleX, width - x) * SAMPLES;
      for (let j = 0; j < SAMPLES; j += 1) {
        for (let i = 0; i < wide; i += 1) {
          const sx = left + x * SAMPLES + i, sy = top + y * SAMPLES + j;
          counts[(sx < big.width && sy < big.height ? big.pixels[sy * big.width + sx]! : TRANSPARENT) + 1]! += 1;
        }
      }
      let best = 1;
      for (let c = 2; c < 17; c += 1) if (counts[c]! > counts[best]!) best = c;
      const color = outline !== undefined && counts[outline + 1]! >= OUTLINE_SAMPLES * scaleX ? outline : counts[0]! > (wide * SAMPLES) / 2 ? TRANSPARENT : best - 1;
      out.fill(color, y * width + x, y * width + x + Math.min(scaleX, width - x));
    }
  }
  return out;
}

/** The root with the size of the samples; its viewBox, or width and height, is one picture. */
function sized(source: string, width: number, height: number): string {
  for (const match of source.matchAll(TOKEN)) {
    const tag = parseTag(match[0]);
    if (!tag) continue;
    const attributes = new Map(tag.attributes);
    if (!attributes.has("viewBox")) {
      const [w, h] = ["width", "height"].map((key) => Number.parseFloat(attributes.get(key) ?? ""));
      attributes.set("viewBox", w! > 0 && h! > 0 ? `0 0 ${w} ${h}` : fail('An animated svg needs viewBox="0 0 W H": one picture.'));
    }
    attributes.set("width", String(width));
    attributes.set("height", String(height));
    return source.slice(0, match.index) + writeTag(tag.name, attributes, tag.empty) + source.slice(match.index + match[0].length);
  }
  return source;
}

/** The size of one picture that the drawing states, in its own units. */
export function svgSize(svg: string): { width: number; height: number } | undefined {
  for (const match of svg.matchAll(TOKEN)) {
    const tag = parseTag(match[0]);
    if (!tag) continue;
    const box = tag.attributes.get("viewBox")?.trim().split(/[\s,]+/).map(Number).slice(2) ?? ["width", "height"].map((key) => Number.parseFloat(tag.attributes.get(key) ?? ""));
    return box[0]! > 0 && box[1]! > 0 ? { width: box[0]!, height: box[1]! } : undefined;
  }
  return undefined;
}

export interface SvgPictureOptions {
  readonly width: number;
  readonly height: number;
  /** 2 draws multicolor pixels. */
  readonly scaleX?: number;
  /** The darkest colour is an outline that must not get gaps. */
  readonly outlined?: boolean;
}

/** The darkest colour of the drawings. */
export const darkest = (images: readonly IndexedImage[]): number | undefined =>
  [...new Set(images.flatMap((image) => [...new Set(image.pixels)]))].filter((color) => color !== TRANSPARENT).sort((a, b) => luminance(a) - luminance(b) || a - b)[0];

/** Drawings with SAMPLES x SAMPLES samples for each of the `width` x `height` pixels. */
export async function svgSamples(sources: readonly string[], width: number, height: number): Promise<{ images: IndexedImage[]; warnings: string[] }> {
  const rasters = await rasteriseSvgFrames(sources.map((source) => sized(source, width * SAMPLES, height * SAMPLES)), { natural: Math.max(width, height) * SAMPLES, preserveAspect: true });
  return { images: rasters.map((raster) => rgbaToIndexed(raster.width, raster.height, raster.data)), warnings: [...new Set(rasters.flatMap((raster) => raster.warnings))] };
}

/** Drawings as pictures of `width` x `height` pixels. */
export async function svgPictures(sources: readonly string[], { width, height, scaleX, outlined }: SvgPictureOptions): Promise<{ pictures: Int8Array[]; warnings: string[] }> {
  const { images, warnings } = await svgSamples(sources, width, height);
  const outline = outlined ? darkest(images) : undefined;
  return { pictures: images.map((image) => byMajority(image, { left: 0, top: 0, width, height, scaleX }, outline)), warnings };
}

export interface SvgAnimationImage extends IndexedImage {
  /** One animation over the different pictures, which stand side by side in the image. */
  readonly animations: Sequence[];
  readonly warnings: string[];
}

/** The pictures of an animated SVG, each `width` x `height`; `scaleX` 2 draws multicolor pixels. */
export async function svgAnimation(svg: string, options: SvgPictureOptions & { readonly anim?: string; readonly draw?: typeof svgPictures }): Promise<SvgAnimationImage> {
  const { width, height } = options;
  // "right: @6fps; left: right flip": the second animation is the first one mirrored.
  const [own, ...others] = (options.anim ?? "").split(/[;\n]/).filter((part) => part.trim());
  const movement = svgMovement(svg, own);
  const flipped = others.map((part) => {
    const name = /^\s*(?:anim\s+)?([A-Za-z]\w*)\s*:\s*(?:([A-Za-z]\w*)\s+)?flip\s*$/.exec(part);
    if (!name || (name[2] !== undefined && name[2] !== movement.name) || name[1] === movement.name) {
      throw new ToolValidationError(`anim "${part.trim()}": an svg has one movement; a second animation can only mirror it, "left: ${movement.name} flip".`, { path: "$.anim" });
    }
    return name[1]!;
  });
  const unique = [...new Set(movement.sources)];
  const { pictures: drawn, warnings: told } = await (options.draw ?? svgPictures)(unique, options);
  const pictures = movement.sources.map((source) => drawn[unique.indexOf(source)]!);
  const count = pictures.length;
  const mirrored = flipped.length ? pictures.map((picture) => picture.map((_, p) => picture[p - (p % width) + width - 1 - (p % width)]!)) : [];
  const { distinct, index } = distinctPictures([...pictures, ...mirrored]);
  const warnings = [...movement.warnings, ...told];
  const empty = pictures.flatMap((picture, i) => (picture.every((color) => color === TRANSPARENT) ? [i + 1] : []));
  if (empty.length) warnings.push(`Picture ${empty.slice(0, 5).join(", ")}${empty.length > 5 ? ", ..." : ""} of ${pictures.length} is empty.`);
  if (new Set(index.slice(0, count)).size === 1 && count > 1) warnings.push(`All ${pictures.length} pictures are equal: nothing visible moves.`);
  const pixels = new Int8Array(width * distinct.length * height);
  distinct.forEach((picture, i) => {
    for (let y = 0; y < height; y += 1) pixels.set(picture.subarray(y * width, (y + 1) * width), y * width * distinct.length + i * width);
  });
  return {
    width: width * distinct.length, height, pixels, warnings,
    animations: [movement.name, ...flipped].map((name, i) => ({ name, frames: index.slice(i && count, i ? 2 * count : count), timing: movement.timing, mode: movement.mode })),
  };
}
