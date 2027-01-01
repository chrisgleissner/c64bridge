import { SIDSOURCE_EXAMPLES, SIDSOURCE_SCORE_RESOURCES, sidSourceExamplePath } from "sidsource/examples";
import { readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { CANONICAL_KNOWLEDGE_RESOURCE_URIS, PLATFORM_RESOURCE_URI, RESOURCE_URIS } from "./resourceUris.js";
import { stripAssertionMarkers } from "../assertionMarkers.js";

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Splits one CSV record, honouring RFC 4180 quoting (commas and doubled quotes inside quoted fields). */
export function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      fields.push(field);
      field = "";
    } else {
      field += ch;
    }
  }
  fields.push(field);
  return fields;
}

function markdownCell(value: string): string {
  return value.replace(/\|/g, "\\|");
}

let charsetQuickrefCache: string | undefined;

export function generateCharsetQuickref(): string {
  if (charsetQuickrefCache !== undefined) return charsetQuickrefCache;
  const csvPath = join(PACKAGE_ROOT, "data/graphics/character-set.csv");
  const csvContent = readFileSync(csvPath, "utf-8");
  const lines = csvContent.trim().split(/\r?\n/);

  let markdown = "# PETSCII Character Set Reference\n\n";
  markdown += "Complete reference of C64 character codes, screen codes, and glyphs.\n\n";
  markdown += "## Character Code Table\n\n";
  markdown += "| Screen Code | PETSCII | Char | Name | Keyboard |\n";
  markdown += "|-------------|---------|------|------|----------|\n";

  for (let i = 1; i < lines.length; i++) {
    const parts = parseCsvLine(lines[i]!);
    if (parts.length < 8) continue;

    const screenCode = parts[0];
    const petsciiCode = parts[2];
    const char = parts[4] || " ";
    const name = parts[6] || "";
    const keyboard = parts[7] || "";

    markdown += `| ${markdownCell(screenCode!)} | ${markdownCell(petsciiCode!)} | ${markdownCell(char)} | ${markdownCell(name)} | ${markdownCell(keyboard)} |\n`;
  }

  markdown += "\n## Usage Notes\n\n";
  markdown += "- **Screen Code**: Value used in screen memory ($0400-$07E7)\n";
  markdown += "- **PETSCII Code**: Value used in BASIC strings and CHR$() function. For screen codes $80-$FF it is the code that gives that screen code with reverse video on (CHR$(18))\n";
  markdown += "- **Char**: Glyph of the upper case/graphics set (set 1, the power-up set); the lower/upper case set (set 2) shows other glyphs for the same screen codes\n";
  markdown += "- **Keyboard**: Key combination to type the character\n";
  markdown += "\n## Common Patterns\n\n";
  markdown += "- Upper case/graphics set (set 1): PETSCII $41-$5A print A-Z, PETSCII $61-$7A and $C1-$DA print graphics\n";
  markdown += "- Lower/upper case set (set 2): PETSCII $41-$5A print a-z, PETSCII $61-$7A and $C1-$DA print A-Z\n";
  markdown += "- Digits: PETSCII $30-$39 (0-9) in both sets\n";
  markdown += "- Graphics characters of set 1: screen codes $40-$7F and $C0-$FF\n";
  
  charsetQuickrefCache = markdown;
  return markdown;
}

export type ResourcePriority = "critical" | "reference" | "supplemental";

interface BundleResourceDefinition {
  readonly uri: string;
  readonly name: string;
  readonly description: string;
  readonly relativePath?: string;
  readonly mimeType?: KnowledgeResourceDefinition["mimeType"];
  readonly priority: ResourcePriority;
  readonly summary: string;
  readonly prompts: readonly string[];
  readonly tools: readonly string[];
  readonly relatedResources?: readonly string[];
  readonly tags?: readonly string[];
}

interface KnowledgeBundle {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly prompts: readonly string[];
  readonly tools: readonly string[];
  readonly resources: readonly BundleResourceDefinition[];
}

export interface KnowledgeResourceMetadata {
  readonly domain: string;
  readonly priority: ResourcePriority;
  readonly summary: string;
  readonly prompts: readonly string[];
  readonly tools: readonly string[];
  readonly tags: readonly string[];
  readonly bundle: {
    readonly id: string;
    readonly title: string;
    readonly summary: string;
    readonly order: number;
  };
  readonly order: number;
  readonly relatedResources: readonly string[];
}

export interface KnowledgeResourceDefinition {
  readonly uri: string;
  readonly name: string;
  readonly description: string;
  readonly mimeType: "text/markdown" | "application/yaml";
  readonly metadata: KnowledgeResourceMetadata;
  readonly relativePath?: string;
  readonly buildContent?: (resources: readonly KnowledgeResourceDefinition[]) => string;
}

