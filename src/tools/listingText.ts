import { EXPRESSION_SYNTAX } from "../testing/review/expression.js";
import type { JsonSchema } from "./types.js";

/**
 * Texts of tools/list. A client sends the listing of every loaded tool again with each request, so
 * these texts hold only what a model needs to choose an operation and to write a correct call. The
 * registry keeps the longer descriptions for validation errors, the README and
 * C64BRIDGE_VERBOSE_SCHEMA=1. An operation or parameter without an entry is listed with its
 * registry description; an empty text lists only the name.
 */
export interface ListingText {
  readonly description?: string;
  /** Words of requests that need this tool. Claude Code searches them (_meta anthropic/searchHint) and does not pass them to the model. */
  readonly searchHint?: string;
  readonly ops?: Readonly<Record<string, string>>;
  /** A text replaces the description; a schema replaces the whole published property. */
  readonly params?: Readonly<Record<string, string | JsonSchema>>;
  /**
   * Parameters that a call rarely needs, for the whole tool or as "op.name" for one operation. They are accepted, and
   * "..." in the line of the operation says that c64://help has them.
   */
  readonly unlisted?: readonly string[];
  /**
   * Rare operations. An entry is one line, with the text of its first operation; similar operations share it. The line names
   * only what all of them require, and the schema has only the parameters of the other operations.
   */
  readonly rare?: ReadonlyArray<readonly string[]>;
  /** The calls that do most jobs, at the start of the help of the operations that `start.ops` names and of the tool. */
  readonly start?: { readonly ops: readonly string[]; readonly text: string };
  /** Texts of c64://help for parameters whose registry description is missing or too short. */
  readonly help?: Readonly<Record<string, string>>;
  /** A word for parameters that many operations take together; the description says what it stands for. */
  readonly words?: Readonly<Record<string, readonly string[]>>;
}

/** Every address parameter also takes a number, but the text form is enough for a client. */
const ADDRESS: JsonSchema = { type: "string", description: "$C000, a label, label+2 or a system name (screen, CHROUT)." };
const MACHINE = "{turbo: 48, reu: {sizeMb: 16}, videoStandard: NTSC}";
const bare = (...names: readonly string[]): Record<string, string> => Object.fromEntries(names.map((name) => [name, ""]));

/** The functions of the code in run_js; src/testing/code/sandbox.ts has them. */
const CODE_HELP = `Your test in JavaScript. The C64 program comes in program or path. The code runs from top to bottom and starts at the program's first instruction. It is synchronous (no await); the machine stands still except in run, call, type and reset. It may be the path of a .js file.
  - run(n): n frames pass. run(n, fn): fn(frame) is called after each. A true from fn, or from a function of at, ends it early and is the result.
  - peek(a), word(a): a byte, a word. bytes(a, n): an array. poke(a, byte or [bytes]). a: "label", "label+2", "$D020" or a number. $D000-$DFFF are the chips (a SID register gives what was last written), all else is RAM, never the ROM above it. "cpu $E000" instead reads what the CPU sees there now.
  - disassemble(a, n): n instructions from a (RAM, or "cpu $E000") as text, one per line: address, bytes, mnemonic, operand, labels where known; * marks an undocumented opcode. log() it: a long return value is cut.
  - screen(): the text, 25 rows of 40 characters with "\\n" between them (reversed characters look like plain ones; codes: bytes(0x400, 1000)). cpu(): {pc, a, x, y, sp, flags, line, cycle}. frame: frames since the start.
  - call("label", {a, x, y}, frames = 3000): runs one routine as JSR does and gives {cycles, a, x, y, flags} at its return; put other inputs into memory with poke before. The program then goes on where it stood. cycles: to the cycle, RTS included, without the 6 of the JSR. Interrupts wait. The cycles that the VIC takes count; poke("$D011", 11); run(2) before the call switches the picture off.
  - joy1("fire left"), joy2(...): held until the next call; "" releases. type("HI{RETURN}"): gives each key when the program asks for one, while frames pass.
  - at("label", fn): fn(cpu) each time the CPU comes to this address, before the instruction; line and cycle are those of the raster beam. at("label") ends it.
  - pixel(x, y): colour 0-15. row(y), column(x): runs [[start, colour], ...]. picture(): {x, y, width, height, pixels}. x as for sprites (text begins at 24), y is the raster line (text begins at 51), on PAL and NTSC; the border is part of it.
  - shot("name"): the answer shows the picture. log(...values): one line with the frame. return value: the result. A throw, a BRK or a JAM ends the run.
  - disk("remove" | "insert" | "protect" | "unprotect" | "off" | "on"); without the argument disk there is no drive 8. reset(): off and on, the program starts again; variables stay.
  Files, network and timers do not exist here. At most 5 minutes, and 10 s between two runs`;

