/**
 * Entries of resources/list. A client reads the whole list to plan its work, so an entry is one short
 * line that says when to read the document, and special documents of a family are named by the entry of its main one.
 * Every document stays readable by its URI. The README and c64://guide/index use the longer registry texts.
 */
export interface ResourceEntry {
  readonly name: string;
  readonly text: string;
  /** Documents that have no entry of their own: the ends of their URIs after the first part (c64://printer/). */
  readonly also?: readonly string[];
}

const entry = (name: string, text: string, ...also: readonly string[]): ResourceEntry => ({ name, text, ...(also.length > 0 ? { also } : {}) });

export const RESOURCE_ENTRIES: Readonly<Record<string, ResourceEntry>> = {
  "c64://guide/index": entry("Knowledge map", "Which document answers which question."),
  "c64://guide/bootstrap": entry("C64 basics", "Memory, VIC-II, IRQ, SID, BASIC, assembly: one section each."),
  "c64://guide/fast-paths": entry("Fast paths", "Shortest way to common results."),
  "c64://platform/status": entry("Status", "Active backend, access mode, what the backend lacks."),
  "c64://skills": entry("Recipes", "Steps by job: programs, games, graphics, music, disks, printer, debugging, control."),
  "c64://gamedev/index": entry("Games", "Read first for a game: choice of the target, what to read."),
  "c64://gamedev/architecture": entry("Game architecture", "Addresses, VIC bank, IRQ, frame loop, cycle budgets."),
  "c64://gamedev/techniques": entry("Techniques", "Raster IRQs, multiplexer, scrolling, collision, joystick, PAL/NTSC."),
  "c64://gamedev/workflow": entry("Workflow", "Exact calls to debug, measure, test, set up a device."),
  "c64://gamedev/toolchain": entry("Toolchain", "Assemblers, C, project setup, PRG/D64/CRT build."),
  "c64://gamedev/tools": entry("Tools", "One default per job: compiler, cruncher, loader, converter, music.", "references"),
  "c64://gamedev/genres": entry("Genres", "What the type of a game changes."),
  "c64://gamedev/genres-action": entry("Action games", "Arcade, maze, platform, shooter, fighting, sports, racing, rhythm."),
  "c64://gamedev/genres-world": entry("World games", "Puzzle, adventure, RPG, strategy, 3D, multiplayer."),
  "c64://gamedev/exemplar": entry("Example project", "A complete game.", "test-hook"),
  "c64://gamedev/crash-record": entry("Crash record", "Diagnose crashes on hardware."),
  "c64://ultimate/hardware": entry("Ultimate hardware", "Turbo, SIDs, video, configuration, detection on C64U, U64, U2.", "bench", "converters"),
  "c64://ultimate/leds": entry("LEDs", "Keyboard and case lights of a C64U."),
  "c64://ultimate/uci": entry("UCI", "Files, network and palette from a C64 program."),
  "c64://ultimate/reu": entry("REU", "Registers, DMA, preload."),
  "c64://ultimate/upic": entry("Upic", "384x256 pictures in 16 colours at turbo speed."),
  "c64://ultimate/multisid": entry("Several SIDs", "Addresses, ranges, mixer."),
  "c64://ultimate/networking": entry("Network", "Multiplayer, high scores, modem.", "testserver"),
  "c64://ultimate/streaming": entry("Streaming", "Sampled audio and pictures from USB or SD."),
  "c64://vice/binary-monitor-spec": entry("VICE monitor", "Wire protocol of the VICE debugger."),
  "c64://basic/spec": entry("BASIC V2", "Commands, functions, variables, abbreviations.", "pitfalls", "rom-routines", "api"),
  "c64://assembly/6510-spec": entry("6510", "Syntax, addressing modes, opcodes, cycles."),
  "c64://assembly/recipes": entry("Assembly recipes", "Input, numbers, strings, copy, command parser."),
  "c64://sound/sid/spec": entry("SID", "Registers.", "sid/best-practices", "sid/file-format"),
  "c64://sound/jobs": entry("Music jobs", "Play, convert, render, check; one section each."),
  "c64://sound/sidsource/quick": entry("SIDSource card", "Read before composing."),
  "c64://sound/sidsource/spec": entry("SIDSource format", "Every field; read single sections."),
  "c64://sound/examples": entry("Example scores", "By style; each is c64://sound/examples/<name>."),
  "c64://graphics/vic/spec": entry("VIC-II", "Sprites, raster, bitmap modes, timing."),
  "c64://graphics/drawing": entry("Drawing", "Sprites, fonts, tiles, PETSCII and animations from text, SVG and images."),
  "c64://graphics/character-set": entry("PETSCII", "Character and screen codes.", "petscii/style-guide"),
  "c64://graphics/sprite-charset/best-practices": entry("Sprites, charsets", "Make and use them."),
  "c64://memory/map": entry("Memory map", "RAM, ROM, I/O.", "zero-page-and-workspace"),
  "c64://kernal/api": entry("KERNAL calls", "Inputs, outputs, errors.", "rom-routines"),
  "c64://io/spec": entry("I/O registers", "All chips.", "cia/spec"),
  "c64://drive/spec": entry("Disk", "File access in BASIC and assembly, disk format, DOS commands."),
  "c64://printer/spec": entry("Printer", "Commodore MPS and Epson FX.", "commodore/text", "commodore/bitmap", "epson/text", "epson/bitmap", "prompt-guide"),
};