const KNOWLEDGE_BUNDLES: readonly KnowledgeBundle[] = [
  {
    id: "guide",
    title: "Guides & Orientation",
    summary: "Mandatory workflow and safety guidance before issuing any C64 commands.",
    prompts: ["basic-program", "assembly-program", "memory-debug", "cross-platform-demo", "preset-music-demo"],
    tools: ["c64_program upload_run_basic", "c64_program upload_run_asm", "c64_program cross_platform_greeting", "c64_sound play_preset", "c64_memory read_screen", "c64_memory read"],
    resources: [
      {
        uri: RESOURCE_URIS.guide.bootstrap,
        name: "Workflow Rules & Best Practices",
        description: "CRITICAL: Mandatory workflow rules for all C64 programming",
        relativePath: "data/context/bootstrap.md",
        priority: "critical",
        summary: "Step-by-step rules for safe automation, verification, and rollback on the C64.",
          prompts: ["basic-program", "assembly-program", "memory-debug", "cross-platform-demo", "preset-music-demo"],
        tools: ["c64_program upload_run_basic", "c64_program upload_run_asm", "c64_program cross_platform_greeting", "c64_sound play_preset", "c64_memory read_screen", "c64_memory read"],
        tags: ["workflow", "safety"],
      },
      {
        uri: RESOURCE_URIS.guide.fastPaths,
        name: "Fast Path Workflows",
        description: "Shortest reliable workflows for common C64U and VICE tasks, including dual-backend demos.",
        relativePath: "data/context/fast-paths.md",
        priority: "critical",
        summary: "Condensed routing guide for one-call demos, backend switching, and when to prefer orchestration over manual tool composition.",
        prompts: ["basic-program", "graphics-demo", "cross-platform-demo", "sid-music", "preset-music-demo"],
        tools: ["c64_program", "c64_sound", "c64_select_backend", "c64_memory", "c64_graphics"],
        relatedResources: [RESOURCE_URIS.guide.bootstrap, PLATFORM_RESOURCE_URI],
        tags: ["workflow", "fast-path", "routing"],
      },
    ],
  },
  {
    id: "gamedev",
    title: "C64 Game Development",
    summary: "Start at c64://gamedev/index for any game request; it picks the target (modern Ultimate by default, or stock C64) and lists which other resources to read.",
    prompts: ["game-development", "assembly-program"],
    tools: ["c64_program", "c64_memory", "c64_graphics", "c64_debug", "c64_test", "c64_select_backend", "c64_config"],
    resources: [
      {
        uri: RESOURCE_URIS.gamedev.index,
        name: "Game Development Index (read first)",
        description: "CRITICAL: Read first when asked to write, port or extend a C64 game; chooses modern C64U/Ultimate (default) or stock C64 and lists which resources to read by game type.",
        relativePath: "data/gamedev/index.md",
        priority: "critical",
        summary: "Target decision, reading plan by game type, resource table with sizes, and the c64bridge dev loop for games.",
        prompts: ["game-development"],
        tools: ["c64_program", "c64_memory", "c64_graphics", "c64_select_backend"],
        relatedResources: [RESOURCE_URIS.gamedev.architecture, RESOURCE_URIS.gamedev.techniques, RESOURCE_URIS.gamedev.toolchain, RESOURCE_URIS.gamedev.references, RESOURCE_URIS.ultimate.hardware, RESOURCE_URIS.graphics.vic.spec, RESOURCE_URIS.graphics.spriteCharset.bestPractices, RESOURCE_URIS.memory.map, RESOURCE_URIS.io.cia.spec, RESOURCE_URIS.sound.sid.spec, RESOURCE_URIS.assembly.spec6510, RESOURCE_URIS.guide.bootstrap],
        tags: ["game", "workflow", "routing", "modern", "authentic"],
      },
      {
        uri: RESOURCE_URIS.gamedev.architecture,
        name: "Game Architecture",
        description: "Read before choosing addresses, VIC bank, loader or IRQ layout for a C64 game (stock C64 and modern Ultimate): frame loop, state machine, cycle budgets and memory-map templates.",
        relativePath: "data/gamedev/architecture.md",
        priority: "critical",
        summary: "Frame-synchronous loop, state machine, frame and cycle budgets, memory-map templates for stock and REU-streaming games.",
        prompts: ["game-development"],
        tools: ["c64_program", "c64_memory", "c64_graphics", "c64_select_backend"],
        relatedResources: [RESOURCE_URIS.gamedev.index, RESOURCE_URIS.gamedev.techniques, RESOURCE_URIS.memory.map, RESOURCE_URIS.memory.zeroPageAndWorkspace, RESOURCE_URIS.graphics.vic.spec, RESOURCE_URIS.ultimate.reu, RESOURCE_URIS.ultimate.multisid],
        tags: ["game", "architecture", "memory"],
      },
      {
        uri: RESOURCE_URIS.gamedev.techniques,
        name: "Game Techniques",
        description: "Read when implementing raster IRQs, sprite multiplexing, scrolling, collision, joystick input, music/SFX (also several SIDs), random numbers, PAL/NTSC handling or Ultimate start-up checks (turbo probe) in a C64 game (stock C64 and modern Ultimate).",
        relativePath: "data/gamedev/techniques.md",
        priority: "critical",
        summary: "Compact 6502 recipes for the techniques most C64 games need, each with reference projects to study.",
        prompts: ["game-development", "assembly-program"],
        tools: ["c64_program", "c64_memory", "c64_graphics", "c64_select_backend"],
        relatedResources: [RESOURCE_URIS.gamedev.index, RESOURCE_URIS.gamedev.architecture, RESOURCE_URIS.graphics.vic.spec, RESOURCE_URIS.graphics.spriteCharset.bestPractices, RESOURCE_URIS.io.cia.spec, RESOURCE_URIS.io.spec, RESOURCE_URIS.sound.sid.spec, RESOURCE_URIS.sound.sid.fileFormat, RESOURCE_URIS.assembly.spec6510, RESOURCE_URIS.ultimate.multisid, RESOURCE_URIS.ultimate.hardware],
        tags: ["game", "irq", "sprites", "scrolling", "input", "sound"],
      },
      {
        uri: RESOURCE_URIS.gamedev.toolchain,
        name: "Game Toolchain",
        description: "Read when setting up a C64 game project, choosing an assembler or compiler, building PRG/D64/CRT files, or testing on VICE and hardware through c64bridge (stock C64 and modern Ultimate).",
        relativePath: "data/gamedev/toolchain.md",
        priority: "reference",
        summary: "Assembler and compiler choice, Makefile build, Exomizer packing, VICE and hardware test loop, .cfg and REU image for modern releases.",
        prompts: ["game-development", "assembly-program"],
        tools: ["c64_program", "c64_memory", "c64_graphics", "c64_select_backend"],
        relatedResources: [RESOURCE_URIS.gamedev.index, RESOURCE_URIS.gamedev.architecture, RESOURCE_URIS.assembly.spec6510, RESOURCE_URIS.vice.binaryMonitorSpec, RESOURCE_URIS.kernal.romRoutines],
        tags: ["game", "toolchain", "build"],
      },
      {
        uri: RESOURCE_URIS.gamedev.references,
        name: "Game References",
        description: "Read to find real games and projects to learn from, with the technique each is known for and where to read it: modern Ultimate (UCI, REU, Upic, turbo) projects and classic stock C64 games.",
        relativePath: "data/gamedev/references.md",
        priority: "supplemental",
        summary: "Modern Ultimate projects and classic C64 games mapped to techniques, with licence cautions for reuse.",
        prompts: ["game-development"],
        tools: ["c64_program", "c64_memory", "c64_graphics", "c64_select_backend"],
        relatedResources: [RESOURCE_URIS.gamedev.index, RESOURCE_URIS.gamedev.techniques, RESOURCE_URIS.gamedev.toolchain, RESOURCE_URIS.ultimate.hardware],
        tags: ["game", "references", "examples"],
      },
      {
        uri: RESOURCE_URIS.gamedev.tools,
        name: "Game Tools and Libraries",
        description: "Read to choose a compiler, UCI library, host-side Ultimate CLI, loader, cruncher, asset converter, music tool or test tool for a C64 game: one default per job, what c64bridge already provides, and licence consequences.",
        relativePath: "data/gamedev/tools.md",
        priority: "reference",
        summary: "One default tool or library per job with facts (licence, tests, last release), the case for each alternative, and licence cautions.",
        prompts: ["game-development", "assembly-program"],
        tools: ["c64_project", "c64_program", "c64_graphics", "c64_sound", "c64_sidsource", "c64_test"],
        relatedResources: [RESOURCE_URIS.gamedev.index, RESOURCE_URIS.gamedev.toolchain, RESOURCE_URIS.gamedev.references, RESOURCE_URIS.ultimate.uci],
        tags: ["game", "tools", "libraries"],
      },
      {
        uri: RESOURCE_URIS.gamedev.crashRecord,
        name: "Crash Record",
        description: "Read when a game must be diagnosed on C64U/U64 or U2 hardware after a crash (BRK, NMI, stalled main loop): the 16-byte crash_record block, handler contract, and a fixture that fills it.",
        relativePath: "data/gamedev/crash-record.md",
        priority: "reference",
        summary: "Layout of the crash_record block, BRK, NMI and watchdog handlers, how c64_debug diagnose decodes it, and an assembler fixture.",
        prompts: ["game-development"],
        tools: ["c64_debug", "c64_memory", "c64_program"],
        relatedResources: [RESOURCE_URIS.gamedev.index, RESOURCE_URIS.gamedev.architecture, RESOURCE_URIS.memory.map, RESOURCE_URIS.memory.zeroPageAndWorkspace],
        tags: ["game", "debug", "crash", "hardware"],
      },
      {
        uri: RESOURCE_URIS.gamedev.testHook,
        name: "Test Hook",
        description: "Read before writing a game that c64_test run_scenario should drive: the test-hook contract (frame counter, joystick bytes, input tape, halt frame) and its assembler include.",
        relativePath: "data/gamedev/test-hook.md",
        priority: "reference",
        summary: "Labels th_frame, th_mode, th_tape, th_halt, th_joy, th_poll; 3-byte tape runs; the portable-subset include.",
        prompts: ["game-development"],
        tools: ["c64_test", "c64_program", "c64_debug"],
        relatedResources: [RESOURCE_URIS.gamedev.index, RESOURCE_URIS.gamedev.techniques, RESOURCE_URIS.gamedev.toolchain],
        tags: ["game", "test", "input", "scenario"],
      },
      {
        uri: RESOURCE_URIS.gamedev.workflow,
        name: "Game Workflow",
        description: "Read one section when you reach the step: debug and measure, c64_test scenarios, unit tests and lint, music and sound effects, device setup.",
        relativePath: "data/gamedev/workflow.md",
        priority: "reference",
        summary: "Calls and arguments to debug, measure, test, lint, add sound and set up a device for a game.",
        prompts: ["game-development"],
        tools: ["c64_test", "c64_debug", "c64_program", "c64_sound", "c64_sidsource", "c64_config"],
        relatedResources: [RESOURCE_URIS.gamedev.index, RESOURCE_URIS.gamedev.testHook, RESOURCE_URIS.gamedev.crashRecord],
        tags: ["game", "test", "debug", "sound", "configuration"],
      },
      {
        uri: RESOURCE_URIS.gamedev.exemplar,
        name: "Game Exemplar",
        description: "Read for a complete working game project to copy from: c64project.json, two-zone raster split for 16 sprites, frame loop, SIDSource music, test hook, crash record and scenarios that pass on VICE PAL and NTSC.",
        relativePath: "examples/starfall/README.md",
        priority: "reference",
        summary: "Starfall, a single-screen shooter: design, memory map, raster plan with measured headroom, scenarios; its files are c64://gamedev/exemplar/<path>.",
        prompts: ["game-development"],
        tools: ["c64_project", "c64_test", "c64_debug", "c64_sound"],
        relatedResources: [RESOURCE_URIS.gamedev.index, RESOURCE_URIS.gamedev.techniques, RESOURCE_URIS.gamedev.testHook, RESOURCE_URIS.gamedev.crashRecord],
        tags: ["game", "example", "raster", "scenario"],
      },
      {
        uri: RESOURCE_URIS.gamedev.genres,
        name: "Game Genres",
        description: "Read when the game type is known (arcade, platformer, shooter, racing, RPG, adventure, strategy, 3D, multiplayer and more): what the stock C64 and modern Ultimate tracks change, cycle-budget terms, and which genre section to read.",
        relativePath: "data/gamedev/genres.md",
        priority: "reference",
        summary: "Two tracks per genre (modern Ultimate default, stock C64), 1 MHz timing that turbo keeps, budget terms with formulas, and a router to the genre sections.",
        prompts: ["game-development"],
        tools: ["c64_program", "c64_debug"],
        relatedResources: [RESOURCE_URIS.gamedev.index, RESOURCE_URIS.gamedev.genresAction, RESOURCE_URIS.gamedev.genresWorld, RESOURCE_URIS.gamedev.architecture, RESOURCE_URIS.gamedev.techniques],
        tags: ["game", "genre", "budget", "modern", "authentic"],
      },
      {
        uri: RESOURCE_URIS.gamedev.genresAction,
        name: "Game Genres: Action",
        description: "Read the section of your genre for a single-screen arcade or maze game, platformer, shoot-'em-up, run-and-gun, beat-'em-up or fighting game, sports, racing or rhythm game: reference games, screen, sprites, collision, data, budget, stock and modern tracks, pitfalls.",
        relativePath: "data/gamedev/genres-action.md",
        priority: "reference",
        summary: "Per-genre design of real-time sprite and scroll games with sourced reference games and PAL cycle budgets.",
        prompts: ["game-development"],
        tools: ["c64_program", "c64_debug"],
        relatedResources: [RESOURCE_URIS.gamedev.genres, RESOURCE_URIS.gamedev.techniques, RESOURCE_URIS.gamedev.architecture],
        tags: ["game", "genre", "platformer", "shooter", "racing"],
      },
      {
        uri: RESOURCE_URIS.gamedev.genresWorld,
        name: "Game Genres: Worlds and Systems",
        description: "Read the section of your genre for a puzzle, action-adventure or metroidvania, RPG, text or graphic adventure, strategy or simulation, 3D or multiplayer game: reference games, data layout, budget, stock and modern tracks, pitfalls.",
        relativePath: "data/gamedev/genres-world.md",
        priority: "reference",
        summary: "Per-genre design of data-heavy, turn-based, 3D and multiplayer games with sourced reference games and PAL cycle budgets.",
        prompts: ["game-development"],
        tools: ["c64_program", "c64_debug"],
        relatedResources: [RESOURCE_URIS.gamedev.genres, RESOURCE_URIS.gamedev.architecture, RESOURCE_URIS.ultimate.reu, RESOURCE_URIS.ultimate.networking],
        tags: ["game", "genre", "rpg", "adventure", "multiplayer"],
      },
    ],
  },
  {
    id: "ultimate",
    title: "Ultimate Device Features",
    summary: "Features of Ultimate 64 / C64 Ultimate hardware that a modern-target game can use after detection; absent on a stock C64 and in VICE.",
    prompts: ["game-development"],
    tools: ["c64_config", "c64_program", "c64_memory", "c64_select_backend"],
    resources: [
      {
        uri: RESOURCE_URIS.ultimate.hardware,
        name: "Ultimate Hardware Features",
        description: "Read for modern C64U/Ultimate 64 features (CPU turbo via D031, multiple SIDs, video, config, detection); not applicable to a stock C64.",
        relativePath: "data/ultimate/hardware.md",
        priority: "critical",
        summary: "Turbo, SID layout, video and palette, REU/UCI presence, model detection and config settings, with fallbacks for stock machines.",
        prompts: ["game-development"],
        tools: ["c64_config", "c64_program", "c64_memory", "c64_system"],
        relatedResources: [RESOURCE_URIS.gamedev.index, RESOURCE_URIS.ultimate.reu, RESOURCE_URIS.ultimate.uci, RESOURCE_URIS.ultimate.upic, RESOURCE_URIS.ultimate.multisid, RESOURCE_URIS.io.spec, RESOURCE_URIS.memory.map, RESOURCE_URIS.sound.sid.spec, RESOURCE_URIS.ultimate.networking, RESOURCE_URIS.ultimate.streaming],
        tags: ["ultimate", "turbo", "hardware", "modern"],
      },
      {
        uri: RESOURCE_URIS.ultimate.leds,
        name: "C64U LEDs",
        description: "Read before setting the keyboard lights or the case light of a modern C64U/Ultimate device from a program or by configuration.",
        relativePath: "data/ultimate/leds.md",
        priority: "reference",
        summary: "LED registers $D300 and $D200, key-to-LED and case light maps, firmware modes.",
        prompts: ["game-development"],
        tools: ["c64_config", "c64_memory"],
        relatedResources: [RESOURCE_URIS.ultimate.hardware],
        tags: ["ultimate", "led", "configuration"],
      },
      {
        uri: RESOURCE_URIS.ultimate.uci,
        name: "Ultimate Command Interface (UCI)",
        description: "Read when a modern C64U/Ultimate game must load files from the Ultimate, save data, use the network, change the palette or detect the device via the UCI registers at DF1B; not on a stock C64.",
        relativePath: "data/ultimate/uci.md",
        priority: "reference",
        summary: "UCI register protocol, command targets, file and REU loading, network, palette, safe use and detection.",
        prompts: ["game-development", "assembly-program"],
        tools: ["c64_config", "c64_program", "c64_memory", "c64_system"],
        relatedResources: [RESOURCE_URIS.ultimate.hardware, RESOURCE_URIS.ultimate.reu, RESOURCE_URIS.gamedev.index, RESOURCE_URIS.io.spec, RESOURCE_URIS.ultimate.networking, RESOURCE_URIS.ultimate.streaming],
        tags: ["ultimate", "uci", "files", "modern"],
      },
      {
        uri: RESOURCE_URIS.ultimate.reu,
        name: "Ultimate REU",
        description: "Read when a modern C64U/Ultimate game streams or stores data in the REU (registers DF00, DMA, preload, sizes); not on a stock C64 unless a real REU is fitted.",
        relativePath: "data/ultimate/reu.md",
        priority: "reference",
        summary: "REU registers, tested level-load and detection routines, DMA behaviour, enabling and preloading an image, streaming levels, graphics and samples.",
        prompts: ["game-development"],
        tools: ["c64_config", "c64_program", "c64_memory", "c64_system"],
        relatedResources: [RESOURCE_URIS.ultimate.hardware, RESOURCE_URIS.ultimate.uci, RESOURCE_URIS.gamedev.architecture, RESOURCE_URIS.memory.map, RESOURCE_URIS.io.spec, RESOURCE_URIS.ultimate.networking, RESOURCE_URIS.ultimate.streaming],
        tags: ["ultimate", "reu", "dma", "modern"],
      },
      {
        uri: RESOURCE_URIS.ultimate.upic,
        name: "Ultimate Upic Graphics",
        description: "Read when a request mentions Upic or a 384x256 16-colour attribute-free full-screen game on a modern C64U/Ultimate at turbo speed; not for a stock C64.",
        relativePath: "data/ultimate/upic.md",
        priority: "supplemental",
        summary: "Cycle-exact border-colour technique for 384x256 16-colour graphics, framebuffer, palette use and limits.",
        prompts: ["game-development"],
        tools: ["c64_config", "c64_program", "c64_memory", "c64_system"],
        relatedResources: [RESOURCE_URIS.ultimate.hardware, RESOURCE_URIS.ultimate.reu, RESOURCE_URIS.graphics.vic.spec, RESOURCE_URIS.gamedev.index, RESOURCE_URIS.ultimate.streaming],
        tags: ["ultimate", "upic", "graphics", "modern"],
      },
      {
        uri: RESOURCE_URIS.ultimate.multisid,
        name: "Ultimate Multi-SID Control",
        description: "Read when a modern C64U/Ultimate game uses more than one SID, sets SID addresses, range splits, pan or the mixer at run time, or must work with empty sockets, one or two real SIDs or SID replacements; not on a stock C64.",
        relativePath: "data/ultimate/multisid.md",
        priority: "reference",
        summary: "Verified control recipe per owner configuration (8 SIDs, or 10 with a chip in each socket), address map, range split and mirroring, mixer and pan, UCI LOAD_CONFIG setup and restore, ENV3 detection, sound differences.",
        prompts: ["game-development"],
        tools: ["c64_config", "c64_program", "c64_memory", "c64_sound"],
        relatedResources: [RESOURCE_URIS.ultimate.hardware, RESOURCE_URIS.ultimate.uci, RESOURCE_URIS.sound.sid.spec, RESOURCE_URIS.gamedev.index],
        tags: ["ultimate", "sid", "multisid", "modern"],
      },
      {
        uri: RESOURCE_URIS.ultimate.networking,
        name: "Ultimate Networking",
        description: "Read when a modern C64U/Ultimate program talks to a host or to another Ultimate (multiplayer, high scores, a host feeding a running program, modem or BBS use): UCI sockets, the port 64 DMA service, ACIA modem emulation, measured latencies; not on a stock C64.",
        relativePath: "data/ultimate/networking.md",
        priority: "reference",
        summary: "Network paths at a glance with measured latency and throughput, UCI socket limits, port 64 frame format, modem emulation, and recipes for peer-to-peer, relay and host-fed programs.",
        prompts: ["game-development", "assembly-program"],
        tools: ["c64_config", "c64_program", "c64_memory"],
        relatedResources: [RESOURCE_URIS.ultimate.uci, RESOURCE_URIS.ultimate.hardware, RESOURCE_URIS.ultimate.reu, RESOURCE_URIS.gamedev.architecture, RESOURCE_URIS.gamedev.index],
        tags: ["ultimate", "network", "uci", "modern"],
      },
      {
        uri: RESOURCE_URIS.ultimate.streaming,
        name: "Ultimate Sampled Audio and Picture Streaming",
        description: "Read when a modern C64U/Ultimate program plays sampled audio, or loads pictures or animation from USB/SD during a demo or game: sampler data format, rate choice, REU ring buffer, Upic picture files; not on a stock C64.",
        relativePath: "data/ultimate/streaming.md",
        priority: "reference",
        summary: "Ultimate Audio sampler data format and rates, ring buffer fed by LOAD_REU, picture file layout for Upic, animation file rules, per-frame scheduling of UCI commands.",
        prompts: ["game-development"],
        tools: ["c64_config", "c64_program", "c64_memory", "c64_sound"],
        relatedResources: [RESOURCE_URIS.ultimate.hardware, RESOURCE_URIS.ultimate.reu, RESOURCE_URIS.ultimate.uci, RESOURCE_URIS.ultimate.upic, RESOURCE_URIS.ultimate.networking, RESOURCE_URIS.gamedev.index],
        tags: ["ultimate", "sampler", "upic", "streaming", "modern"],
      },
      {
        uri: RESOURCE_URIS.ultimate.converters,
        name: "Converter Output Layouts",
        description: "Data files written by convert_sample, convert_upic and convert_led",
        relativePath: "data/ultimate/converters.md",
        priority: "supplemental",
        summary: "Arguments, accepted inputs and byte layouts of the sample, Upic picture and LED converters.",
        prompts: ["game-development"],
        tools: ["c64_sound convert_sample", "c64_graphics convert_upic", "c64_graphics convert_led"],
        tags: ["ultimate", "converter"],
      },
      {
        uri: RESOURCE_URIS.ultimate.testserver,
        name: "Host Test Server for Network Games",
        description: "Leaderboard and matchmaking server that run_scenario starts for a test run",
        relativePath: "data/ultimate/testserver.md",
        priority: "supplemental",
        summary: "Server argument of c64_test run_scenario, its line protocol and the request log.",
        prompts: ["game-development"],
        tools: ["c64_test run_scenario"],
        tags: ["ultimate", "network", "test"],
      },
      {
        uri: RESOURCE_URIS.ultimate.bench,
        name: "Ultimate Turbo Benchmark",
        description: "Read when you need to measure CPU cycles per frame, badline or sprite cost, REU DMA speed or the reset 1 MHz window on a modern C64U/Ultimate, or to rerun the published measurements.",
        relativePath: "data/ultimate/bench/README.md",
        priority: "supplemental",
        summary: "Benchmark programs, result block layout, decoding formulas and a step-by-step rerun recipe using only c64bridge tools.",
        prompts: ["game-development"],
        tools: ["c64_config", "c64_program", "c64_memory", "c64_select_backend"],
        relatedResources: [RESOURCE_URIS.ultimate.hardware, RESOURCE_URIS.ultimate.reu, RESOURCE_URIS.gamedev.architecture, RESOURCE_URIS.io.cia.spec],
        tags: ["ultimate", "turbo", "benchmark", "measurement"],
      },
    ],
  },
  {
    id: "vice",
    title: "VICE Emulator",
    summary: "Critical Binary Monitor protocol guidance for any workflow that targets the VICE backend.",
    prompts: [
      "hello-world",
      "basic-program",
      "cross-platform-demo",
      "preset-music-demo",
      "assembly-program",
      "sid-music",
      "graphics-demo",
      "memory-debug",
      "drive-manager",
    ],
    tools: ["c64_program", "c64_memory", "c64_debug", "c64_vice", "c64_system"],
    resources: [
      {
        uri: RESOURCE_URIS.vice.binaryMonitorSpec,
        name: "VICE Binary Monitor Specification",
        description: "Critical VICE Binary Monitor reference for emulator-backed workflows and debugger operations.",
        relativePath: "data/vice/vice-binary-monitor-spec.md",
        priority: "critical",
        summary: "Transport framing, single-client constraints, command semantics, and monitor side effects that shape all VICE-backed operations.",
        prompts: [
          "hello-world",
          "basic-program",
          "cross-platform-demo",
          "preset-music-demo",
          "assembly-program",
          "sid-music",
          "graphics-demo",
          "memory-debug",
          "drive-manager",
        ],
        tools: ["c64_program", "c64_memory", "c64_debug", "c64_vice", "c64_system"],
        relatedResources: [
          RESOURCE_URIS.guide.bootstrap,
          RESOURCE_URIS.guide.fastPaths,
          PLATFORM_RESOURCE_URI,
        ],
        tags: ["vice", "binary-monitor", "emulator", "debugger"],
      },
    ],
  },
  {
    id: "languages",
    title: "Programming Languages",
    summary: "Language references required before generating BASIC or 6502 assembly programs.",
    prompts: ["basic-program", "assembly-program"],
    tools: ["c64_program upload_run_basic", "c64_program upload_run_asm", "c64_memory read_screen", "c64_memory read"],
    resources: [
      {
        uri: RESOURCE_URIS.basic.spec,
        name: "Commodore BASIC v2 Specification",
        description: "Complete BASIC v2 reference. READ THIS BEFORE generating any BASIC code!",
        relativePath: "data/basic/basic-spec.md",
        priority: "critical",
        summary: "Token definitions, syntax rules, and device I/O guidance for BASIC v2.",
        prompts: ["basic-program"],
        tools: ["c64_program upload_run_basic", "c64_memory read_screen"],
        relatedResources: [RESOURCE_URIS.guide.bootstrap, RESOURCE_URIS.basic.pitfalls],
        tags: ["basic", "language"],
      },
      {
        uri: RESOURCE_URIS.basic.pitfalls,
        name: "BASIC Pitfalls & Gotchas",
        description: "Common mistakes and gotchas when writing Commodore BASIC v2 programs",
        relativePath: "data/basic/basic-pitfalls.md",
        priority: "reference",
        summary: "Quickref covering quotation handling, line length, tokenization, variable names, and other BASIC traps.",
        prompts: ["basic-program"],
        tools: ["c64_program upload_run_basic"],
        relatedResources: [RESOURCE_URIS.basic.spec],
        tags: ["basic", "pitfalls", "quickref"],
      },
      {
        uri: RESOURCE_URIS.assembly.spec6510,
        name: "6502/6510 Assembly Reference",
        description: "Full instruction set and addressing modes. READ THIS BEFORE generating assembly!",
        relativePath: "data/assembly/assembly-spec.md",
        priority: "critical",
        summary: "Official opcode matrix, addressing modes, and zero-page strategy for the 6510 CPU.",
        prompts: ["assembly-program"],
  tools: ["c64_program upload_run_asm", "c64_memory read"],
        relatedResources: [RESOURCE_URIS.gamedev.techniques, RESOURCE_URIS.guide.bootstrap],
        tags: ["assembly", "language"],
      },
      {
        uri: RESOURCE_URIS.assembly.recipes,
        name: "Assembly Recipes",
        description: "Line input, printing numbers and strings, fill, copy, string compare and a two-word command parser",
        relativePath: "data/assembly/recipes.md",
        priority: "reference",
        summary: "Tested routines for tools and text adventures: text input and output, memory and strings.",
        prompts: ["assembly-program"],
        tools: ["c64_program upload_run_asm"],
        tags: ["assembly", "recipes"],
      },
    ],
  },
  {
    id: "audio",
    title: "SID & Audio",
    summary: "All references needed to compose, play, and verify SID music.",
    prompts: ["sid-music"],
    tools: ["c64_sound"],
    resources: [
      {
        uri: RESOURCE_URIS.sound.sid.spec,
        name: "SID Chip Programming Guide",
        description: "Sound Interface Device registers and music programming",
  relativePath: "data/sound/sid-spec.md",
        priority: "critical",
        summary: "Register map, waveform behaviour, and ADSR envelopes for expressive SID playback.",
        prompts: ["sid-music"],
        tools: ["c64_sound"],
        relatedResources: [RESOURCE_URIS.gamedev.index, RESOURCE_URIS.sound.sidsource.quick, RESOURCE_URIS.sound.sid.fileFormat],
        tags: ["sid", "audio"],
      },
      {
        uri: RESOURCE_URIS.sound.jobs,
        name: "Music and Sound Jobs",
        description: "Steps for every music and sound job except a new tune: play, convert, render, check, effects for games, preserve.",
        relativePath: "data/sound/music-jobs.md",
        priority: "supplemental",
        summary: "One section for each job; read only that one.",
        prompts: ["sid-music"],
        tools: ["c64_sound", "c64_sidsource"],
        relatedResources: [RESOURCE_URIS.sound.sidsource.quick, RESOURCE_URIS.sound.sidsource.spec],
        tags: ["sid", "audio"],
      },
      {
        uri: RESOURCE_URIS.sound.sidsource.quick,
        name: "SIDSource Quick Card",
        description: "One-page summary of the SIDSource format for composing a score; read it before the full specification.",
        relativePath: "data/sound/sidsource-quick.md",
        priority: "critical",
        summary: "Rules, pattern syntax, instruments, form and a skeleton score in one page.",
        prompts: ["sid-music"],
        tools: ["c64_sound", "c64_sidsource"],
        relatedResources: [RESOURCE_URIS.sound.sidsource.spec, RESOURCE_URIS.sound.examples],
        tags: ["sid", "format"],
      },
      {
        uri: RESOURCE_URIS.sound.sidsource.spec,
        name: "SIDSOURCE Music Format Specification",
        description: "Full reference of the YAML music format for the SID chip; read the quick card first.",
        relativePath: "data/sound/sidsource.md",
        priority: "reference",
        summary: "Every field, range, default and error of the SIDSOURCE format, for details the quick card does not cover.",
        prompts: ["sid-music"],
        tools: ["c64_sound", "c64_sidsource"],
        relatedResources: [RESOURCE_URIS.sound.sidsource.quick, RESOURCE_URIS.sound.sid.spec, RESOURCE_URIS.sound.sid.fileFormat],
        tags: ["sid", "format"],
      },
      {
        uri: RESOURCE_URIS.sound.examples,
        name: "Original SIDSOURCE Compositions",
        description: "Choose a playable SIDSOURCE example by style or SID technique.",
        priority: "reference",
        summary: "Music presets with annotated SIDSOURCE scores.",
        prompts: ["sid-music"],
        tools: ["c64_sound"],
        relatedResources: [RESOURCE_URIS.sound.sidsource.quick],
      },
      ...SIDSOURCE_SCORE_RESOURCES.map(({ name, title, style }): BundleResourceDefinition => ({
        uri: `${RESOURCE_URIS.sound.examples}/${name}`,
        name: title,
        description: style,
        relativePath: sidSourceExamplePath(name),
        mimeType: "application/yaml",
        priority: "supplemental",
        summary: style,
        prompts: ["sid-music"],
        tools: ["c64_sound"],
        relatedResources: [RESOURCE_URIS.sound.examples, RESOURCE_URIS.sound.sidsource.quick],
      })),
      {
        uri: RESOURCE_URIS.sound.sid.fileFormat,
        name: "SID File Structure Reference",
        description: "Breakdown of the SID file format layout and metadata",
  relativePath: "data/sound/sid-file-structure.md",
        priority: "reference",
        summary: "Explains PSID/RSID headers, metadata blocks, and compatibility notes for imported music.",
        prompts: ["sid-music"],
        tools: ["c64_sound"],
        relatedResources: [RESOURCE_URIS.sound.sid.spec, RESOURCE_URIS.sound.sidsource.quick],
        tags: ["sid", "format"],
      },
      {
        uri: RESOURCE_URIS.sound.sid.bestPractices,
        name: "SID Programming Best Practices",
        description: "Expressive SID composition defaults, ADSR guidance, and musical phrasing tips.",
  relativePath: "data/sound/sid-programming-best-practices.md",
        priority: "reference",
        summary: "Captures proven waveforms, ADSR presets, phrasing, and verification workflow for pleasant SID music.",
        prompts: ["sid-music"],
        tools: ["c64_sound"],
        relatedResources: [RESOURCE_URIS.sound.sid.spec, RESOURCE_URIS.sound.sidsource.quick],
        tags: ["sid", "best-practices", "audio"],
      },
    ],
  },
  {
    id: "graphics",
    title: "Graphics & VIC-II",
    summary: "Key material for PETSCII art, sprites, and raster control on the VIC-II.",
    prompts: ["graphics-demo"],
    tools: ["c64_graphics", "c64_memory"],
    resources: [
      {
        uri: RESOURCE_URIS.graphics.vic.spec,
        name: "VIC-II Graphics Specification",
        description: "Video chip, sprites, raster programming, and timing",
  relativePath: "data/graphics/vic-spec.md",
        priority: "critical",
        summary: "Covers raster timing, sprite control, colour RAM, and bitmap modes on the VIC-II.",
        prompts: ["graphics-demo"],
        tools: ["c64_graphics", "c64_memory"],
        relatedResources: [RESOURCE_URIS.gamedev.index, RESOURCE_URIS.assembly.spec6510, RESOURCE_URIS.graphics.characterSet, RESOURCE_URIS.graphics.petscii.styleGuide],
        tags: ["vic", "graphics"],
      },
      {
        uri: RESOURCE_URIS.graphics.drawing,
        name: "Drawing and Converting Graphics",
        description: "Sprites, fonts, tiles, PETSCII and pictures from SVG, text, image files and image generators; animations; captured frames",
  relativePath: "data/graphics/drawing.md",
        priority: "reference",
        summary: "Input formats, limits and results of the c64_graphics operations that turn drawings and pictures into C64 data.",
        prompts: ["graphics-demo"],
        tools: ["c64_graphics"],
        relatedResources: [RESOURCE_URIS.graphics.vic.spec, RESOURCE_URIS.graphics.spriteCharset.bestPractices],
        tags: ["sprites", "charset", "animation", "graphics"],
      },
      {
        uri: RESOURCE_URIS.graphics.characterSet,
        name: "PETSCII Character Set Reference",
        description: "Complete PETSCII character codes, screen codes, and glyph mappings",
  relativePath: "data/graphics/character-set.csv",
        priority: "reference",
        summary: "Character code table mapping PETSCII codes to screen codes, glyphs, and keyboard input.",
        prompts: ["graphics-demo"],
        tools: ["c64_graphics"],
        relatedResources: [RESOURCE_URIS.graphics.vic.spec, RESOURCE_URIS.graphics.petscii.styleGuide],
        tags: ["petscii", "charset", "graphics"],
      },
      {
        uri: RESOURCE_URIS.graphics.petscii.styleGuide,
        name: "PETSCII Style Guide and Presets",
        description: "Colour combinations, contrast guidelines, and recommended presets for PETSCII art",
  relativePath: "data/graphics/petscii-style-guide.md",
        priority: "reference",
        summary: "Documents colour palette, readability presets, dithering patterns, and best practices for creating artistic and readable PETSCII displays.",
        prompts: ["graphics-demo"],
        tools: ["c64_graphics"],
        relatedResources: [RESOURCE_URIS.graphics.vic.spec, RESOURCE_URIS.graphics.characterSet, RESOURCE_URIS.graphics.spriteCharset.bestPractices],
        tags: ["petscii", "style", "colours", "graphics"],
      },
      {
        uri: RESOURCE_URIS.graphics.spriteCharset.bestPractices,
        name: "Sprite & Charset Workflows Best Practices",
        description: "Comprehensive guide to creating, managing, and deploying sprites and custom character sets",
  relativePath: "data/graphics/sprite-charset-best-practices.md",
        priority: "reference",
        summary: "Documents sprite and charset workflows, memory layout, VIC-II configuration, common pitfalls, and proven techniques for hardware-accelerated graphics.",
        prompts: ["graphics-demo"],
        tools: ["c64_graphics", "c64_memory", "c64_program"],
        relatedResources: [RESOURCE_URIS.gamedev.index, RESOURCE_URIS.graphics.vic.spec, RESOURCE_URIS.graphics.characterSet, RESOURCE_URIS.graphics.petscii.styleGuide, RESOURCE_URIS.memory.map],
        tags: ["sprites", "charset", "graphics", "workflows"],
      },
    ],
  },
  {
    id: "memory",
    title: "Memory & I/O Reference",
    summary: "Critical tables for RAM layout, zero-page vectors, and peripheral I/O registers.",
    prompts: ["memory-debug", "assembly-program"],
  tools: ["c64_memory read", "c64_memory write", "c64_config read_debugreg", "c64_config write_debugreg"],
    resources: [
      {
        uri: RESOURCE_URIS.memory.map,
        name: "C64 Memory Map",
        description: "Complete RAM, ROM, and I/O address map for the Commodore 64.",
        relativePath: "data/memory/memory-map.md",
        priority: "critical",
        summary: "Page-by-page breakdown of the 64 KB address space with hardware, ROM, and RAM regions.",
        prompts: ["memory-debug", "assembly-program"],
  tools: ["c64_memory read", "c64_memory write"],
        relatedResources: [RESOURCE_URIS.gamedev.index, 
          RESOURCE_URIS.memory.zeroPageAndWorkspace,
          RESOURCE_URIS.basic.romRoutines,
          RESOURCE_URIS.kernal.romRoutines,
          RESOURCE_URIS.io.spec,
          RESOURCE_URIS.io.cia.spec,
          RESOURCE_URIS.assembly.spec6510,
        ],
        tags: ["memory", "hardware"],
      },
      {
        uri: RESOURCE_URIS.memory.zeroPageAndWorkspace,
        name: "Low Memory Usage Guide",
        description: "Zero-page and system vector reference for low-memory addresses.",
        relativePath: "data/memory/low-memory-map.md",
        priority: "reference",
        summary: "Documents zero-page variables, BASIC pointers, and KERNAL workspace addresses.",
        prompts: ["memory-debug", "assembly-program"],
  tools: ["c64_memory read", "c64_memory write"],
        relatedResources: [
          RESOURCE_URIS.memory.map,
          RESOURCE_URIS.basic.romRoutines,
          RESOURCE_URIS.kernal.romRoutines,
          RESOURCE_URIS.assembly.spec6510,
        ],
        tags: ["memory", "zero-page"],
      },
      {
        uri: RESOURCE_URIS.basic.romRoutines,
        name: "BASIC ROM Routines Memory Map",
        description: "Memory-map-style breakdown of BASIC ROM routines, tables, parser helpers, and entry points.",
        relativePath: "data/basic/rom-routines.md",
        priority: "reference",
        summary: "Maps BASIC ROM landmarks, reusable interpreter routines, numeric helpers, string helpers, and C64-specific BASIC continuation entries.",
        prompts: ["memory-debug", "assembly-program", "basic-program"],
        tools: ["c64_memory read", "c64_memory write"],
        relatedResources: [
          RESOURCE_URIS.memory.map,
          RESOURCE_URIS.memory.zeroPageAndWorkspace,
          RESOURCE_URIS.kernal.romRoutines,
          RESOURCE_URIS.basic.spec,
          RESOURCE_URIS.assembly.spec6510,
        ],
        tags: ["memory", "basic", "rom"],
      },
      {
        uri: RESOURCE_URIS.basic.api,
        name: "BASIC ROM Call Reference",
        description: "Callable BASIC ROM routines with their inputs and outputs",
        relativePath: "data/api/basic-api-spec.md",
        priority: "reference",
        summary: "Entry address, registers in and out, and side effects of the BASIC ROM routines and the tokens.",
        prompts: ["memory-debug", "assembly-program"],
        tools: ["c64_program upload_run_asm"],
        tags: ["basic", "rom", "api"],
      },
      {
        uri: RESOURCE_URIS.kernal.romRoutines,
        name: "KERNAL ROM Routines Memory Map",
        description: "Memory-map-style breakdown of KERNAL ROM routines, vectors, tables, and entry points.",
        relativePath: "data/kernal/rom-routines.md",
        priority: "reference",
        summary: "Maps KERNAL ROM vectors, jump table entries, internal routines, serial/tape/screen services, and reset handlers.",
        prompts: ["memory-debug", "assembly-program"],
  tools: ["c64_memory read", "c64_memory write"],
        relatedResources: [
          RESOURCE_URIS.memory.map,
          RESOURCE_URIS.memory.zeroPageAndWorkspace,
          RESOURCE_URIS.basic.romRoutines,
          RESOURCE_URIS.io.spec,
          RESOURCE_URIS.assembly.spec6510,
        ],
        tags: ["memory", "kernal"],
      },
      {
        uri: RESOURCE_URIS.kernal.api,
        name: "KERNAL Call Reference",
        description: "Every KERNAL jump table routine with its inputs, outputs and error return",
        relativePath: "data/api/kernal-api-spec.md",
        priority: "reference",
        summary: "Call contract of the jump table: address, registers in and out, preconditions and error return.",
        prompts: ["memory-debug", "assembly-program"],
        tools: ["c64_program upload_run_asm"],
        tags: ["kernal", "api"],
      },
      {
        uri: RESOURCE_URIS.io.spec,
        name: "C64 I/O Register Map",
        description: "Comprehensive table of memory-mapped hardware registers.",
        relativePath: "data/io/io-spec.md",
        priority: "critical",
        summary: "Covers VIC-II, SID, CIA, and system control registers with address ranges and usage notes.",
        prompts: ["memory-debug", "assembly-program"],
  tools: ["c64_memory read", "c64_memory write", "c64_config read_debugreg", "c64_config write_debugreg"],
        relatedResources: [RESOURCE_URIS.gamedev.index, 
          RESOURCE_URIS.memory.map,
          RESOURCE_URIS.memory.zeroPageAndWorkspace,
          RESOURCE_URIS.io.cia.spec,
          RESOURCE_URIS.assembly.spec6510,
        ],
        tags: ["io", "hardware"],
      },
      {
        uri: RESOURCE_URIS.io.cia.spec,
        name: "CIA Register Reference",
        description: "Timer, keyboard, and peripheral register reference for CIA chips.",
        relativePath: "data/io/cia-spec.md",
        priority: "reference",
        summary: "Details CIA 1/2 registers, timers, interrupts, and keyboard matrix layout.",
        prompts: ["memory-debug", "assembly-program"],
  tools: ["c64_memory read", "c64_memory write", "c64_config read_debugreg"],
        relatedResources: [RESOURCE_URIS.gamedev.index, 
          RESOURCE_URIS.io.spec,
          RESOURCE_URIS.memory.map,
          RESOURCE_URIS.memory.zeroPageAndWorkspace,
        ],
        tags: ["io", "hardware"],
      },
    ],
  },
  {
    id: "drive",
    title: "Disk Files & Drives",
    summary: "Files, directories and drive commands for programs that load, save or manage disks.",
    prompts: ["drive-manager", "assembly-program", "basic-program"],
    tools: ["c64_disk", "c64_drive", "c64_program upload_run_asm", "c64_program upload_run_basic"],
    resources: [
      {
        uri: RESOURCE_URIS.drive.spec,
        name: "Disk Files and Drive Reference",
        description: "LOAD, SAVE, sequential files, directory and error channel in BASIC and assembly; 1541 disk format and DOS commands",
        relativePath: "data/drive/drive-spec.md",
        priority: "reference",
        summary: "Code for file access with its error checks, then the DOS commands, error codes and disk layout of the 1541, 1571 and 1581.",
        prompts: ["drive-manager", "assembly-program", "basic-program"],
        tools: ["c64_disk", "c64_drive"],
        tags: ["disk", "drive", "files"],
      },
    ],
  },
  {
    id: "printer",
    title: "Printers & Hardcopy",
    summary: "Guides for Commodore MPS and Epson FX printing workflows, including prompts.",
    prompts: ["printer-job"],
    tools: ["c64_printer", "c64_printer print_text", "c64_printer print_bitmap"],
    resources: [
      {
        uri: RESOURCE_URIS.printer.spec,
        name: "Printer Programming Guide",
        description: "Commodore MPS and Epson FX printer control",
        relativePath: "data/printer/printer-spec.md",
        priority: "critical",
        summary: "Covers device setup, control codes, and Ultimate 64 integration for printers.",
        prompts: ["printer-job"],
        tools: ["c64_printer", "c64_printer print_text"],
        relatedResources: [
          RESOURCE_URIS.printer.commodore.text,
          RESOURCE_URIS.printer.epson.text,
        ],
        tags: ["printer", "spec"],
      },
      {
        uri: RESOURCE_URIS.printer.commodore.text,
        name: "Commodore Printer Text Guide",
        description: "Device 4 character printing reference for Commodore MPS printers",
        relativePath: "data/printer/printer-commodore.md",
        priority: "reference",
        summary: "Character sets, control codes, and formatting for Commodore MPS text output.",
        prompts: ["printer-job"],
        tools: ["c64_printer print_text"],
        relatedResources: [
          RESOURCE_URIS.printer.spec,
          RESOURCE_URIS.printer.commodore.bitmap,
        ],
        tags: ["printer", "commodore"],
      },
      {
        uri: RESOURCE_URIS.printer.commodore.bitmap,
        name: "Commodore Printer Bitmap Guide",
        description: "Bitmap and custom character printing workflow for Commodore printers",
        relativePath: "data/printer/printer-commodore-bitmap.md",
        priority: "reference",
        summary: "Details bitmap modes, graphics commands, and data layout for MPS bitmap printing.",
        prompts: ["printer-job"],
        tools: ["c64_printer print_bitmap"],
        relatedResources: [
          RESOURCE_URIS.printer.commodore.text,
          RESOURCE_URIS.printer.spec,
        ],
        tags: ["printer", "commodore", "graphics"],
      },
      {
        uri: RESOURCE_URIS.printer.epson.text,
        name: "Epson Printer Text Guide",
        description: "Text control sequences for Epson FX-compatible printers",
        relativePath: "data/printer/printer-epson.md",
        priority: "reference",
        summary: "Lists ESC/P control codes and formatting advice for Epson FX text output.",
        prompts: ["printer-job"],
        tools: ["c64_printer print_text"],
        relatedResources: [
          RESOURCE_URIS.printer.epson.bitmap,
          RESOURCE_URIS.printer.spec,
        ],
        tags: ["printer", "epson"],
      },
      {
        uri: RESOURCE_URIS.printer.epson.bitmap,
        name: "Epson Printer Bitmap Guide",
        description: "Bitmap printing and graphics control for Epson FX printers",
        relativePath: "data/printer/printer-epson-bitmap.md",
        priority: "reference",
        summary: "Explains bit-image modes, density options, and data packing for Epson bitmap jobs.",
        prompts: ["printer-job"],
        tools: ["c64_printer print_bitmap"],
        relatedResources: [
          RESOURCE_URIS.printer.epson.text,
          RESOURCE_URIS.printer.spec,
        ],
        tags: ["printer", "epson", "graphics"],
      },
      {
        uri: RESOURCE_URIS.printer.promptGuide,
        name: "Printer Prompt Templates",
        description: "Template prompts and workflow guidance for printer jobs",
        relativePath: "data/printer/printer-prompts.md",
        priority: "supplemental",
        summary: "Reusable prompt templates that drive complex printer jobs through the MCP server.",
        prompts: ["printer-job"],
        tools: ["c64_printer"],
        relatedResources: [
          RESOURCE_URIS.printer.spec,
          RESOURCE_URIS.printer.commodore.text,
          RESOURCE_URIS.printer.epson.text,
        ],
        tags: ["printer", "prompts"],
      },
    ],
  },
];

