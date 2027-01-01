// render_petscii_art with an "anim name: ..." line: frames of characters or of pixels become a PETSCII animation.
import path from "node:path";
import { parseSheet, previewCells, type Drawing } from "../assets/drawing.js";
import { checkOutputTargets, validateAssetName, writeOutputFiles } from "../assets/output.js";
import { buildCharAnimation, parseCharSheet, type CharSheet } from "../assets/petsciiAnimation.js";
import { convertPetsciiFrames, petsciiPixels } from "../assets/petsciiScreen.js";
import { realRate, stepsOf } from "../assets/playback.js";
import { resolveHostPath } from "../hostPaths.js";
import { VIC_PALETTE } from "../vicBitmap.js";
import { VICE_DEFAULT_PALETTE } from "../vicConvert.js";
import { assembleSource } from "./sourceAssembly.js";
import { clearViceSymbols } from "./translation/symbolRegistry.js";
import { ToolExecutionError, ToolValidationError } from "./errors.js";
import { jsonResult } from "./responses.js";
import type { ToolExecutionContext, ToolRunResult } from "./types.js";

export interface PetsciiAnimationArgs {
  readonly chars?: string;
  readonly mirror?: string;
  readonly borderColor?: number;
  readonly backgroundColor?: number;
  readonly foregroundColor?: number;
  readonly outputPath?: string;
  readonly overwrite?: boolean;
  readonly preview?: boolean;
  readonly dryRun: boolean;
}

export const isPetsciiAnimation = (text: string | undefined): boolean => text !== undefined && /^\s*anim\s+[A-Za-z]\w*\s*:/m.test(text);

/** Frames of pixel text as one screen each, in the middle or at "at column,row". */
function drawnSheet(text: string, args: PetsciiAnimationArgs): { sheet: CharSheet; background: number } {
  const place = /^\s*at\s+(\d+)\s*,\s*(\d+)\s*$/m.exec(text);
  const { blocks, animations } = parseSheet(place ? text.replace(place[0], "") : text, { mirror: args.mirror, maxWidth: 320, maxHeight: 200 });
  const width = Math.max(...blocks.map((block) => block.width));
  const height = Math.max(...blocks.map((block) => block.height));
  const columns = Math.ceil(width / 8), rows = Math.ceil(height / 8);
  const [left, top] = place ? [Number(place[1]), Number(place[2])] : [Math.floor((40 - columns) / 2), Math.floor((25 - rows) / 2)];
  if (left + columns > 40 || top + rows > 25) throw new ToolValidationError(`at ${left},${top}: a picture of ${columns} x ${rows} characters leaves the screen.`, { path: "$.pixels" });
  const fill = args.backgroundColor ?? 0;
  const frames = blocks.map((block) => {
    const rgba = new Uint8Array(320 * 200 * 4);
    for (let y = 0; y < block.height; y += 1) {
      for (let x = 0; x < block.width; x += 1) {
        const color = block.data[y * block.width + x]!;
        if (color >= 0) rgba.set([...VIC_PALETTE[color]!, 255], ((top * 8 + y) * 320 + left * 8 + x) * 4);
      }
    }
    return rgba;
  });
  const converted = convertPetsciiFrames(frames, VICE_DEFAULT_PALETTE, VIC_PALETTE, { fill, background: args.backgroundColor });
  return { sheet: { screens: converted.map((picture) => ({ codes: picture.screen, colors: picture.colors })), animations }, background: converted[0]!.backgroundColor };
}

/** At most this many pictures of a long animation are shown; all of them are in the .png file. */
const PREVIEW_PICTURES = 12;
export const evenly = <T>(list: readonly T[], most: number): T[] =>
  (list.length <= most ? [...list] : Array.from({ length: most }, (_, i) => list[Math.floor((i * list.length) / most)]!));

/** The pictures of the steps, cut to the part of the screen that any of them uses. */
async function sheetPicture(sheet: CharSheet, steps: readonly number[], background: number) {
  const used = sheet.screens.flatMap((screen) => [...screen.codes].flatMap((code, p) => (code === 32 ? [] : [p])));
  const columns = used.map((p) => p % 40), rows = used.map((p) => Math.floor(p / 40));
  const left = used.length ? Math.min(...columns) : 0, top = used.length ? Math.min(...rows) : 0;
  const width = ((used.length ? Math.max(...columns) : 39) - left + 1) * 8, height = ((used.length ? Math.max(...rows) : 24) - top + 1) * 8;
  // Two wide pictures side by side need half the size.
  const shrink = width > 192 ? 2 : 1;
  const w = width / shrink, h = height / shrink;
  const cells = steps.map((index) => {
    const { codes, colors } = sheet.screens[index]!;
    const pixels = petsciiPixels(codes, colors, background);
    return Int8Array.from({ length: w * h }, (_, p) => pixels[(top * 8 + Math.floor(p / w) * shrink) * 320 + left * 8 + (p % w) * shrink]!);
  });
  return previewCells(cells, w, h, { paper: background, columns: Math.max(1, Math.floor(400 / (w + 1))) });
}