/** The document that lists the recipes. */
export const SKILL_INDEX_URI = "c64://skills";

/** One line for each recipe in that document. */
export const SKILL_TEXT: Readonly<Record<string, string>> = {
  "assembly-program": "Any program in assembly or C but a game: tool, disk utility, text adventure, demo, intro, network client, cartridge, multi-part disk.",
  "basic-program": "Write, run and check a BASIC program.",
  "cross-platform-demo": "Greeting on several backends with screenshots.",
  "drive-manager": "Mount, create and inspect disk images.",
  "game-development": "Design and build a game.",
  "graphics-demo": "PETSCII art, sprites, bitmaps, screenshots.",
  "hello-world": "One-line greeting.",
  "memory-debug": "Read, search and patch memory; find why a program fails.",
  "printer-job": "Print text, bitmaps, characters.",
  "sid-music": "Play, compose, convert and check music and sound effects.",
  "software-launch": "Run an existing PRG, CRT or disk image.",
  "stream-control": "Send video, audio or debug streams.",
  "system-control": "Reset, power, tasks, configuration.",
};

/** Families whose documents are read by name (resources/templates/list). */
export const RESOURCE_TEMPLATES = [
  { uriTemplate: "c64://help/{tool}", name: "Arguments of a tool; #<op> for one operation" },
  { uriTemplate: "c64://skills/{name}", name: "Recipe" },
  { uriTemplate: "c64://sound/examples/{name}", name: "Example score" },
] as const;

/** A text of this length or more is stated in resources/list, so that a client can plan section reads. */
const LARGE_DOCUMENT_CHARS = 20_000;

/** `c64://printer/` for `c64://printer/spec`. */
const familyOf = (uri: string): string => uri.slice(0, uri.indexOf("/", "c64://".length) + 1);

/** The documents that an entry names besides its own. */
export function namedByEntry(uri: string): readonly string[] {
  return (RESOURCE_ENTRIES[uri]?.also ?? []).map((end) => `${familyOf(uri)}${end}`);
}

/** One entry of resources/list, with the size of a large document. */
export function listedResource(uri: string, characters?: number): { uri: string; name: string; description: string } {
  const { name, text, also } = RESOURCE_ENTRIES[uri]!;
  const size = characters !== undefined && characters >= LARGE_DOCUMENT_CHARS ? ` ${Math.round(characters / 1000)} KB.` : "";
  return { uri, name, description: `${text}${size}${also ? ` Also ${familyOf(uri)}{${also.join(",")}}.` : ""}` };
}