const CANONICAL_KNOWLEDGE_RESOURCE_URI_SET = new Set<string>(CANONICAL_KNOWLEDGE_RESOURCE_URIS);

const BASE_RESOURCES: readonly KnowledgeResourceDefinition[] = KNOWLEDGE_BUNDLES.flatMap(
  (bundle, bundleIndex) =>
    bundle.resources.map((resource, resourceIndex): KnowledgeResourceDefinition => {
      if (!CANONICAL_KNOWLEDGE_RESOURCE_URI_SET.has(resource.uri)) {
        throw new Error(
          `Knowledge resource URI ${resource.uri} is not part of the canonical resource set`,
        );
      }

      const baseResource = {
        uri: resource.uri,
        name: resource.name,
        description: resource.description,
        mimeType: resource.mimeType ?? "text/markdown",
        relativePath: resource.relativePath,
        metadata: {
          domain: bundle.id,
          priority: resource.priority,
          summary: resource.summary,
          prompts: resource.prompts,
          tools: resource.tools,
          tags: resource.tags ?? [],
          bundle: {
            id: bundle.id,
            title: bundle.title,
            summary: bundle.summary,
            order: bundleIndex,
          },
          order: resourceIndex,
          relatedResources: resource.relatedResources ?? [],
        },
      };
      
      // Add buildContent for resources that need dynamic generation
      if (resource.uri === RESOURCE_URIS.graphics.characterSet) {
        return { ...baseResource, buildContent: generateCharsetQuickref };
      }
      
      if (resource.uri === RESOURCE_URIS.sound.examples) {
        return {
          ...baseResource,
          buildContent: () => [
            "# Original SIDSOURCE compositions",
            "",
            'Use `c64_sound` with `op: "play_preset"` and a name below. Read the linked resource for the YAML score.',
            "",
            ...SIDSOURCE_EXAMPLES.map(({ name, title, style }) =>
              `- [${name}](${RESOURCE_URIS.sound.examples}/${name}) — **${title}**. ${style}.`),
            "",
            `Legacy arrangement: [fuer_elise](${RESOURCE_URIS.sound.examples}/fuer_elise).`,
            "",
            'Ultimate: use `configure: true` for stereo routing and turbo. `wall_of_sid` requires it and a fitted SID in socket 1; on VICE 3.11 it plays without it.',
          ].join("\n"),
        };
      }

      return baseResource;
    }),
);

