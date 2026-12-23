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
  /** Texts of c64://help for parameters whose registry description is missing or too short. */
  readonly help?: Readonly<Record<string, string>>;
  /** A word for parameters that many operations take together; the description says what it stands for. */
  readonly words?: Readonly<Record<string, readonly string[]>>;
}

/** Every address parameter also takes a number, but the text form is enough for a client. */
const ADDRESS: JsonSchema = { type: "string", description: "$C000, 49152, a loaded label or a system name (screen, CHROUT); label+2, label-1." };
const MACHINE = "{turbo MHz, reu {sizeMb}, commandInterface, sids [{address}], videoStandard PAL|NTSC}";
const STRINGS: JsonSchema = { type: "array", items: { type: "string" } };
const TEXT: JsonSchema = { type: "string" };
const OBJECTS: JsonSchema = { type: "array", items: { type: "object" } };
const bare = (...names: readonly string[]): Record<string, string> => Object.fromEntries(names.map((name) => [name, ""]));

/** The functions of the code in run_js; src/testing/code/sandbox.ts has them. */
const CODE_HELP = `The code runs from top to bottom and starts at the program's first instruction. It is synchronous (no await); the machine stands still except in run, type and reset. It may be the path of a .js file.
  - run(n): n frames pass. run(n, fn): fn(frame) is called after each. A true from fn, or from a function of at, ends it early and is the result.
  - peek(a), word(a): a byte, a word. bytes(a, n): an array. poke(a, byte or [bytes]). a: "label", "label+2", "$D020" or a number. $D000-$DFFF are the chips (a SID register gives what was last written), all else is RAM, never the ROM above it. "cpu $E000" instead reads what the CPU sees there now.
  - screen(): the text, 25 rows of 40 characters with "\\n" between them (reversed characters look like plain ones; codes: bytes(0x400, 1000)). cpu(): {pc, a, x, y, sp, flags, line, cycle}. frame: frames since the start.
  - joy1("fire left"), joy2(...): held until the next call; "" releases. type("HI{RETURN}"): gives each key when the program asks for one, while frames pass.
  - at("label", fn): fn(cpu) each time the CPU comes to this address, before the instruction; line and cycle are those of the raster beam. at("label") ends it.
  - pixel(x, y): colour 0-15. row(y), column(x): runs [[start, colour], ...]. picture(): {x, y, width, height, pixels}. x as for sprites (text begins at 24), y is the raster line (text begins at 51), on PAL and NTSC; the border is part of it.
  - shot("name"): the answer shows the picture. log(...values): one line with the frame. return value: the result. A throw, a BRK or a JAM ends the run.
  - disk("remove" | "insert" | "protect" | "unprotect" | "off" | "on"); without the argument disk there is no drive 8. reset(): off and on, the program starts again; variables stay.
  Files, network and timers do not exist here. At most 5 minutes, and 10 s between two runs`;

