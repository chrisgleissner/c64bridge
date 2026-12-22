/*
 * c64_disk build_image and read_image: disk images, cartridge images and PRG files of this host, without an external tool and
 * without a device. A BASIC or assembly source among the files is compiled.
 */
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { buildD64, directoryLines, type NewDiskFile, readDirectory, readDiskFile } from "../disk/cbmDisk.js";
import { buildCartridge, checkCartridgeName, type CartridgeRom } from "../disk/cartridgeImage.js";
import { DISK_IMAGE_MAX_READ_BYTES, readHostFile, refuseInputAsOutput, resolveHostPath } from "../hostPaths.js";
import { sourceAdvice } from "../sourceText.js";
import { assertDiskImageFile } from "../vice/diskImageCheck.js";
import { compileSource, type CompiledSource } from "./compileSource.js";
import { ToolValidationError } from "./errors.js";
import { jsonResult } from "./responses.js";
import { arraySchema, booleanSchema, objectSchema, optionalSchema, stringSchema } from "./schema.js";
import type { ToolExecutionContext, ToolRunResult } from "./types.js";

/** A source can be longer than its program. A program or data file that does not fit on a D64 is refused by the size of the disk. */
const MAX_SOURCE_BYTES = 1024 * 1024;
/** 16 banks of 8 KB and a load address. */
const MAX_ROM_BYTES = 0x20002;
/** Bytes of a file that a result without outputPath shows. */
const SHOWN_BYTES = 1024;

export type SourceFile = { path: string; name?: string; type?: string };

export const buildImageArgsSchema = objectSchema<{ path: string; files: readonly SourceFile[]; diskname: string; overwrite: boolean }>({
  description: "Write a D64, CRT or PRG on this host.",
  properties: {
    path: stringSchema({ description: "Host path (.d64, .crt or .prg).", minLength: 1 }),
    files: arraySchema(objectSchema<SourceFile>({
      properties: {
        path: stringSchema(),
        name: optionalSchema(stringSchema()),
        type: optionalSchema(stringSchema({ enum: ["prg", "seq", "usr"] })),
      },
      required: ["path"],
      additionalProperties: false,
    }), { description: "Host files in directory order" }),
    diskname: stringSchema({ description: "Disk label (1-16 characters).", minLength: 1, maxLength: 16, default: "DISK" }),
    overwrite: booleanSchema({ description: "Replace files", default: false }),
  },
  required: ["path"],
  additionalProperties: false,
});

export const readImageArgsSchema = objectSchema<{ path?: string; name?: string; outputPath?: string; overwrite: boolean }>({
  description: "Read a disk image on this host.",
  properties: {
    path: optionalSchema(stringSchema({ description: "Host path.", minLength: 1 })),
    name: optionalSchema(stringSchema({ description: "C64 file name to read", minLength: 1 })),
    outputPath: optionalSchema(stringSchema({ description: "Host file for its bytes", minLength: 1 })),
    overwrite: booleanSchema({ description: "Replace files", default: false }),
  },
  required: [],
  additionalProperties: false,
});

/**
 * Writes to a new name first, so that a reader never sees half a file and an emulator that has the old one open keeps it.
 * One of `inputs`, the files that the call read, is never replaced, also not with `overwrite`.
 */
async function writeOutput(output: string, bytes: Uint8Array, overwrite: boolean, argument: string, inputs: readonly string[]): Promise<string> {
  const target = resolveHostPath(output, { purpose: "write" });
  refuseInputAsOutput([target], inputs, argument);
  const exists = async () => fs.stat(target).then(() => true, () => false);
  if (!overwrite && await exists()) throw new ToolValidationError(`${target} exists; pass overwrite: true to replace it.`, { path: "$.overwrite" });
  const parent = path.dirname(target);
  if (!await fs.stat(parent).then((stat) => stat.isDirectory(), () => false)) throw new ToolValidationError(`Directory does not exist: ${parent}`, { path: argument });
  const temporary = path.join(parent, `${path.basename(target)}.${randomUUID().slice(0, 8)}.tmp`);
  try {
    await fs.writeFile(temporary, bytes, { flag: "wx" });
    await fs.rename(temporary, target);
  } finally {
    await fs.rm(temporary, { force: true });
  }
  return target;
}

export function valid<T>(argument: string, read: () => T): T {
  try {
    return read();
  } catch (error) {
    throw new ToolValidationError(error instanceof Error ? error.message : String(error), { path: argument, cause: error });
  }
}