const INDEX_RESOURCE: KnowledgeResourceDefinition = {
  uri: RESOURCE_URIS.guide.index,
  name: "C64 Knowledge Map",
  description: "Start here for a guided tour of all Commodore 64 knowledge resources",
  mimeType: "text/markdown",
  metadata: {
    domain: "guide",
    priority: "critical",
    summary: "Explains how to approach each knowledge bundle and when to consult it.",
    prompts: ["basic-program", "assembly-program", "sid-music", "graphics-demo", "printer-job", "memory-debug", "cross-platform-demo", "preset-music-demo"],
    tools: ["c64_program upload_run_basic", "c64_program upload_run_asm", "c64_sound generate", "c64_graphics render_petscii_text", "c64_printer", "c64_memory read"],
    tags: ["overview"],
    bundle: {
      id: "guide",
      title: "Knowledge Overview",
      summary: "Read this first to understand how the MCP server organizes Commodore 64 expertise.",
      order: -1,
    },
    order: 0,
    relatedResources: BASE_RESOURCES.map((resource) => resource.uri),
  },
  buildContent: (resources: readonly KnowledgeResourceDefinition[]) => renderKnowledgeIndex(resources),
};

const ALL_RESOURCES: readonly KnowledgeResourceDefinition[] = [...BASE_RESOURCES, INDEX_RESOURCE];