export const LISTING_TEXT: Readonly<Record<string, ListingText>> = {
  c64_program: {
    description: "Run BASIC or assembly source, PRG and CRT files; check source.",
    searchHint: "run start launch load BASIC program listing, test and check a game, demo or tool after a change, typed input, save and load, disk errors, NTSC, assemble 6502 assembly machine code, prg file, crt cartridge, greeting hello world, lint",
    ops: {
      load_prg: "Load a PRG without running it.",
      run_prg: "Run a PRG.",
      run_crt: "Run a cartridge image.",
      upload_run_basic: "Run BASIC V2 source. As PRG or on a disk: c64_disk build_image.",
      upload_run_asm: "Assemble (ACME, ca65 or 64tass syntax) and run; lists every error.",
      batch_run: "Run PRG and CRT files in turn, with checks.",
      bundle_run: "Save screen and memory to a folder.",
      cross_platform_greeting: "Show a greeting on each backend.",
      run_and_check: "Build, play, type: faults by line, image. Disk faults, many cases, PAL+NTSC.",
      run_js: "Run on VICE, driven by your JavaScript in every frame; compare versions.",
      lint: "Check assembly for IRQ, zero page, ROM and timing faults.",
    },
    params: {
      path: "Host file on VICE, with location host, and for a source (instead of program); else on the Ultimate.",
      location: "host: upload a host file to the Ultimate.",
      symbolsFile: "Label file; its labels then work as addresses.",
      verify: "Watch the screen for output, end or error; else nothing is observed.",
      machine: "{turbo: 48, reu: {sizeMb: 16}, videoStandard: NTSC}",
      program: "Source text.",
      listing: { type: "string", description: "Address, bytes, cycles of parts: label, line, line-line or $C020, with commas; true: files with PRG, labels, listing." },
      script: {
        type: "array", items: { type: "object" },
        description: '{waitFor,joy2,type,expect:{hp: 2}}',
      },
      pilot: {
        type: "array", items: { type: "object" },
        description: '{if: "x<9", joy2: "up"}',
      },
      ...bare("source", "cycles", "cases", "compare"),
      code: 'run(60); joy2("fire"); run(9, () => log(peek("x"))). Or a .js file.',
    },
    unlisted: [
      "platforms", "messageTemplate", "watch", "bothStandards", "frames", "disk", "zoom", "run_and_check.symbolsFile", "run_js.symbolsFile",
      "resetDelayMs", "pollIntervalMs", "autoFix", "restoreActiveBackend", "timeoutMs", "cross_platform_greeting.outputPath", "captureScreenshot", "rules",
    ],
    help: {
      script: "A step begins at frame `at`, `after` so many frames, or when the text of waitFor is on the screen `within` frames (500, in a case 1500; with `after` it counts only from then on); else when the input before it has ended (`after: 0`: at once). "
        + 'joy1, joy2 ("fire left") are held for `hold` frames (6). `type`: "Bach{RETURN}" gives a key each time the program asks for one; `key` gives all at once, in a case as type does. {F1} or {$1D} is one key. '
        + "`disk`: remove, insert, protect, unprotect, off (the drive), on, or another disk. `shot`: title of a picture. "
        + 'expect: {text: "SAVED", noText: ["ERROR"], label, word(label) or $address: 5, "> 5" or a list of bytes}.',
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
      programs: "{path, assertions: [{type: screen_contains, pattern: text} | {type: memory_equals, address, expected: hex} | {type: sid_silent} (c64u)]} each.",
    },
    rare: [["batch_run"], ["bundle_run"], ["cross_platform_greeting"]],
  },
  c64_memory: {
    description: "Read, write, search and disassemble memory; read the text screen; wait for a text or state.",
    searchHint: "read write peek poke RAM memory address, hex dump, disassemble, search bytes, copy fill compare, read text on the screen, wait for text, list BASIC, find lives variable, zero page",
    ops: {
      read: "Up to 4096 bytes.",
      write: "Write hex bytes.",
      read_screen: "The 40x25 text screen.",
      wait_for_text: "",
      wait_until: "Wait for a condition on memory, screen or a VICE checkpoint. A timeout is no error: met false.",
      list_basic: "The BASIC program in memory.",
      disassemble: "6510 code with loaded labels.",
      fill_memory: "Repeat a byte pattern.",
      search_memory: "Find a byte pattern.",
      compare_memory: "Differences of two regions.",
      save_memory: "To a host PRG.",
      find_variable: "Find where a value is kept: start, change it, narrow down round by round.",
      copy_memory: "",
    },
    params: {
      address: ADDRESS,
      format: "dump: with PETSCII.",
      bank: "VICE: ram (below ROM and I/O), io; default: as the CPU sees it.",
      bytes: "Hex: A9 00 8D.",
      verify: "Read back and compare.",
            pattern: "Text or regex (^ $ per row); fill and search: hex.",
      condition: {
        type: "object",
        description: "{type: equals|not_equals, address, bytes} | {type: masked, address, mask, value: $80 or 128} | {type: changed, address, length} | {type: screen_text, text} | {type: screen_changed} | {type: checkpoint}; also range, threshold with comparison: c64://help/c64_memory#wait_until",
      },
      includeIo: "Ultimate: for $D000-$DFFF; reading I/O can clear interrupts.",
      endAddress: { type: "string", description: "Inclusive." },
      startAddress: TEXT,
      test: "start; then per round equal, changed, higher, lower (against the last round) or the value (3, $03).",
      ...bare("length", "isRegex", "timeoutMs"),
    },
    unlisted: [
      "expected", "mask", "maxResults", "maxDiffs", "caseInsensitive", "instructionCount", "search_memory.includeIo", "search_memory.bank",
      "abortOnMismatch", "intervalMs", "pollIntervalMs", "maxIterations",
    ],
    rare: [["copy_memory"], ["compare_memory"], ["save_memory"]],
  },
  c64_system: {
    description: "Pause, reset, reboot, power off; Ultimate menu; background tasks.",
    searchHint: "reset reboot restart, pause resume, power off, Ultimate menu, background task",
    ops: {
      ...bare("pause", "resume", "stop_task", "stop_all_tasks", "list_tasks"),
      reset: "Soft reset.",
      reboot: "Reboot the firmware.",
      poweroff: "VICE: quit. Restart only by power button or outlet; outlet power starts it only if \"Power On After Power Loss\" is On (U64-II builds; default Off).",
      power_cycle: "Fresh start through the menu; not on Elite MK1. U2: reboot.",
      menu: "Press the Ultimate menu button.",
      read_menu_screen: "Characters and colours of the open menu (firmware 3.15+).",
      start_task: "Run an operation in the background, once or at an interval.",
      delete_task: "Also its files; stop it first.",
      task_result: "Status and result.",
      performance_report: "Tool latencies.",
    },
    params: {
      waitForReady: "Wait for READY.; a timeout gives ready=false, not an error.",
      operation: "read, write (arguments: address, bytes), read_screen, menu_button, or a tool.op such as c64_memory.wait_for_text.",
      arguments: { type: "object" },
      maxIterations: "Default: until stopped.",
      waitMs: "Up to 60000.",
      ...bare("readyTimeoutMs", "name", "intervalMs", "scope", "includeTimeline"),
    },
    unlisted: ["maxEntries"],
  },
  c64_select_backend: {
    description: "Switch between C64U/U64, U2 cartridge and VICE.",
    searchHint: "switch emulator VICE to real hardware device C64 Ultimate U64 cartridge",
    ops: bare("select"),
    params: bare("backend"),
  },
  c64_graphics: {
    description: "Screenshots and recordings; draw PETSCII, sprites and bitmaps; convert images and editor files to C64 data on the host; compare frames.",
    searchHint: "take screenshot, capture video frame png gif, draw sprite, charset character set font, tilemap, bitmap picture, petscii art, convert image",
    ops: {
      record: "Record a GIF (max 30 s).",
      capture_frame: "Screenshot: format png returns up to 4 images, else only frame data.",
      render_petscii_art: "Draw PETSCII art from a prompt, text or bitmap.",
      render_petscii_text: "Show text.",
      render_sprite: "Show a sprite of 63 bytes.",
      render_bitmap: "Show an image as bitmap, format hires or multicolor, or write Koala or Art Studio.",
      get_display_state: "Graphics mode and memory layout.",
      convert_sprites: "Image to data files for a program: sprites; charset in screen-code order; charset, tiles and map; Upic picture.",
      convert_led: "C64U LED table (unverified).",
      import: "SpritePad, Spritemate, CharPad, Tiled, Petmate, Koala or Art Studio file to data files.",
      capture_sequence: "Save frames as numbered PNGs.",
      compare_frames: "Compare a frame with a golden image.",
      analyze_motion: "Rows that change, flicker or scroll, judder, stalls, tearing, sprite visibility.",
    },
    params: {
      includePixels: "Raw pixels.",
      format: "capture_frame: png.",
      region: { type: "array", description: "[x, y, width, height]" },
      sprites: { type: "array", items: { type: "array" }, description: "[x, y, width, height, color] each." },
      ...bare(
        "count", "text", "borderColor", "backgroundColor", "outputDir", "frames",
      ),
    },
    unlisted: [
      "encoding", "contactSheet", "area", "detail", "fps", "record.overwrite",
    ],
    help: {
      cellWidth: "Pixels of one sprite in the sheet; default 24.",
      cellHeight: "Default 21.",
      sharedColors: "Sprites: colours of $D025 and $D026; characters: of $D022 and $D023. Default: the pair that changes the fewest pixels.",
      overlay: "Multicolor sprites: a hires outline sprite and a fill sprite for each cell.",
      editor: "Also write a file for this editor: spd, spm for sprites, ctm for tiles.",
      colorMode: "Ink colour per character or per tile.",
      background: "Paper colour 0-15; for a font also transparent.",
      tileHeight: "Multiple of 8.",
      maskPath: "Image whose white pixels are ignored.",
      contactSheet: "Also one picture with all frames.",
      gif: "Also an animated GIF.",
    },
    rare: [["render_petscii_art"], ["render_sprite"], ["render_bitmap"], ["convert_sprites", "convert_font", "convert_tiles", "convert_upic"], ["convert_led"], ["import"], ["compare_frames"]],
  },
  c64_rag: {
    description: "Search the C64 knowledge base.",
    searchHint: "look up documentation, search knowledge reference, how does VIC-II SID CIA KERNAL work, example code",
    ops: { basic: "BASIC V2.", asm: "6502/6510 assembly.", docs: "All: hardware, Ultimate, game development, specifications." },
    params: { q: "", k: "Results, 1-12." },
  },
  c64_disk: {
    description: "Mount, create and upload disk images; find and run programs on Ultimate storage.",
    searchHint: "mount d64 disk image floppy, create blank disk, save BASIC or assembly program as PRG file or on disk, directory listing files, upload save file, USB SD storage, find software",
    ops: {
      ...bare("list_drives", "unmount", "file_info"),
      mount: "VICE: readonly protects drive 8, later mounts too, until readwrite.",
      create_image: "New blank image; fails if the file exists.",
      upload: "Host file or folder to SD or USB by FTP. Refuses /Flash, /Temp, disk images, empty files, and existing names without overwrite. A failed transfer can leave a truncated file.",
      find_and_run: "Run the first PRG or CRT whose name matches.",
      find_paths: "List files whose name matches.",
    },
    params: {
      drive: "8, drive8, a or b.",
      image: "Ultimate path; host path on VICE and with location host.",
      attachmentMode: "unlinked: writes are lost; not on VICE.",
      location: "host: upload a host file; not with verify.",
      driveMode: "Set the drive type first.",
      verify: "Power on, reset and check the mount.",
      path: "On the Ultimate; build_image, read_image: on the host.",
      diskname: "Up to 16 characters.",
      tracks: "d64: 35-41; required for dnp.",
      inputPath: "Host file or folder.",
      extensions: STRINGS,
      waitMs: "After the start.",
      ...bare("type", "format", "overwrite", "root", "nameContains", "caseInsensitive", "sort", "maxResults"),
    },
    unlisted: ["powerOnIfNeeded", "resetAfterMount", "maxRetries", "retryDelayMs", "captureCandidates"],
  },
  c64_drive: {
    description: "Drive power, reset, type and ROM.",
    searchHint: "turn disk drive on off, drive 8 9, 1541 1571 1581 type, drive ROM, reset drive",
    ops: { ...bare("reset", "power_on", "power_off", "set_mode"), load_rom: "Temporary custom ROM." },
    params: { drive: "a, b, softiec, 8 or drive8.", path: "ROM file on the Ultimate.", mode: "" },
  },
  c64_printer: {
    description: "Print text, bitmaps and custom characters (Commodore, Epson). Nothing watches a job; a memory or screen read while one prints can hang it.",
    searchHint: "print page text bitmap on printer, MPS 803, Epson",
    ops: {
      print_text: "",
      print_bitmap: "One bitmap row (Commodore BIM or Epson ESC/P).",
      define_chars: "Custom characters (Commodore DLL mode).",
    },
    params: {
      ...bare("text", "target", "printer", "repeats", "timesPerLine"),
      secondaryAddress: "0: upper case/graphics, 7: lower case.",
      formFeed: "Eject the page (PNG); default: if the Ultimate printer is on.",
      columns: { type: "array", items: { type: "integer" }, description: "One byte per column." },
      useSubRepeat: "Commodore: repeat the next byte this often.",
      mode: "Epson K, L, Y, Z or *.",
      density: "With mode *.",
      firstChar: "PETSCII 33-126.",
      chars: { type: "array", items: { type: "object" }, description: "{columns: 11 bytes, a: 0 normal | 1 graphics} each." },
    },
    unlisted: ["ensureMsb"],
  },
  c64_config: {
    description: "Device configuration, snapshots, machine profiles, firmware information.",
    searchHint: "change setting configuration, turbo speed MHz, REU, video standard PAL NTSC, firmware version, save restore settings, machine profile, LED",
    ops: {
      list: "Categories.",
      get: "A category, or an item with its choices.",
      set: "",
      batch_update: "Several settings.",
      load_flash: "Load the saved configuration.",
      save_flash: "Keep the configuration after power-off.",
      reset_defaults: "Factory defaults.",
      read_debugreg: "$D7FF.",
      write_debugreg: "Hex value to $D7FF.",
      info: "Hardware and status.",
      version: "Firmware version.",
      snapshot: "Save to a host file.",
      restore: "Write back the items that differ from a snapshot.",
      diff: "Compare with a snapshot.",
      apply_profile: "Set turbo, REU, UCI, SIDs, video; returns the snapshot to restore.",
      write_cfg: "Write the profile as .cfg next to a PRG.",
      shuffle: "Run each PRG/CRT found.",
    },
    params: {
      ...bare("category", "item", "value", "overwrite", "prgPath", "durationMs", "captureScreen", "maxPrograms", "outputPath"),
      includeSecretValues: "Show passwords and keys instead of ***.",
      updates: { type: "object", description: "{category: {item: value}}" },
      path: "Snapshot file.",
      applyToFlash: "Also save to flash.",
      machine: MACHINE,
      root: "Folder, not recursive.",
      extensions: STRINGS,
    },
    unlisted: ["resetDelayMs"],
  },
  c64_extract: {
    description: "Find sprites and character sets in memory, dump memory, file statistics, firmware check.",
    searchHint: "rip extract sprites charset from memory, dump memory to file",
    ops: {
      sprites: "Find sprites in RAM.",
      charset: "Find 2 KB character sets in RAM.",
      memory_dump: "Memory to a file with a manifest.",
      fs_stats: "Sizes per extension in one folder; at most one file per extension.",
      firmware_health: "Readiness checks.",
    },
    params: {
      ...bare("address", "length", "stride", "maxSprites", "minNonZeroRows", "includeBase64", "includeRows", "outputPath", "overwrite", "format", "root", "minNonEmptyChars"),
      outputDir: "For .spr files.",
      pauseDuringRead: "",
      scanRange: "Without address.",
      bank: "VICE bank.",
      extensions: STRINGS,
      includeContainers: "Count disk images.",
    },
    unlisted: ["minSetBits", "minEntropy", "chunkSize", "retries", "maxSamplesPerExtension"],
  },
  c64_sound: {
    description: "Play music files, SID and sound effects; control the SID; record and check the sound. Scores: c64_sidwave.",
    searchHint: "play sid music tune song mod file, sound effect sfx, record audio, volume, silence, voice",
    ops: {
      play: "Play SIDWave, SID, MIDI, MOD, tracker, notation, PRG.",
      capture_samples: "Stereo PCM of the Ultimate.",
      ...bare("note_off", "silence_all"),
      set_volume: "0-15; clears the filter mode.",
      note_on: "note such as C#5, waveform pulse, saw, tri or noise.",
      reset: "Reset the SID registers.",
      play_sid_file: "A file on the Ultimate.",
      generate: "Compose and play a tune; replaces the program in memory.",
      compile_play: "Compile a score and play it.",
      play_preset: "Play a built-in tune.",
      pipeline: "Compile, play and check a score.",
      analyze: "Check SID audio or a host WAV.",
      record_analyze: "Record and check; the Ultimate stream, or the host microphone on other backends.",
      audition_sfx: "Play one game sound effect; reports its cycles; includeScore: also its score.",
      convert_sample: "Host WAV to sampler PCM.",
    },
    params: {
      sidwave: "Score as text or object; or inputPath.",
      inputPath: "Host file.",
      system: "Default: as the machine.",
      durationSeconds: "Up to 30 for a capture.",
      configure: "Set up the SID configuration.",
      verify: "silence_all: check that it is quiet.",
      output: "sid plays only on c64u and u2.",
      expectedSidwave: "Reference score.",
      request: "\"Does it sound right\" adds a verdict.",
      sfxPreset: "shot, explosion, pickup, jump, hit, power_up, menu_blip, game_over",
      platforms: { type: "array", items: { type: "string", enum: ["vice", "c64u", "u2"] } },
      ...bare("voice", "seed", "effect", "includeScore", "grid"),
    },
    help: {
      volume: "Writes all of $D418: filter mode is cleared without filterMode.",
    },
    rare: [["capture_samples"], ["play_sid_file", "play_mod_file"], ["convert_sample"], ["record_analyze"], ["pipeline"], ["set_volume"], ["note_on"], ["note_off"]],
    unlisted: [
      "restoreActiveBackend", "from", "song", "voices", "sids", "play.system", "root", "style", "hard", "format", "dryRun", "compile_play.outputPath", "compile_play.overwrite", "cpg", "verifySilenceBefore", "verifySilenceAfter", "silenceDurationSeconds", "silenceRmsThreshold", "postSilenceWaitMs", "silenceWaitMs",
      "analysisDurationSeconds", "waitBeforeCaptureMs",
    ],
  },
  c64_sidwave: {
    description: "Write, check, convert, compile, render and analyse SIDWave scores and other music files on the host. Playback: c64_sound. SCORE: sidwave or inputPath. OUT: outputPath, overwrite, includeScore, all optional.",
    searchHint: "compose music score, convert midi mod tracker to sid, sidwave, compile player for a game, render wav, transpose tempo, analyse harmony, sid header song length",
    ops: {
      formats: "Conversion formats.",
      inspect: "Detect and describe a music file.",
      convert: "Convert music formats.",
      validate: "Check a score.",
      lint: "Musical and hardware problems of a score.",
      format: "Canonical form of a score.",
      compile: "PRG, SID or game files; assembler adds an include.",
      transform: "Edit by action: transpose (semitones), set_tempo (bpm), scale_tempo (factor), restructure (order), quantise (grid), humanise (seed, maxShift), substitute_instrument (from, to).",
      retarget: "Adapt a score to a clock, SID model, SID count or budget.",
      reconstruct: "Experimental: approximate score from a SID file or register trace.",
      render: "Score to WAV by action: mix (default), stems (not SID), solo or mute (voice).",
      extract_instruments: "Instruments of a score or SID as a library.",
      analyze_music: "Key, form and techniques of a score or SID.",
      compare: "Register differences of two scores or SIDs.",
      sid_info: "SID header, song lengths, STIL notes, player.",
      sid_edit: "Edit a copy by action: header (fields: name, author, released, clock, sidModel, startSong, ...) or songlength (durations \"3:05 0:41\").",
      preserve: "Preservation bundle by action: create (default, from a SID) or verify (inputPath: the bundle folder).",
      compose: "Compose a score with form and harmony, without playing.",
      complete: "Extend by action: continue (bars), harmonise (voice, target), accompany (bass, drums), fill-section (section).",
      sample_render: "Sample definition to WAV.",
    },
    params: {
      sidwave: "Score as text or object; or inputPath.",
      inputPath: "Host file.",
      system: "Default: as the machine.",
      origin: "Game needs it: $1000.",
      // Also accepts "$2000"; the budget of the operation has no room for both types.
      zeroPage: { type: "integer" },
      forDevice: "Use the machine's clock and SID model.",
      scope: { type: "object", description: "{voices: [], sections: []}" },
      allowChanges: "Allow lossy steps.",
      comparePath: "Second file.",
      ...bare("voice", "style", "seed", "outputPath", "overwrite", "assembler"),
    },
    unlisted: [
      "hvscPath", "sidIdPath", "driverPath", "grid", "strict", "song", "stilPath", "songlengthsPath", "level", "ladder", "relocation", "dataOrigin", "symbols",
      "convert.voices", "convert.sids", "convert.model", "convert.system", "cycleBudget", "profile", "root", "render.from", "maxCycles",
    ],
    rare: [["extract_instruments"], ["sid_edit"], ["preserve"], ["reconstruct"], ["complete"], ["sample_render"]],
    words: { SCORE: ["sidwave", "inputPath"], OUT: ["outputPath", "overwrite", "includeScore"] },
  },
  c64_stream: {
    description: "Start and stop the video, audio and debug streams of the Ultimate.",
    searchHint: "stream video audio debug over UDP network",
    ops: { status: "Whether a video stream arrives now.", start: "The device sends unencrypted UDP to target.", stop: "" },
    params: { ...bare("listenMs", "stream"), target: "IPv4 address or host name, optional :port." },
  },
  c64_debug: {
    description: "Find why a program crashes, hangs or behaves wrongly, trace who changes memory, try a routine, measure raster time, breakpoints.",
    searchHint: "debugger, why did program crash hang freeze black screen, breakpoint, watchpoint, single step, registers program counter, trace who writes, raster time cycles profile",
    ops: {
      ...bare("list_checkpoints", "get_checkpoint", "toggle_checkpoint", "set_condition", "list_registers", "get_registers", "step"),
      set_registers: "writes: [{name, value}].",
      delete_checkpoint: "id 0: all.",
      create_checkpoint: "Break- or, with operations, watchpoint.",
      step_return: "Run until the routine returns.",
      get_monitor_state: "",
      wait_for_state: "Wait until the CPU stops at a checkpoint.",
      nuclear_reset: "Restart the VICE process.",
      continue_execution: "Run on after a stop.",
      profile_border: "Raster lines per $D020 colour; markers: [{name, color}].",
      profile_frame: "Raster timeline; with frameClock cycles of routines and mainLoop.",
      diagnose: "Name the fault; on hardware from crashRecord.",
      trace: "Who writes, reads or runs an address (or several: \"irq1,irq2\"), with raster line and cycle.",
      try_run: "Call the routine at address, or run the program on; report result, changed memory and faults, then restore.",
    },
    params: {
      address: { type: "string", description: "$C000 or a label; label+2." },
      endAddress: { type: "string", description: "Inclusive." },
      codeRange: { type: "object", description: "{start, end}" },
      frameClock: { type: "object", description: "{label} or {rasterLine}" },
      condition: "Hit only if true: A == 0 && @lives > 3; @ reads a byte.",
      waitMs: "Run on to the hit, up to this long.",
      operations: { type: "object", description: "{execute, load, store}; default execute." },
            routines: { ...OBJECTS, description: "{entry, exit}" },
      temporary: "One-shot.",
      ...bare("id", "count", "mode", "timeoutMs"),
    },
    help: {
      markers: "{name, color: 0-15} each: the colours that the routines write to $D020.",
      idleColor: "Colour of $D020 between the routines, 0-15.",
      codeRange: "{start, end}: addresses of the program; a PC outside is a fault.",
      expression: "Such as A == 0 && @lives > 3; @ reads a byte.",
    },
    unlisted: [
      "pollMs", "expectedPC", "memspace", "registers", "stopOnHit", "label", "create_checkpoint.enabled", "samples", "sampleIntervalMs", "stackDepth",
      "frameCounter", "history", "maxHits",
    ],
    rare: [
      ["get_checkpoint"], ["toggle_checkpoint"], ["set_condition"], ["list_registers"], ["set_registers"], ["get_monitor_state"], ["nuclear_reset"], ["profile_border"],
    ],
  },
  c64_vice: {
    description: "VICE resources and machine snapshots.",
    searchHint: "emulator snapshot save load machine state, VICE resource setting",
    ops: bare("resource_get", "resource_set", "snapshot_save", "snapshot_restore", "version"),
    params: { name: "Such as SidModel; safe prefixes only.", ...bare("value", "path") },
  },
  c64_input: {
    description: "Type text, press keys, move the joystick.",
    searchHint: "type on the keyboard, press key, joystick fire button, control the game",
    ops: {
      write_text: "Type into the keyboard buffer.",
      key: "Press a key count times.",
      joystick: "VICE: use port 2 (port 1 also types keys) and test bits 0-4.",
      keyboard: "Keys of the matrix, such as run_stop or left_shift with a (firmware 3.15+).",
      release_all: "Release all held keys and controls.",
      state: "Held keys and controls.",
    },
    params: {
      text: "ASCII, {RETURN} {CLR} {F1} {UP}, colour names, {$1D}; up to 512. Letters go without SHIFT; SHIFT letters: {$C1}-{$DA}.",
      key: "Character or RETURN, F1, UP. STOP does not break a program; use keyboard run_stop.",
      durationMs: "key: between presses; tap: hold time.",
      controls: { type: "array", items: { type: "string", enum: ["up", "down", "left", "right", "fire", "fire2", "fire3"] } },
      action: "press holds until release.",
      port: "1 or 2.",
      inputs: { type: "array", items: { type: "string" }, description: "Such as [left_shift, a]." },
      ...bare("delayMs", "count", "transition"),
    },
  },
  c64_batch: {
    description: "Run several tool calls in one request.",
    searchHint: "several calls at once, sequence",
    params: {
      commands: {
        type: "array",
        items: {
          type: "object",
          properties: { tool: { type: "string" }, args: { type: "object" }, description: { type: "string" } },
          required: ["tool", "args"],
        },
      },
      stopOnError: "",
    },
  },
  c64_test: {
    description: "Tests by frame number, unit tests of a routine, automated play.",
    searchHint: "automated game test, scenario assertions, replay record input, regression, unit test, fuzz random play",
    ops: {
      run_scenario: "Inputs and checks per frame. Steps: c64://gamedev/workflow#2.",
      unit: "One routine, no ROM or I/O. Cases: c64://gamedev/workflow#3",
      replay: "Replay a recorded timeline.",
      record: "Record input.",
      matrix: "A scenario on several machine configurations.",
      fuzz: "Random play finds hangs.",
    },
    params: {
      program: { type: "object", description: "{prgPath, symbolsFile, tapeAddress} or {project}" },
      frameClock: { type: "object", description: "{label, counter} or {rasterLine}" },
      mode: { type: "string", enum: ["auto", "exact", "tolerance"] },
      timeline: {
        type: "array",
        items: { type: "object" },
        description: "{frame, input: {joy2: [fire], key: text}, assert: [{memory: {at, equals}}, {screenText: {text}}, {sprite: {index, x, y}}], capture: {name}}",
      },
      cases: { type: "array", description: "{in: {a}, expect: {a, flags: {c: true}, memory: [{at, bytes: [1]}]}}" },
      axes: { type: "object", description: "{videoStandard, sidModel, backend}: lists" },
      stateHash: { type: "array", items: { type: "object" }, description: "{at, length}" },
      machine: { type: "object" },
      entry: TEXT,
      source: TEXT,
      path: TEXT,
      prgPath: TEXT,
      snapshot: TEXT,
      timelinePath: TEXT,
      symbolsFile: TEXT,
      outputPath: TEXT,
      outputDir: TEXT,
      overwrite: { type: "boolean" },
    },
    unlisted: ["verbose", "hardReset", "server", "diffEvery", "policy", "frameTimeoutMs", "maxFailures", "defaultMaxCycles"],
  },
  c64_project: {
    description: "Create and build a game project.",
    searchHint: "build compile C source assembly project, oscar64 64tass ca65 makefile, new game project, d64 crt package",
    ops: { init: "", build: "With memory map check.", status: "Build ledger and tools." },
    params: { listing: { type: "boolean" } },
  },
};
