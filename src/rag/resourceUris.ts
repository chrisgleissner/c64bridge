import { SIDWAVE_SCORE_RESOURCES, SIDWAVE_EXAMPLES_URI } from "sidwave/examples";

export const RESOURCE_URIS = {
  guide: {
    index: "c64://guide/index",
    bootstrap: "c64://guide/bootstrap",
    fastPaths: "c64://guide/fast-paths",
  },
  gamedev: {
    index: "c64://gamedev/index",
    architecture: "c64://gamedev/architecture",
    techniques: "c64://gamedev/techniques",
    toolchain: "c64://gamedev/toolchain",
    references: "c64://gamedev/references",
    tools: "c64://gamedev/tools",
    crashRecord: "c64://gamedev/crash-record",
    testHook: "c64://gamedev/test-hook",
    exemplar: "c64://gamedev/exemplar",
    genres: "c64://gamedev/genres",
    genresAction: "c64://gamedev/genres-action",
    genresWorld: "c64://gamedev/genres-world",
  },
  ultimate: {
    hardware: "c64://ultimate/hardware",
    uci: "c64://ultimate/uci",
    reu: "c64://ultimate/reu",
    upic: "c64://ultimate/upic",
    bench: "c64://ultimate/bench",
    multisid: "c64://ultimate/multisid",
    networking: "c64://ultimate/networking",
    streaming: "c64://ultimate/streaming",
  },
  vice: {
    binaryMonitorSpec: "c64://vice/binary-monitor-spec",
  },
  basic: {
    spec: "c64://basic/spec",
    pitfalls: "c64://basic/pitfalls",
    romRoutines: "c64://basic/rom-routines",
  },
  assembly: {
    spec6510: "c64://assembly/6510-spec",
  },
  sound: {
    examples: SIDWAVE_EXAMPLES_URI,
    sid: {
      spec: "c64://sound/sid/spec",
      fileFormat: "c64://sound/sid/file-format",
      bestPractices: "c64://sound/sid/best-practices",
    },
    sidwave: {
      quick: "c64://sound/sidwave/quick",
      spec: "c64://sound/sidwave/spec",
    },
  },
  graphics: {
    vic: {
      spec: "c64://graphics/vic/spec",
    },
    characterSet: "c64://graphics/character-set",
    petscii: {
      styleGuide: "c64://graphics/petscii/style-guide",
    },
    spriteCharset: {
      bestPractices: "c64://graphics/sprite-charset/best-practices",
    },
  },
  memory: {
    map: "c64://memory/map",
    zeroPageAndWorkspace: "c64://memory/zero-page-and-workspace",
  },
  kernal: {
    romRoutines: "c64://kernal/rom-routines",
  },
  io: {
    spec: "c64://io/spec",
    cia: {
      spec: "c64://io/cia/spec",
    },
  },
  printer: {
    spec: "c64://printer/spec",
    commodore: {
      text: "c64://printer/commodore/text",
      bitmap: "c64://printer/commodore/bitmap",
    },
    epson: {
      text: "c64://printer/epson/text",
      bitmap: "c64://printer/epson/bitmap",
    },
    promptGuide: "c64://printer/prompt-guide",
  },
} as const;

export const PLATFORM_RESOURCE_URI = "c64://platform/status";

export const CANONICAL_KNOWLEDGE_RESOURCE_URIS: readonly string[] = Object.freeze([
  RESOURCE_URIS.guide.bootstrap,
  RESOURCE_URIS.guide.fastPaths,
  RESOURCE_URIS.gamedev.index,
  RESOURCE_URIS.gamedev.architecture,
  RESOURCE_URIS.gamedev.techniques,
  RESOURCE_URIS.gamedev.toolchain,
  RESOURCE_URIS.gamedev.references,
  RESOURCE_URIS.gamedev.tools,
  RESOURCE_URIS.gamedev.crashRecord,
  RESOURCE_URIS.gamedev.testHook,
  RESOURCE_URIS.gamedev.exemplar,
  RESOURCE_URIS.gamedev.genres,
  RESOURCE_URIS.gamedev.genresAction,
  RESOURCE_URIS.gamedev.genresWorld,
  RESOURCE_URIS.ultimate.hardware,
  RESOURCE_URIS.ultimate.uci,
  RESOURCE_URIS.ultimate.reu,
  RESOURCE_URIS.ultimate.upic,
  RESOURCE_URIS.ultimate.multisid,
  RESOURCE_URIS.ultimate.networking,
  RESOURCE_URIS.ultimate.streaming,
  RESOURCE_URIS.ultimate.bench,
  RESOURCE_URIS.vice.binaryMonitorSpec,
  RESOURCE_URIS.basic.spec,
  RESOURCE_URIS.basic.pitfalls,
  RESOURCE_URIS.assembly.spec6510,
  RESOURCE_URIS.sound.sid.spec,
  RESOURCE_URIS.sound.sidwave.quick,
  RESOURCE_URIS.sound.sidwave.spec,
  RESOURCE_URIS.sound.examples,
  ...SIDWAVE_SCORE_RESOURCES.map(({ name }) => `${SIDWAVE_EXAMPLES_URI}/${name}`),
  RESOURCE_URIS.sound.sid.fileFormat,
  RESOURCE_URIS.sound.sid.bestPractices,
  RESOURCE_URIS.graphics.vic.spec,
  RESOURCE_URIS.graphics.characterSet,
  RESOURCE_URIS.graphics.petscii.styleGuide,
  RESOURCE_URIS.graphics.spriteCharset.bestPractices,
  RESOURCE_URIS.memory.map,
  RESOURCE_URIS.memory.zeroPageAndWorkspace,
  RESOURCE_URIS.basic.romRoutines,
  RESOURCE_URIS.kernal.romRoutines,
  RESOURCE_URIS.io.spec,
  RESOURCE_URIS.io.cia.spec,
  RESOURCE_URIS.printer.spec,
  RESOURCE_URIS.printer.commodore.text,
  RESOURCE_URIS.printer.commodore.bitmap,
  RESOURCE_URIS.printer.epson.text,
  RESOURCE_URIS.printer.epson.bitmap,
  RESOURCE_URIS.printer.promptGuide,
  RESOURCE_URIS.guide.index,
] as const);