function renderKnowledgeIndex(resources: readonly KnowledgeResourceDefinition[]): string {
  const sections = KNOWLEDGE_BUNDLES.map((bundle) => {
    const bundleResources = resources.filter(
      (resource) => resource.metadata.bundle.id === bundle.id,
    );

    const entries = bundleResources
      .map((resource) => {
        const star = resource.metadata.priority === "critical" ? "★ " : "";
        const prompts = resource.metadata.prompts.length
          ? ` Prompts: ${resource.metadata.prompts
              .map((prompt) => `\`${prompt}\``)
              .join(", ")}.`
          : "";
        const tools = resource.metadata.tools.length
          ? ` Tools: ${resource.metadata.tools
              .map((tool) => `\`${tool}\``)
              .join(", ")}.`
          : "";
        const tags = resource.metadata.tags.length
          ? ` Tags: ${resource.metadata.tags.join(", ")}.`
          : "";
        return `- ${star}**${resource.name}** (\`${resource.uri}\`) — ${resource.metadata.summary}.${prompts}${tools}${tags}`;
      })
      .join("\n");

    return `## ${bundle.title}\n\n${bundle.summary}\n\n${entries}`;
  });

  return [
    "# C64 Knowledge Map",
    "Start with critical (★) entries before invoking tools or generating code.",
    ...sections,
  ].join("\n\n");
}