export async function readInput(file: string, maxBytes: number, argument: string): Promise<Buffer> {
  try {
    return await readHostFile(file, { maxBytes });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    throw new ToolValidationError(`Host file not found: ${file}`, { path: argument, cause: error });
  }
}

async function buildCartridgeImage(args: ReturnType<typeof buildImageArgsSchema.parse>, ctx: ToolExecutionContext): Promise<ToolRunResult> {
  // Without a name the header gets that of the file.
  const [title, titleArgument] = args.diskname === "DISK" ? [path.basename(args.path, path.extname(args.path)).slice(0, 32), "$.path"] : [args.diskname, "$.diskname"];
  valid(titleArgument, () => checkCartridgeName(title));
  const files: CartridgeRom[] = [];
  const warnings: string[] = [];
  for (const [index, { path: source, name, type }] of (args.files ?? []).entries()) {
    if (name !== undefined || type !== undefined) throw new ToolValidationError("A cartridge has no file names or types: give the path only", { path: `$.files[${index}]` });
    const bytes = await readInput(source, MAX_ROM_BYTES, `$.files[${index}].path`);
    const compiled = await compileSource(source, bytes, ctx.signal);
    if (!compiled && sourceAdvice(source, bytes)) throw new ToolValidationError(`${path.basename(source)} is source text, not a ROM image; assembly sources end in .asm.`, { path: `$.files[${index}].path` });
    if (compiled) warnings.push(...compiled.warnings);
    files.push(compiled ? { name: path.basename(source), bytes: compiled.prg, prg: true } : { name: path.basename(source), bytes });
  }
  const { bytes, type, banks, startsItself } = valid("$.files", () => buildCartridge(title, files));
  return jsonResult({
    path: await writeOutput(args.path, bytes, args.overwrite, "$.path", (args.files ?? []).map((file) => file.path)),
    type,
    banks,
    ...(startsItself ? {} : { warning: "There is no CBM80 at $8004, so the C64 does not start this cartridge at reset (c64://gamedev/toolchain section 4)." }),
    note: `Start it with c64_program run_crt${ctx.platform.id === "vice" ? "" : " and location: \"host\""}.`,
    ...(warnings.length ? { warnings } : {}),
  }, { success: true });
}

const hex4 = (value: number) => `$${value.toString(16).toUpperCase().padStart(4, "0")}`;

/** One source as a PRG file. */
async function buildPrg(args: ReturnType<typeof buildImageArgsSchema.parse>, ctx: ToolExecutionContext): Promise<ToolRunResult> {
  const [source, ...others] = args.files ?? [];
  const compiled = source && others.length === 0 && source.name === undefined && source.type === undefined
    ? await compileSource(source.path, await readInput(source.path, MAX_SOURCE_BYTES, "$.files[0].path"), ctx.signal) : undefined;
  if (!compiled) throw new ToolValidationError("A .prg file is written from one BASIC or assembly source: files: [{path}] with a text file that ends in .bas or .asm. c64_project builds C, other assemblers and several files.", { path: "$.files" });
  const { prg, entry, warnings } = compiled;
  const load = prg.readUInt16LE(0);
  return jsonResult({
    path: await writeOutput(args.path, prg, args.overwrite, "$.path", [source!.path]),
    load: `${hex4(load)}-${hex4(load + prg.length - 3)}`,
    ...(entry === undefined ? {} : { entry: hex4(entry) }),
    ...(warnings.length ? { warnings } : {}),
  }, { success: true });
}

export async function buildImage(rawArgs: Record<string, unknown>, ctx: ToolExecutionContext): Promise<ToolRunResult> {
  const args = buildImageArgsSchema.parse(rawArgs);
  if (/\.crt$/i.test(args.path)) return buildCartridgeImage(args, ctx);
  if (/\.prg$/i.test(args.path)) return buildPrg(args, ctx);
  if (!/\.d64$/i.test(args.path)) throw new ToolValidationError("build_image writes D64, CRT and PRG files; give a path that ends in .d64, .crt or .prg", { path: "$.path" });
  const { files, warnings, start } = await readSourceFiles(args.files ?? [], "$.files", ctx.signal);
  valid("$.diskname", () => buildD64({ title: args.diskname, files: [] }));
  const image = valid("$.files", () => buildD64({ title: args.diskname, files }));
  const target = await writeOutput(args.path, image, args.overwrite, "$.path", (args.files ?? []).map((file) => file.path));
  const directory = readDirectory(image, target);
  const attached = ctx.platform.id === "vice" && await ctx.client.viceAttachedImage() === target;
  return jsonResult({
    path: target,
    directory: directoryLines(directory),
    blocksFree: directory.blocksFree,
    ...(Object.keys(start).length ? { start } : {}),
    ...(warnings.length ? { warnings } : {}),
    ...(attached ? { note: "Drive 8 still works on the image that this file replaced: mount it again." }
      : ctx.platform.id === "vice" ? {} : { note: "Mount it with location: \"host\"." }),
  }, { success: true });
}