export async function runPetsciiAnimation(args: PetsciiAnimationArgs, drawing: Drawing, ctx: ToolExecutionContext): Promise<ToolRunResult> {
  let sheet: CharSheet;
  let background: number;
  if (args.chars !== undefined) {
    sheet = parseCharSheet(args.chars, { color: args.foregroundColor });
    background = args.backgroundColor ?? 0;
  } else if (drawing.pixels !== undefined) {
    ({ sheet, background } = drawnSheet(drawing.pixels, args));
  } else {
    throw new ToolValidationError("An animation needs chars or pixels.", { path: "$.pixels" });
  }
  const borderColor = args.borderColor ?? background;

  let out: { dir: string; name: string } | undefined;
  if (args.outputPath !== undefined) {
    const target = resolveHostPath(args.outputPath, { purpose: "write" });
    if (path.extname(target).toLowerCase() !== ".prg") throw new ToolValidationError("outputPath of an animation ends in .prg; .inc, .bin and .png are written beside it.", { path: "$.outputPath" });
    out = { dir: path.dirname(target), name: validateAssetName(path.basename(target, path.extname(target))) };
  }
  const name = out?.name ?? "anim";
  const names = [`${name}.prg`, `${name}.inc`, `${name}.bin`, `${name}.png`];
  const options = { overwrite: args.overwrite, inputs: drawing.path ? [drawing.path] : [], argument: "$.outputPath" };
  if (out) checkOutputTargets(out.dir, names, options);

  const animation = buildCharAnimation(name, sheet, { border: borderColor, background });
  const built = await assembleSource(animation.program.replace(`.include "${name}.inc"`, () => animation.include), { signal: ctx.signal });
  if (!built.ok || !built.prg) throw new ToolExecutionError("The animation program could not be assembled.", { details: { diagnostics: built.diagnostics.slice(0, 3) } });
  const end = built.prg[0]! + built.prg[1]! * 256 + built.prg.length - 2;
  if (end > 0xd000) throw new ToolValidationError(`The animation needs ${built.prg.length - 2} bytes, which do not fit below $D000: use fewer pictures or a smaller area.`, { path: "$.chars" });

  // Every step of every animation, in order.
  const steps = sheet.animations.flatMap((a) => stepsOf(a));
  const files = out && writeOutputFiles(out.dir, [
    { name: names[0]!, data: built.prg },
    { name: names[1]!, data: animation.include },
    { name: names[2]!, data: animation.data },
    { name: names[3]!, data: Buffer.from((await sheetPicture(sheet, steps, background)).data, "base64") },
  ], options);
  if (!args.dryRun) {
    const result = await ctx.client.runPrg(built.prg);
    if (!result.success) throw new ToolExecutionError("C64 backend reported failure while starting the PETSCII animation", {});
    clearViceSymbols(); // the animation replaced the caller's program
  }
  const { pictures, cellsPerStep, largestStep, fitsBlank, tearFree, note } = animation;
  const data = {
    backgroundColor: background, borderColor, pictures, steps: animation.steps, cellsPerStep, largestStep, fitsBlank, tearFree,
    rate: Object.fromEntries(sheet.animations.map((a) => [a.name, realRate(a.timing)])), bytes: built.prg.length - 2,
    ...(files ? { files } : {}), ...(note ? { note } : {}),
  };
  const result = jsonResult(data, { success: true, ranOnC64: !args.dryRun, dryRun: args.dryRun }, {
    shown: {
      borderColor: borderColor === background ? undefined : borderColor, tearFree: note ? tearFree : undefined, rate: undefined,
      ...(files ? { files: `${files[0]!.path.slice(0, -4)}.{prg,inc,bin,png}` } : {}),
    },
  });
  if (args.preview === false) return result;
  return { ...result, content: [...result.content, await sheetPicture(sheet, evenly(steps, PREVIEW_PICTURES), background)] };
}