export const LISTING_TEXT: Readonly<Record<string, ListingText>> = {
  c64_program: {
    description: "Run BASIC, assembly, PRG, CRT; check source.",
    searchHint: "run start launch load BASIC program listing, test and check a game, demo or tool after a change, typed input, save and load, disk errors, NTSC, assemble 6502 assembly machine code, prg file, crt cartridge, greeting hello world, lint",
    ops: {
      ...bare("load_prg", "run_prg", "run_crt", "batch_run", "cross_platform_greeting"),
      upload_run_basic: "Run BASIC V2. To PRG or disk: c64_disk build_image.",
      upload_run_asm: "Assemble (ACME, ca65, 64tass) and run.",
      bundle_run: "Save screen and memory to a folder.",
      run_and_check: "Test: find crashes, hangs, faults by line.",
      run_js: "Own test: JavaScript on the host runs the C64, reads memory, screen; times routines.",
      lint: "Check assembly: IRQ, zero page, ROM, timing faults.",
    },
    params: {
      path: "Host file on VICE, with location host, and for a source (instead of program); else on the Ultimate.",
      location: "",
      symbolsFile: "",
      verify: "Watch for output, end or error.",
      machine: MACHINE,
      program: "Source text.",
      listing: { type: "string", description: "Address, bytes, cycles of parts: label, line, line-line or $C020, with commas; true: files with PRG, labels, listing." },
      script: {
        type: "array", items: { type: "object" },
        description: '{waitFor: TEXT, after: 50, joy2, type, expect: {hp: 2}}',
      },
      pilot: {
        type: "array", items: { type: "object" },
        description: '{if: "x<9", joy2: "up"}',
      },
      cases: { type: "array", items: { type: "object" }, description: '{name, script, disk: full}' },
      ...bare("source", "bothStandards", "compare"),
      code: 'run(n,fn) peek("x") word bytes poke screen cpu frame call joy1 joy2 type at pixel row column picture shot log reset disk disassemble(a,n)',
    },
    unlisted: [
      "platforms", "messageTemplate", "cycles", "watch", "frames", "disk", "zoom", "run_and_check.symbolsFile", "run_js.symbolsFile",
      "resetDelayMs", "pollIntervalMs", "autoFix", "restoreActiveBackend", "timeoutMs", "cross_platform_greeting.outputPath", "captureScreenshot", "rules",
    ],
    help: {
      script: "A step begins at frame `at`, `after` so many frames, or when the text of waitFor is on the screen `within` frames (500, in a case 1500; with `after` it counts only from then on); else when the input before it has ended (`after: 0`: at once). "
        + 'joy1, joy2 ("fire left") are held for `hold` frames (6). `type`: "Bach{RETURN}" gives a key each time the program asks for one; `key` gives all at once, in a case as type does. {F1} or {$1D} is one key. '
        + "`disk`: remove, insert, protect, unprotect, off (the drive), on, or another disk. `shot`: title of a picture. "
        + 'expect: {text: "SAVED", noText: ["ERROR"], label, word(label) or $address: 5, "> 5" or a list of bytes}.',
      cycles: "Also the cycles of each block of code.",
      code: CODE_HELP,
      compare: "Path of another version of the program. The same code runs on both at once, and the answer shows where their logs differ.",
      cases: "Short runs, several at once, each in a fresh machine with its own disk. "
        + "It ends 50 frames after the last step; {after: 300} looks longer. A failure is reported with step, reason and screen. Only a call without cases checks timing, picture and sound. "
        + 'expectFiles, at the end: {NOTES: true, OLD: false, LOG: "a text in it"}. Not with script, pilot, watch or frames.',
      disk: 'A copy goes into drive 8: path of a d64, g64, d71, g71 or d81, or "write protected", "full", "directory full", "no disk", "drive off", or {files: [path or {name, type (seq; prg for LOAD), text or hex}], state: one of these words, free: blocks left}; '
        + "instead of files: image, or from (name of an earlier case). A case without a disk gets this one, else an empty one. The report names what the program changed.",
      frames: "After 5 minutes the call ends with what it has checked.",
      zoom: "[left, top, width, height]: this part of each picture, enlarged.",
      pilot: "Rules for every frame after script. For each joystick the first rule whose `if` holds decides (up, down, left, right, fire). "
        + "When its `if` becomes true, a rule types `key`, takes a picture (`shot`: its title), writes memory (`set`: {lives: 1, score: 1000}) or ends the run (`end`). "
        + `\`if\`: ${EXPRESSION_SYNTAX}.`,
      watch: "Expressions as in pilot: value at the end and range.",
      bothStandards: "Also runs on the other video standard.",
      programs: "{path, assertions: [{type: screen_contains, pattern: text} | {type: memory_equals, address, expected: hex} | {type: sid_silent} (c64u, vice)]} each.",
    },
    rare: [["batch_run"], ["bundle_run"], ["cross_platform_greeting"]],
  },
  c64_memory: {
    description: "Memory, text screen, waiting.",
    searchHint: "read write peek poke RAM memory address, hex dump, disassemble, search bytes, copy fill compare, read text on the screen, wait for text, list BASIC, find lives variable, zero page",
    ops: {
      read: "Up to 4096 bytes.",
      find_variable: "Where a program keeps a value.",
      ...bare("wait_until", "write", "read_screen", "wait_for_text", "list_basic", "disassemble", "fill_memory", "search_memory", "compare_memory", "copy_memory", "save_memory"),
    },
    params: {
      address: ADDRESS,
      bank: "VICE: ram (below ROM and I/O) or io.",
      bytes: "Hex: A9 00 8D.",
      pattern: "Text; to search or fill: hex.",
      condition: {
        type: "object",
        description: "{type: equals, address, bytes} | {type: changed, address, length} | {type: screen_text, text}; more: c64://help/c64_memory#wait_until",
      },
      test: "start, then per round: equal, changed, higher, lower or the value.",
      ...bare("length", "timeoutMs", "format"),
    },
    unlisted: [
      "expected", "mask", "verify", "isRegex", "maxResults", "maxDiffs", "caseInsensitive", "instructionCount", "includeIo", "disassemble.bank",
      "abortOnMismatch", "intervalMs", "pollIntervalMs", "maxIterations", "find_variable.startAddress", "find_variable.endAddress",
    ],
    help: {
      includeIo: "Ultimate: for $D000-$DFFF; reading I/O can clear CIA interrupts. No effect on VICE.",
      condition: "{type: equals|not_equals, address, bytes} | {type: masked, address, mask, value: $80 or 128} | {type: changed, address, length} | {type: screen_text, text} | {type: screen_changed} | {type: checkpoint, kind: exec|load|store} "
        + "| {type: range, address, min, max, width} | {type: threshold, address, comparison: gt|gte|lt|lte, value, width: 1|2|4}.",
    },
    rare: [["fill_memory"], ["search_memory"], ["copy_memory"], ["compare_memory"], ["save_memory"]],
  },
  c64_system: {
    description: "Power, reset, Ultimate menu, background tasks.",
    searchHint: "reset reboot restart, pause resume, power off, Ultimate menu, background task",
    ops: {
      ...bare("pause", "resume", "reset", "reboot", "stop_task", "stop_all_tasks", "delete_task", "list_tasks", "performance_report", "task_result", "power_cycle", "menu", "read_menu_screen"),
      poweroff: "VICE: quit. c64bridge cannot switch an Ultimate on again.",
      start_task: "In the background, once or at an interval.",
    },
    params: {
      operation: "read, write, read_screen, menu_button, or a tool.op such as c64_memory.wait_for_text.",
      arguments: { type: "object" },
      ...bare("name", "waitForReady", "intervalMs", "maxIterations", "waitMs"),
    },
    unlisted: ["maxEntries", "readyTimeoutMs", "scope", "includeTimeline"],
    help: { arguments: "Of the operation; read and write: address, length, bytes.", maxIterations: "Default: until stopped." },
  },
  c64_select_backend: {
    description: "Switch between C64U/U64, U2 cartridge and VICE.",
    searchHint: "switch emulator VICE to real hardware device C64 Ultimate U64 cartridge",
    ops: bare("select"),
    params: bare("backend"),
  },
  c64_graphics: {
    description: "Draws by name, or svg: sprites, tiles, fonts, PETSCII, animations. Convert pictures. Screenshots",
    searchHint: "take screenshot, capture video frame png gif, draw sprite, charset character set font, tilemap, bitmap picture, petscii art, convert image",
    ops: {
      record: "GIF",
      capture_frame: "format \"png\", outputPath",
      render_petscii_art: "chars or svg",
      render_bitmap: "svg, imagePath to screen, .prg, FLI.",
      convert_sprites: "auto mode",
      convert_font: 'Charset: style, glyphs as pixels "A:\\n.1"; tiles, map as convert_sprites',
      import: "SpritePad, CharPad, Tiled",
      capture_sequence: "To PNGs.",
      analyze_motion: "Flicker",
      ...bare("render_petscii_text", "render_sprite", "get_display_state", "convert_led", "compare_frames"),
    },
    params: {
      ...bare("count"),
      draw: "Finished: egg, angry bear, brick wall, key #7",
      svg: "<svg> 24x21, fill #0-#f, <animate>",
      anim: "go: walk @8fps; left: go flip",
      ...bare("inputPath", "name", "outputDir"),
    },
    unlisted: [
      "encoding", "contactSheet", "area", "detail", "fps", "overwrite", "includePixels", "borderColor", "backgroundColor", "gif", "sprites", "scroll", "region",
      "interface", "mode",
      "format", "mirror", "preview", "editor", "overlay", "sharedColors", "cellWidth", "cellHeight", "fit", "convert_sprites.background", "convert_sprites.frames", "convert_sprites.count", "convert_sprites.pixels", "convert_tiles.pixels", "render_bitmap.pixels", "movement", "inputPaths",
    ],
    start: {
      ops: ["convert_sprites", "convert_tiles"],
      text: 'The server has finished pictures; name them instead of drawing: {op:"convert_sprites", outputDir:"art", name:"foes", draw:"snail, angry dragon, bat", anim:"bat: flap @12fps"}, {op:"convert_tiles", outputDir:"art", name:"land", draw:"grass, animated water, brick wall"}. Only what `missing` in the answer names needs svg or pixels.',
    },
    help: {
      cellWidth: "Pixels of one picture in the sheet, up to 192; default: the size of the drawing, or 24.",
      cellHeight: "Up to 210; default 21.",
      sharedColors: "Sprites: colours of $D025 and $D026; characters: of $D022 and $D023. Default: the pair that changes the fewest pixels.",
      overlay: "A hires outline sprite in the darkest colour over a multicolor fill sprite, for each sprite.",
      editor: "Also write a file for this editor: spd, spm for sprites, ctm for tiles.",
      colorMode: "Ink colour per character or per tile.",
      background: "Paper colour 0-15; for a font also transparent.",
      tileHeight: "Multiple of 8.",
      maskPath: "Image whose white pixels are ignored.",
      contactSheet: "Also one picture with all frames.",
      gif: "Also an animated GIF.",
      region: "[x, y, width, height]",
      sprites: "[x, y, width, height, color] each.",
    },
    rare: [["render_petscii_art"], ["render_sprite"], ["render_bitmap"], ["convert_font", "convert_tiles", "convert_upic"], ["convert_led"], ["import"], ["compare_frames"], ["capture_sequence"], ["analyze_motion"], ["render_petscii_text"]],
  },
  c64_rag: {
    description: "Search the C64 knowledge base.",
    searchHint: "look up documentation, search knowledge reference, how does VIC-II SID CIA KERNAL work, example code",
    ops: { ...bare("basic", "asm"), docs: "All: hardware, Ultimate, games, BASIC, assembly." },
    params: { q: "" },
    unlisted: ["k"],
    help: { k: "Results." },
  },
  c64_disk: {
    description: "Disk images; files and programs on Ultimate storage.",
    searchHint: "mount d64 disk image floppy, create blank disk, save BASIC or assembly program as PRG file or on disk, directory listing files, upload save file, USB SD storage, find software",
    ops: {
      ...bare("list_drives", "unmount", "file_info", "find_paths", "find_and_run"),
      mount: "attachmentMode readonly protects it.",
      create_image: "Blank.",
      build_image: "Host .d64, .crt or .prg from files; compiles .bas and .asm.",
      read_image: "Directory of a host image, or its file name.",
      upload: "Host file or folder to SD or USB; no disk images.",
    },
    params: {
      drive: "8, a or b.",
      image: "Host file on VICE and with location host; else on the Ultimate.",
      path: "On the Ultimate; build_image, read_image: on the host.",
      files: { type: "array", items: { type: "object" }, description: "{path, name, type prg|seq|usr}" },
      ...bare("location", "format", "diskname", "name", "outputPath", "nameContains", "root"),
    },
    unlisted: [
      "attachmentMode", "powerOnIfNeeded", "resetAfterMount", "maxRetries", "retryDelayMs", "captureCandidates", "type", "driveMode", "waitForLoad", "verify", "overwrite", "tracks", "extensions",
      "caseInsensitive", "sort", "waitMs", "maxResults",
    ],
    help: {
      attachmentMode: "unlinked: writes are lost; not on VICE. readonly on VICE protects drive 8, later mounts too, until readwrite.",
      location: "host: upload a host file; not with verify.",
      verify: "Power on, reset and check the mount.",
      waitMs: "After the start.",
      name: "C64 file name to read.",
      outputPath: "Host file for its bytes.",
    },
    rare: [["upload"], ["find_and_run"]],
  },
  c64_drive: {
    description: "Drive power, reset, type and ROM.",
    searchHint: "turn disk drive on off, drive 8 9, 1541 1571 1581 type, drive ROM, reset drive",
    ops: { ...bare("reset", "power_on", "power_off", "set_mode", "load_rom") },
    params: { drive: "a, b, softiec or 8.", mode: "" },
    help: { path: "ROM file on the Ultimate." },
    rare: [["load_rom"]],
  },
  c64_printer: {
    description: "Commodore and Epson printers. A memory or screen read while a job prints can hang it.",
    searchHint: "print page text bitmap on printer, MPS 803, Epson",
    ops: bare("print_text", "print_bitmap", "define_chars"),
    params: {
      ...bare("text", "printer", "formFeed"),
      columns: { type: "array", items: { type: "integer" } },
    },
    unlisted: ["target", "ensureMsb", "secondaryAddress", "repeats", "useSubRepeat", "mode", "density", "timesPerLine"],
    help: {
      secondaryAddress: "0: upper case/graphics, 7: lower case.",
      columns: "One byte per column.",
      firstChar: "PETSCII 33-126.",
      chars: "{columns: 11 bytes, a: 0 normal | 1 graphics} each.",
      mode: "Epson K, L, Y, Z or *.",
      density: "With mode *.",
    },
    rare: [["define_chars"]],
  },
  c64_config: {
    description: "Device configuration, machine profiles, firmware.",
    searchHint: "change setting configuration, turbo speed MHz, REU, video standard PAL NTSC, firmware version, save restore settings, machine profile, LED",
    ops: {
      ...bare("list", "get", "set", "batch_update", "restore", "info", "version", "diff", "reset_defaults", "read_debugreg", "write_debugreg", "shuffle", "load_flash", "save_flash", "write_cfg"),
      snapshot: "To a host file.",
      apply_profile: "Returns the snapshot to restore.",
    },
    params: {
      ...bare("category", "item", "value", "path"),
      updates: { type: "object", description: "{category: {item: value}}" },
      machine: MACHINE,
    },
    unlisted: ["resetDelayMs", "includeSecretValues", "overwrite", "applyToFlash"],
    help: {
      includeSecretValues: "Show passwords and keys instead of ***.",
      root: "Folder, not recursive.",
    },
    rare: [["load_flash"], ["save_flash"], ["reset_defaults"], ["read_debugreg"], ["write_debugreg"], ["write_cfg"], ["shuffle"]],
  },
  c64_extract: {
    description: "Find sprites and character sets in memory; dump memory.",
    searchHint: "rip extract sprites charset from memory, dump memory to file",
    ops: {
      ...bare("sprites", "charset", "memory_dump", "fs_stats", "firmware_health"),
    },
    params: {
      address: { type: "string" },
      ...bare("length", "outputPath", "outputDir"),
    },
    unlisted: [
      "minSetBits", "minEntropy", "chunkSize", "retries", "maxSamplesPerExtension", "stride", "maxSprites", "minNonZeroRows", "includeBase64", "includeRows", "overwrite",
      "pauseDuringRead", "scanRange", "minNonEmptyChars", "format", "bank",
    ],
    help: { outputDir: "For .spr files.", scanRange: "Without address.", bank: "VICE bank.", includeContainers: "Count disk images." },
    rare: [["fs_stats"]],
  },
  c64_sound: {
    description: "Play music and sound effects; control, record and check the SID. Scores: c64_sidsource.",
    searchHint: "play sid music tune song mod file, sound effect sfx, record audio, volume, silence, voice",
    ops: {
      play: "Host file: SIDSource, SID, MIDI, MOD, tracker, notation, PRG.",
      ...bare("note_off", "silence_all", "reset", "capture_samples", "pipeline", "set_volume", "record_analyze"),
      note_on: "note such as C#5; waveform pulse, saw, tri or noise.",
      play_sid_file: "On the Ultimate.",
      generate: "Compose and play; style chiptune, ambient or funk.",
      compile_play: "Play a score.",
      play_preset: "Built-in tune.",
      analyze: "Check the sound of the SID or a host WAV.",
      audition_sfx: "Play a game sound effect.",
      convert_sample: "WAV to sampler PCM.",
    },
    params: {
      inputPath: "Host file.",
      preset: { type: "string", description: "Such as funk_bass, title_fanfare, fuer_elise." },
      sfxPreset: "shot, explosion, pickup, jump, hit, power_up, menu_blip, game_over",
      ...bare("sidsource", "includeScore"),
    },
    help: {
      volume: "Writes all of $D418: filter mode is cleared without filterMode.",
      expectedSidSource: "Reference score, as text or object.",
      includeScore: "Also return the score.",
    },
    rare: [
      ["capture_samples"], ["play_sid_file", "play_mod_file"], ["convert_sample"], ["record_analyze"], ["pipeline"], ["set_volume"], ["note_on"], ["note_off"], ["generate"], ["reset"],
    ],
    unlisted: [
      "restoreActiveBackend", "from", "song", "voices", "sids", "system", "root", "style", "hard", "format", "dryRun", "outputPath", "overwrite", "cpg", "verifySilenceBefore", "verifySilenceAfter", "silenceDurationSeconds", "silenceRmsThreshold", "postSilenceWaitMs", "silenceWaitMs",
      "analysisDurationSeconds", "waitBeforeCaptureMs", "grid", "configure", "outputDir", "verify", "seed", "output", "platforms", "expectedSidSource", "request", "effect", "voice", "durationSeconds",
      "play_preset.includeScore", "interface", "channelMode", "sampleRate", "exact",
    ],
  },
  c64_sidsource: {
    description: "Music: compile turns a score into a PRG. SID, MIDI, tracker. Play: c64_sound. c64://skills/sid-music. SCORE: sidsource or inputPath.",
    searchHint: "compose music score, convert midi mod tracker to sid, sidsource, compile player for a game, render wav, transpose tempo, analyse harmony, sid header song length",
    ops: {
      ...bare("formats", "inspect", "validate", "lint", "format", "reconstruct", "extract_instruments", "analyze_music", "compare", "sample_render", "retarget", "preserve", "sid_edit", "complete"),
      convert: "to such as sid, midi.",
      compile: "prg with player, beside BASIC; sid; game: origin, assembler.",
      transform: "transpose, set_tempo (bpm), restructure, quantise, substitute_instrument",
      render: "WAV; action mix, stems, solo or mute (voice).",
      sid_info: "Header, song lengths, STIL notes.",
      compose: "style chiptune, ambient or funk.",
    },
    params: {
      sidsource: "{sidsource: 1.8,tempo: 125,instruments: {a: {waveform: saw,adsr: [0,6,9,4]}},voices: [{id: 1,instrument: a,patterns: {m: {length: 0.5,groove: \"C4 ~ E4 -\"}}}],sections: {s: {bars: 2,layers: {v1: m}}},timeline: [s]}",
      ...bare("inputPath"),
      origin: "Game: $1000",
      ...bare("outputPath", "action", "output", "outputDir", "to"),
    },
    help: {
      system: "Default: as the machine.",
      scope: "{voices: [], sections: []}",
    },
    unlisted: [
      "hvscPath", "sidIdPath", "driverPath", "grid", "strict", "song", "stilPath", "songlengthsPath", "level", "ladder", "relocation", "dataOrigin", "symbols",
      "voices", "sids", "model", "system", "cycleBudget", "profile", "root", "from", "maxCycles", "overwrite", "loop", "durationSeconds", "verify", "zeroPage", "forDevice", "order", "seed", "maxShift", "scope",
      "hvscDir", "includeScore", "assembler", "style", "transform.to",
    ],
    rare: [["extract_instruments"], ["sid_edit"], ["preserve"], ["reconstruct"], ["complete"], ["sample_render"], ["retarget"], ["compare"]],
    words: { SCORE: ["sidsource", "inputPath"] },
  },
  c64_stream: {
    description: "Video, audio, debug streams of the Ultimate, by Ethernet or Wi-Fi.",
    searchHint: "stream video audio debug over UDP network, wifi wireless ethernet",
    ops: { status: "", start: "Unencrypted UDP.", stop: "" },
    params: bare("stream", "target"),
    unlisted: ["listenMs", "interface", "stop.target", "channelMode", "sampleRate", "frameInterval", "palette"],
    rare: [["status", "stop"]],
  },
  c64_debug: {
    description: "Find why a program crashes, hangs or behaves wrongly; breakpoints; raster time.",
    searchHint: "debugger, why did program crash hang freeze black screen, breakpoint, watchpoint, single step, registers program counter, trace who writes, raster time cycles profile",
    ops: {
      ...bare(
        "list_checkpoints", "get_checkpoint", "toggle_checkpoint", "set_condition", "list_registers", "get_registers", "set_registers", "step", "step_return", "get_monitor_state",
        "nuclear_reset", "continue_execution", "delete_checkpoint", "wait_for_state", "profile_border",
      ),
      create_checkpoint: "Breakpoint, or watchpoint with operations; waitMs: run on to the hit.",
      profile_frame: "Raster timeline; with frameClock cycles of routines and mainLoop.",
      diagnose: "Name a program's fault; on hardware from crashRecord.",
      trace: "Who writes, reads or runs an address (or several: \"irq1,irq2\"), with raster line and cycle.",
      try_run: "Call the routine at address, or run the program on; report result, changed memory, faults; restore.",
    },
    params: {
      address: { type: "string", description: "$C000 or a label; label+2." },
      codeRange: { type: "object", description: "{start, end}" },
      frameClock: { type: "object", description: "{label} or {rasterLine}" },
      condition: "A == 0 && @lives > 3; @ reads a byte.",
      operations: { type: "object", description: "{execute, load, store}" },
      routines: { type: "array", items: { type: "object" }, description: "{entry, exit}" },
      set: { type: "object", description: "{lives: \"03\", \"loop+2\": \"LDX #8\"}" },
      ...bare("count", "frames", "waitMs"),
    },
    help: {
      markers: "{name, color: 0-15} each: the colours that the routines write to $D020.",
      idleColor: "Colour of $D020 between the routines, 0-15.",
      codeRange: "{start, end}: addresses of the program; a PC outside is a fault.",
      expression: "Such as A == 0 && @lives > 3; @ reads a byte.",
      writes: "[{name, value}]",
      operations: "{execute, load, store}; default execute.",
      frameClock: "{label} or {rasterLine}",
    },
    unlisted: [
      "mode", "pollMs", "expectedPC", "memspace", "registers", "stopOnHit", "label", "create_checkpoint.enabled", "samples", "sampleIntervalMs", "stackDepth",
      "frameCounter", "history", "maxHits", "timeoutMs", "endAddress", "temporary", "length", "entry", "keep", "trace.frames",
      "interface",
    ],
    rare: [
      ["delete_checkpoint"], ["get_checkpoint"], ["toggle_checkpoint"], ["set_condition"], ["list_registers"], ["set_registers"], ["get_monitor_state"], ["nuclear_reset"], ["profile_border"],
    ],
  },
  c64_vice: {
    description: "VICE resources and machine snapshots.",
    searchHint: "emulator snapshot save load machine state, VICE resource setting",
    ops: bare("resource_get", "resource_set", "snapshot_save", "snapshot_restore", "version"),
    params: bare("name", "value", "path"),
  },
  c64_input: {
    description: "Type text, press keys, move the joystick.",
    searchHint: "type on the keyboard, press key, joystick fire button, control the game",
    ops: {
      ...bare("write_text", "key", "release_all", "state"),
      joystick: "On VICE port 1 also types keys.",
      keyboard: "Matrix keys: [run_stop] with tap breaks a program.",
    },
    params: {
      text: "ASCII, {RETURN}, {CLR}, {F1}, {UP}, {RED}, {$1D}; SHIFT letters {$C1}-{$DA}.",
      key: "A, RETURN, F1, UP",
      controls: { type: "array", items: { type: "string" }, description: "up, down, left, right, fire, fire2, fire3" },
      action: "press holds until release.",
      port: "",
    },
    unlisted: ["delayMs", "durationMs", "count"],
    help: { inputs: "Such as [left_shift, a]." },
    rare: [["keyboard"]],
  },
  c64_batch: {
    description: "Run several tool calls in one request.",
    searchHint: "several calls at once, sequence",
    params: {
      commands: { type: "array", items: { type: "object" }, description: "{tool, args} each." },
      stopOnError: "",
    },
  },
  c64_test: {
    description: "Tests by frame number, unit tests of a routine, automated play.",
    searchHint: "automated game test, scenario assertions, replay record input, regression, unit test, fuzz random play",
    ops: {
      run_scenario: "Inputs and checks per frame. Steps: c64://gamedev/workflow#2.",
      unit: "One routine, no ROM or I/O. Cases: c64://gamedev/workflow#3",
      fuzz: "Random play finds hangs; stateHash [{at, length}].",
      ...bare("replay", "record", "matrix"),
    },
    params: {
      program: { type: "object", description: "{prgPath, symbolsFile} or {project}" },
      frameClock: { type: "object", description: "{label, counter} or {rasterLine}" },
      timeline: {
        type: "array",
        items: { type: "object" },
        description: "{frame, input: {joy2: [fire], key: text}, assert: [{memory: {at, equals}}, {screenText: {text}}]}",
      },
      cases: { type: "array", items: { type: "object" }, description: "{in: {a}, expect: {a, flags: {c: true}, memory: [{at, bytes: [1]}]}}" },
      entry: { type: "string" },
    },
    unlisted: ["verbose", "hardReset", "server", "diffEvery", "policy", "frameTimeoutMs", "maxFailures", "defaultMaxCycles", "snapshot", "mode", "machine", "overwrite", "record.timeline", "prgPath", "symbolsFile"],
    help: {
      timeline: "{frame, input: {joy2: [fire], key: text}, assert: [{memory: {at, equals}}, {screenText: {text}}, {sprite: {index, x, y}}], capture: {name}} each; all forms: c64://gamedev/workflow#2.",
      stateHash: "{at, length} each.", axes: "{videoStandard, sidModel, backend}: lists",
    },
    rare: [["replay"], ["record"], ["matrix"], ["fuzz"]],
  },
  c64_project: {
    description: "Create and build a game project.",
    searchHint: "build compile C source assembly project, oscar64 64tass ca65 makefile, new game project, d64 crt package",
    ops: bare("init", "build", "status"),
    params: {},
    unlisted: ["listing"],
  },
};