/** The files of this host as files of a disk; a BASIC or assembly source is compiled. */
export async function readSourceFiles(sources: readonly SourceFile[], argument: string, signal?: AbortSignal): Promise<{ files: NewDiskFile[]; warnings: string[]; start: Record<string, string> }> {
  const files: NewDiskFile[] = [];
  const warnings: string[] = [];
  const start: Record<string, string> = {};
  for (const [index, { path: source, name, type }] of sources.entries()) {
    const extension = path.extname(source).toLowerCase();
    const bytes = await readInput(source, MAX_SOURCE_BYTES, `${argument}[${index}].path`);
    const compiled: CompiledSource | undefined = type === undefined || type === "prg" ? await compileSource(source, bytes, signal) : undefined;
    const file = {
      name: name ?? path.basename(source, path.extname(source)),
      type: (type ?? (compiled || extension === ".prg" || extension === ".bas" ? "prg" : extension === ".usr" ? "usr" : "seq")).toUpperCase() as NewDiskFile["type"],
      bytes: compiled?.prg ?? bytes,
    };
    files.push(file);
    if (compiled) warnings.push(...compiled.warnings);
    if (compiled?.sys !== undefined) start[file.name.toUpperCase()] = `LOAD"${file.name.toUpperCase()}",8,1 then SYS ${compiled.sys}`;
  }
  return { files, warnings, start };
}

export async function readImage(rawArgs: Record<string, unknown>, ctx: ToolExecutionContext): Promise<ToolRunResult> {
  const args = readImageArgsSchema.parse(rawArgs);
  if (args.outputPath !== undefined && args.name === undefined) throw new ToolValidationError("outputPath needs the name of a file on the disk", { path: "$.name" });
  const attached = ctx.platform.id === "vice" ? await ctx.client.viceAttachedImage() : undefined;
  const image = args.path === undefined ? attached : resolveHostPath(args.path, { purpose: "read", maxBytes: DISK_IMAGE_MAX_READ_BYTES });
  if (image === undefined) throw new ToolValidationError("path is required: no image of this host is mounted in drive 8", { path: "$.path" });
  let hostImage: { state?: string; note?: string } | undefined;
  if (image === attached) { // the emulated drive may still hold what a program saved
    const drives = await ctx.client.drivesList() as ReadonlyArray<{ id: string; hostImage?: typeof hostImage }>;
    hostImage = drives.find(({ id }) => id === "drive8")?.hostImage;
  }
  const bytes = await readInput(image, DISK_IMAGE_MAX_READ_BYTES, "$.path");
  if (!/\.(d64|d71|d81|g64|g71)$/i.test(image)) throw new ToolValidationError("read_image reads D64, D71, D81, G64 and G71 images", { path: "$.path" });
  await assertDiskImageFile(image);
  const state = hostImage && hostImage.state !== "current" ? { hostImage } : {};
  if (args.name === undefined) {
    const { title, id, blocksFree, ...directory } = valid("$.path", () => readDirectory(bytes, image));
    return jsonResult({ path: image, title, id, directory: directoryLines({ title, id, blocksFree, ...directory }), blocksFree, ...state }, { success: true });
  }
  const file = valid("$.name", () => readDiskFile(bytes, image, args.name!));
  const outputPath = args.outputPath === undefined ? undefined : await writeOutput(args.outputPath, file.bytes, args.overwrite, "$.outputPath", [image]);
  return jsonResult({
    path: image,
    name: file.entry.name,
    type: file.entry.type.toLowerCase(),
    length: file.bytes.length,
    ...(file.entry.closed && file.complete ? {} : { warning: file.entry.closed ? "The chain of sectors is damaged, so the file is incomplete." : "The file was not closed, so its last bytes can be missing." }),
    ...(outputPath === undefined
      ? { hexData: `$${file.bytes.toString("hex", 0, SHOWN_BYTES).toUpperCase()}`, ...(file.bytes.length > SHOWN_BYTES ? { note: `The first ${SHOWN_BYTES} bytes; pass outputPath for the whole file.` } : {}) }
      : { outputPath }),
    ...state,
  }, { success: true });
}