export function listKnowledgeResources(): readonly KnowledgeResourceDefinition[] {
  return ALL_RESOURCES;
}

export function getKnowledgeResource(
  uri: string,
): KnowledgeResourceDefinition | undefined {
  return ALL_RESOURCES.find((resource) => resource.uri === uri);
}

/** Files of the game exemplar, served as c64://gamedev/exemplar/<path> but not listed; its README names them. */
export const EXEMPLAR_FILES: Readonly<Record<string, string>> = {
  "c64project.json": "application/json",
  "src/main.asm": "text/plain",
  "src/shift.asm": "text/plain",
  "src/testhook.asm": "text/plain",
  "src/crash.asm": "text/plain",
  "music/starfall.sidsource.yaml": "application/yaml",
  "music/starfall.inc": "text/plain",
  "scenarios/start.json": "application/json",
  "scenarios/play.json": "application/json",
  "scenarios/gameover.json": "application/json",
  "scenarios/soak.json": "application/json",
  "scenarios/frames-pal.json": "application/json",
  "scenarios/frames-ntsc.json": "application/json",
};

export function readKnowledgeResource(
  uri: string,
  projectRoot: string,
): { uri: string; mimeType: string; text: string } | undefined {
  const exemplarPrefix = `${RESOURCE_URIS.gamedev.exemplar}/`;
  if (uri.startsWith(exemplarPrefix)) {
    const file = uri.slice(exemplarPrefix.length);
    const mimeType = Object.prototype.hasOwnProperty.call(EXEMPLAR_FILES, file) ? EXEMPLAR_FILES[file] : undefined;
    if (!mimeType) return undefined;
    return { uri, mimeType, text: readFileSync(join(projectRoot, "examples/starfall", file), "utf-8") };
  }
  const resource = getKnowledgeResource(uri);
  if (!resource) {
    return undefined;
  }

  if (resource.buildContent) {
    const baseResources = ALL_RESOURCES.filter(
      (item) => item.uri !== resource.uri,
    );
    return {
      uri,
      mimeType: resource.mimeType,
      text: resource.buildContent(baseResources),
    };
  }

  if (!resource.relativePath) {
    return undefined;
  }

  const fullPath = join(projectRoot, resource.relativePath);
  const text = linkServedDocuments(stripAssertionMarkers(readFileSync(fullPath, "utf-8")), resource.relativePath);

  return {
    uri,
    mimeType: resource.mimeType,
    text,
  };
}

/**
 * Replaces the name of another served document (`data/drive/drive-spec.md`, or a path relative to the document that names
 * it, in a Markdown link or in the text) with its resource URI: the repository path helps a reader on GitHub, but an MCP
 * client can open only the URI.
 */
export function linkServedDocuments(text: string, relativePath: string): string {
  const uriOf = (file: string) => BASE_RESOURCES.find((resource) => resource.relativePath === file)?.uri;
  return text.replace(/(?<![\w./:-])[\w.][\w./-]*\.md\b/g, (file) =>
    uriOf(posix.join(posix.dirname(relativePath), file)) ?? uriOf(file) ?? file);
}
