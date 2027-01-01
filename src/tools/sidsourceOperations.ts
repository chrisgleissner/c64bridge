/**
 * Offline SIDSource operations of `c64_sidsource`. Each operation reads confined host input, calls one library function of
 * the `sidsource` package, writes its artifacts and returns a compact summary. Playback stays with the existing
 * `compile_play`, `pipeline` and program operations.
 */
import { isOwnUnchanged, rememberOwn } from "../assets/output.js";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { basename } from "node:path";
import YAML from "yaml";
import {
  compileSidSourceBytes, compileSidSource, completeScore, describeSidSource,
  parseSidSource, renderSidSourceGameInclude, sidSourceRelocationTable, hvscDatabases, hvscPathOf, identifySidPlayer, lintSidSource, parseSidFile, parseSidIdConfig,
  parseSonglengths, parseStil, PROFILES, queryStil, sidInfo, validationFailure,
  DEFAULT_MUSIC_SEED, MUSIC_STYLES, type MusicStyle, type SidSourceAssembler, type SidSourceGameOptions, type SidSourceSymbolFormat,
} from "sidsource";
import { analyzeScore, analyzeSid, compare } from "sidsource/analyze";
import {
  ambiguityMessage, detectFormat, findFormat, formatDefinitions, listFormats, parseSiddump, parseViceDump,
  reconstructFromTrace, resolveTarget,
} from "sidsource/export";
import { formatSidSource } from "sidsource/format";
import { reconstructSid } from "sidsource/reconstruct";
import { retargetSidSource } from "sidsource/retarget";
import { humanise, quantise, restructure, scaleTempo, setTempo, substituteInstrument, transpose } from "sidsource/transform";
import { DEFAULT_MAX_READ_BYTES, defaultHostOutputDir, readHostFile, resolveHostChildPath, resolveHostPath } from "../hostPaths.js";
import { playbackSetupWarnings, resolveSidSystem, sidsourceLoops } from "./audio.js";
import { ToolError, ToolExecutionError, ToolValidationError } from "./errors.js";
import type { ToolEffect } from "./access.js";
import type { GroupedOperationConfig } from "./registry/utils.js";
import { playDefinition } from "./sidsourcePlay.js";
import { composeScore } from "../sidsourceComposer.js";
import { auditionSfxDefinition } from "./sidsourceSfx.js";
import { renderDefinition } from "./sidsourceRender.js";
import { extractInstrumentsDefinition, preserveDefinition, sidEditDefinition } from "./sidsourceArchive.js";
import {
  detectInput, approximation, backendOf, capped, DRIVER_EXPORTS, deviceFacts, documentText, engineFactory, existsError, isSid, lossReport, operation, parseScore,
  planOutput, readFileInput, readInput, record, refuseInputs, required, SCORE, SCORE_OUT, scoreText, shortenedWithFile, ShortenedResult, writeArtifacts, writeScore,
  type ArgName, type Definition, type Input,
} from "./sidsourceShared.js";
import { convertOnGrid, exactGrid } from "./sidsourceGrid.js";
import { shownAnalysis, shownChange, shownContract, shownReport } from "./sidsourceText.js";
import { compareAudible, RECOVERY_MARGIN_SECONDS } from "./sidsourceReplica.js";
import { gameCallRules } from "./sidsourceCallRules.js";

/* ------------------------------------------------------------------------------------------------ summaries */

/** Register classes with differences, from a reconstruction or comparison F-diff. */
function fdiffSummary(diff: { equal: boolean; comparedCalls: number; differingCalls: number; classes: Record<string, { differingCalls: number; matchShare: number }>; first?: unknown }) {
  return {
    equal: diff.equal,
    comparedCalls: diff.comparedCalls,
    differingCalls: diff.differingCalls,
    differingClasses: Object.fromEntries(Object.entries(diff.classes)
      .filter(([, value]) => value.differingCalls > 0)
      .map(([name, value]) => [name, { differingCalls: value.differingCalls, matchShare: value.matchShare }])),
    ...(diff.first ? { first: diff.first } : {}),
  };
}

/* ------------------------------------------------------------------------------------------------ operations */

const definitions: Definition[] = [
  playDefinition,
  renderDefinition,
  auditionSfxDefinition,
  extractInstrumentsDefinition,
  {
    op: "formats", effect: "read", description: "List conversion formats.", optional: ["from"],
    run: async ({ from }) => {
      const all = listFormats();
      if (from === undefined) {
        const formats = all.map((f) => ({
          id: f.id, extensions: f.extensions, read: !f.read ? "no" : approximation(f.id).approximate ? "approximate" : "yes",
          write: f.write, ...(DRIVER_EXPORTS.has(f.id) ? { writeNeeds: "driverPath" } : {}), losses: f.lossSummary, ...approximation(f.id),
        }));
        return new ShortenedResult({ formats }, {
          formats: formats.map((f) => ({
            id: f.id, extensions: f.extensions.join(","), read: f.read, write: !f.write ? "no" : f.writeNeeds ? `needs ${f.writeNeeds}` : "yes",
          })),
          losses: "of one format: formats with from",
          newTune: "give compile a score as the argument sidsource shows it; compile checks it, no validate or convert needed",
        });
      }
      const id = findFormat(from)?.id;
      const format = all.find((f) => f.id === id);
      if (!format) throw new ToolValidationError(`Unknown format "${from}"`, { path: "$.from", details: { allowed: all.map((f) => f.id) } });
      const label = approximation(format.id);
      return {
        format: { ...format, ...(label.approximate ? { readApproximate: format.read } : {}), ...(DRIVER_EXPORTS.has(format.id) ? { writeNeeds: "driverPath" } : {}) },
        ...label,
      };
    },
  },
  {
    op: "inspect", effect: "read", description: "Detect and describe a music file.", optional: [...SCORE, "from"],
    run: async (args) => {
      const input = await readInput(args);
      const detection = detectFormat(input.bytes, input.name);
      const format = args.from !== undefined ? findFormat(args.from) : formatDefinitions().find((f) => f.id === detection.best?.id);
      if (!format) {
        throw new ToolValidationError(args.from !== undefined ? `Unknown format "${args.from}"` : ambiguityMessage(input.name, detection, input.bytes.length), { path: "$.from" });
      }
      let details: Record<string, unknown> = {};
      try {
        // The format's own description parses a score without read options and so rejects imports and sample files.
        details = format.id === "sidsource" ? { ...describeSidSource(parseScore(input)) } : format.describe?.(input.bytes) ?? {};
      } catch (error) {
        if (error instanceof ToolError) throw error;
        throw new ToolValidationError(`${input.name} is not a valid ${format.id} file: ${(error as Error).message}`, { path: "$.inputPath" });
      }
      return {
        format: format.id, name: format.name, bytes: input.bytes.length,
        detectedBy: args.from !== undefined ? "from" : detection.best!.by,
        confidence: args.from !== undefined ? 1 : detection.best!.confidence,
        readable: format.read !== undefined, writable: format.write !== undefined, ...(DRIVER_EXPORTS.has(format.id) ? { writeNeeds: "driverPath" } : {}),
        ...approximation(format.id),
        details, warnings: detection.warnings, candidates: detection.candidates,
      };
    },
  },
  {
    op: "convert", effect: "write", description: "Convert music formats.",
    optional: [...SCORE, "to", "from", "outputPath", "overwrite", "strict", "verify", "song", "voices", "sids", "grid", "system", "model", "durationSeconds", "includeScore", "driverPath"],
    run: async (args, ctx) => {
      const input = await readInput(args);
      const target = resolveTarget(args.to, args.outputPath === undefined ? undefined : basename(args.outputPath));
      if (DRIVER_EXPORTS.has(target.id) && args.driverPath === undefined) {
        throw new ToolValidationError(
          `Writing ${target.name} needs a driver file: pass driverPath, an existing song of that format or its player binary`,
          { path: "$.driverPath" },
        );
      }
      if (!DRIVER_EXPORTS.has(target.id) && args.driverPath !== undefined) {
        throw new ToolValidationError(`driverPath applies to ${[...DRIVER_EXPORTS].join(" and ")} output only`, { path: "$.driverPath" });
      }
      const driver = args.driverPath === undefined ? undefined : await readFileInput(args.driverPath);
      const output = planOutput(args, input.stem, target.extensions[0]!, [input.reads, driver?.reads]);
      const notices: string[] = [];
      const result = await convertOnGrid(input.bytes, detectInput(input, args.from).format.id, {
        grid: args.grid, inputName: input.name, to: target.id, from: args.from ?? (input.file === undefined ? "sidsource" : undefined), song: args.song, voices: args.voices, sids: args.sids, mode: args.system,
        model: args.model, seconds: args.durationSeconds, verify: args.verify === true, readOptions: input.read,
        createEngine: engineFactory(ctx), signal: ctx.signal, notice: (message) => notices.push(message),
        ...(driver ? { driver: driver.bytes } : {}),
      });
      const strictFailed = args.strict === true && result.severity === "lost";
      const artifact = strictFailed ? undefined : await output.write(result.output, ctx);
      const losses = lossReport(result.losses, 30);
      return {
        written: !strictFailed,
        ...(artifact ?? { note: "strict: content would be lost, so nothing was written" }),
        from: result.from, to: result.to, chain: result.chain, ...approximation(result.from),
        detectedBy: input.file === undefined ? "inline score" : result.detected.viaFrom ? "from" : result.detected.by,
        severity: result.severity, losses: losses.losses, ...(losses.omitted ? { lossesOmitted: losses.omitted } : {}),
        ...(result.metrics ? { metrics: result.metrics } : {}),
        voices: result.plan.voices, droppedVoices: result.plan.dropped,
        notices: [...new Set([...result.detected.warnings, ...notices, ...result.notices])],
        defaults: result.defaults,
        ...(args.includeScore ? { sidsource: result.score } : {}),
      };
    },
  },
  {
    op: "validate", effect: "read", description: "Check a score.", optional: SCORE,
    run: async (args) => {
      const input = await readInput(args);
      try {
        return { valid: true, ...describeSidSource(parseScore(input)) };
      } catch (error) {
        const invalid = validationFailure(error);
        if (!invalid) throw error;
        return { valid: false, ...invalid };
      }
    },
  },
  {
    op: "lint", effect: "read", description: "List a score's musical and hardware problems.", optional: [...SCORE, "loop"],
    run: async (args) => {
      const report = lintSidSource(parseScore(await readInput(args)), { loop: args.loop });
      return { actionable: report.actionable, findings: report.formatted };
    },
  },
  {
    op: "format", effect: "write", description: "Write a score in canonical form.", optional: SCORE_OUT,
    run: async (args, ctx) => {
      const input = await readInput(args);
      parseScore(input);
      const formatted = formatSidSource(scoreText(input));
      return { changed: formatted !== scoreText(input), ...(await writeScore(args, input, "formatted", formatted, ctx)) };
    },
  },
  {
    op: "compile", effect: "write", description: "Compile a score to PRG, SID or game files, without playing.",
    optional: [...SCORE, "output", "outputPath", "outputDir", "overwrite", "loop", "song", "origin", "dataOrigin", "zeroPage", "symbols", "assembler", "relocation", "maxCycles", "forDevice"],
    run: async (args, ctx) => {
      const input = await readInput(args);
      const document = parseScore(input);
      const kind = args.output ?? "prg";
      const backend = backendOf(ctx);
      const device = args.forDevice ? await deviceFacts(ctx) : undefined;
      const warnings = playbackSetupWarnings(document, backend);
      if (device && document.song.mode !== device.system) {
        warnings.push(`The score is ${document.song.mode} but the machine is ${device.system}; use op retarget with forDevice.`);
      }
      const otherModels = device?.sidModel ? document.sids.filter((sid) => sid.model && sid.model !== device.sidModel) : [];
      if (otherModels.length) warnings.push(`The score declares ${otherModels[0]!.model} but the machine's SID at $D400 is ${device!.sidModel}.`);
      const target = { backend, ...(device ? { device } : {}) };

      if (kind !== "game") {
        const gameOnly = (["assembler", "relocation", "maxCycles"] as const).find((name) => args[name] !== undefined);
        if (gameOnly) throw new ToolValidationError(`${gameOnly} needs output: "game"`, { path: "$.output" });
        const compiled = compileSidSourceBytes(document, { format: kind, loop: args.loop, song: args.song });
        // A corrected score replaces the program that this process made from the earlier one.
        const own = args.outputPath !== undefined && isOwnUnchanged(resolveHostPath(args.outputPath, { purpose: "write" }));
        const artifact = await planOutput(own ? { ...args, overwrite: true } : args, input.stem, `.${kind}`, [input.reads]).write(compiled.bytes, ctx);
        rememberOwn(artifact.outputPath, compiled.bytes);
        const { warnings: compileWarnings, lintFindings: _count, ...summary } = compiled.summary;
        const { arrangement, lint = [] } = compiled.result;
        return {
          ...artifact, ...summary, loop: sidsourceLoops(document, args.song, args.loop), ...(arrangement ? { arrangement } : {}), lint,
          // True of every tune of this player; test/musicInOneCall.test.mjs plays one in VICE.
          ...(kind === "prg" ? { program: "RUN starts it and gives READY.; it plays from an interrupt while BASIC works, as tested in VICE for this player" } : {}),
          ...target,
          warnings: [...compileWarnings.filter((text) => !HINT.test(text)), ...warnings, ...(input.notes ?? [])],
        };
      }

      const origin = required(args, "origin", "output game needs the address of the player, for example $1000") as number;
      if (args.outputPath !== undefined) throw new ToolValidationError("A game build writes several files; pass outputDir", { path: "$.outputPath" });
      const options: SidSourceGameOptions = {
        target: "game", origin, dataOrigin: args.dataOrigin, zeroPage: args.zeroPage,
        symbols: args.symbols as SidSourceSymbolFormat[] | undefined, loop: args.loop, maxCycles: args.maxCycles,
      };
      // Everything that can fail is computed before the first file is written.
      const build = compileSidSource(document, options);
      const include = args.assembler === undefined
        ? undefined
        : renderSidSourceGameInclude(build, args.assembler as SidSourceAssembler, document.song.title);
      const relocation = args.relocation ? sidSourceRelocationTable(document, options) : undefined;
      const directory = args.outputDir !== undefined
        ? resolveHostPath(args.outputDir, { purpose: "write" })
        : resolveHostChildPath(defaultHostOutputDir("artifacts", "sidsource"), `${input.stem}-game-${randomUUID().slice(0, 8)}`);
      const outputs: Array<[string, Uint8Array | string]> = [
        [`${input.stem}.bin`, build.data ? build.player : build.combined],
        ...(build.data ? [[`${input.stem}.data.bin`, build.data] as [string, Uint8Array]] : []),
        ...Object.entries(build.symbols).map(([format, content]) =>
          [`${input.stem}.${format === "json" ? "symbols.json" : format}`, content] as [string, string]),
        ...(include === undefined ? [] : [[`${input.stem}.inc`, include] as [string, string]]),
        ...(relocation === undefined ? [] : [[`${input.stem}.reloc.json`, `${JSON.stringify(relocation)}\n`] as [string, string]]),
      ];
      const planned = outputs.map(([name, content]) => ({ path: resolveHostChildPath(directory, name), content }));
      // Check every file first, so a refusal does not leave half of a build behind.
      refuseInputs(planned.map(({ path }) => path), input.reads, "$.outputDir");
      const existing = args.overwrite ? undefined : planned.find(({ path }) => existsSync(path) && !isOwnUnchanged(path));
      if (existing) throw existsError(existing.path, "$.outputDir");
      const files = await writeArtifacts(planned, args.overwrite === true || planned.some(({ path }) => isOwnUnchanged(path)), ctx);
      planned.forEach(({ path, content }) => rememberOwn(path, typeof content === "string" ? Buffer.from(content, "utf8") : content));
      const { entryPoints, flags, port01, patchedCode, memory, zeroPage, sidRegisters, registers, interrupts, maxStackBytes, playCallsPerFrame, playCallsPerSecond, songs, effects, system } = build.contract;
      const contract = {
        system, entryPoints, registers, flags, port01, memory, ...(patchedCode.length ? { patchedCode } : {}), zeroPage, sidRegisters, interrupts, maxStackBytes, playCallsPerFrame, playCallsPerSecond, songs, effects,
      };
      return new ShortenedResult({
        outputDir: directory, files, ...target, contract,
        callRules: gameCallRules(build.contract),
        cycles: build.cycles, durationSeconds: build.durationSeconds, warnings: [...build.warnings, ...warnings],
        ...(relocation ? {
          relocation: { playerOffsets: relocation.player.length, dataOffsets: relocation.data.length, granularity: relocation.granularity },
        } : {}),
      }, { contract: shownContract(contract) });
    },
  },
  {
    op: "transform", effect: "write",
    description: "Edit a score by action: transpose (semitones), set_tempo (bpm), scale_tempo (factor), restructure (order), quantise (grid), humanise (seed, maxShift), substitute_instrument (from, to).",
    required: ["action"], optional: [...SCORE_OUT, "semitones", "bpm", "factor", "order", "grid", "seed", "maxShift", "from", "to", "scope"],
    run: async (args, ctx) => {
      const input = await readInput(args);
      const source = scoreText(input);
      const read = input.read;
      const value = <T>(name: ArgName) => required(args, name) as T;
      const actions = {
        transpose: () => transpose(source, { semitones: value("semitones"), scope: args.scope, read }),
        set_tempo: () => setTempo(source, { bpm: value("bpm"), read }),
        scale_tempo: () => scaleTempo(source, { factor: value("factor"), read }),
        restructure: () => restructure(source, { order: value<string[]>("order"), read }),
        quantise: () => quantise(source, { grid: exactGrid(value("grid")), read }),
        humanise: () => humanise(source, { seed: value("seed"), maxShift: value("maxShift"), scope: args.scope, read }),
        substitute_instrument: () => substituteInstrument(source, { from: value("from"), to: value("to"), read }),
      };
      if (!Object.prototype.hasOwnProperty.call(actions, args.action!)) {
        throw new ToolValidationError("Unknown transform action", { path: "$.action", details: { allowed: Object.keys(actions) } });
      }
      const result = actions[args.action as keyof typeof actions]();
      const written = { action: args.action, report: result.report, ...(await writeScore(args, input, args.action!, result.text, ctx)) };
      const report = shownReport({ ...result.report });
      return report.changed === result.report.changed ? new ShortenedResult(written, {}) : shortenedWithFile("transform", written, { report });
    },
  },
  {
    op: "retarget", effect: "write", description: "Adapt a score to a clock, SID model, SID count or budget.",
    optional: [...SCORE_OUT, "system", "model", "sids", "budgetCycles", "budgetBytes", "allowChanges", "forDevice"],
    run: async (args, ctx) => {
      const input = await readInput(args);
      const device = args.forDevice ? await deviceFacts(ctx) : undefined;
      const clock = args.system ?? device?.system;
      const model = args.model ?? device?.sidModel;
      if ([clock, model, args.sids, args.budgetCycles, args.budgetBytes].every((value) => value === undefined)) {
        throw new ToolValidationError("Name a target: system, model, sids, budgetCycles, budgetBytes or forDevice", { path: "$.system" });
      }
      const result = retargetSidSource(scoreText(input), {
        clock, model, sids: args.sids, budgetCycles: args.budgetCycles, budgetBytes: args.budgetBytes,
        allowChanges: args.allowChanges, read: input.read,
      });
      const { changes, sids, ...report } = result.report;
      const shown = capped(changes, 20);
      const voices = capped(sids?.voices ?? [], 12);
      return {
        ...report, changes: shown.items, ...(shown.omitted ? { changesOmitted: shown.omitted } : {}),
        ...(sids ? { sids: { ...sids, voices: voices.items, ...(voices.omitted ? { voicesOmitted: voices.omitted } : {}) } } : {}),
        ...(device ? { device } : {}),
        ...(await writeScore(args, input, "retargeted", result.text, ctx)),
      };
    },
  },
  {
    op: "reconstruct", effect: "write", description: "Experimental: approximate score from a SID file or register trace, with a verdict. audible: true aims at the sound instead of the exact register writes and also recovers samples; slower.",
    required: ["inputPath"], optional: ["outputPath", "overwrite", "includeScore", "song", "durationSeconds", "from", "system", "audible"],
    run: async (args, ctx) => {
      const input = await readFileInput(args.inputPath!);
      const output = planOutput(args, `${input.stem}-reconstructed`, ".sidsource.yaml", [input.reads]);
      const engine = engineFactory(ctx)("sidlite");
      let result;
      if (isSid(input.bytes)) {
        const songs = parseSidFile(input.bytes).songs;
        if (args.song !== undefined && (args.song < 1 || args.song > songs)) {
          throw new ToolValidationError(`song must be 1..${songs} for this SID file`, { path: "$.song" });
        }
        result = await reconstructSid(input.bytes, { engine, song: args.song, seconds: args.durationSeconds, audible: args.audible });
      } else {
        if (args.audible) throw new ToolValidationError("audible needs a SID file: a register trace has no program that plays the samples", { path: "$.audible" });
        const format = findFormat(args.from ?? detectFormat(input.bytes, input.name).best?.id ?? "")?.id;
        if (format !== "vice-dump" && format !== "siddump") {
          throw new ToolValidationError("reconstruct reads SID files, VICE dumps and siddump tables; use op convert for other formats", { path: "$.inputPath" });
        }
        const parse = format === "vice-dump" ? parseViceDump : parseSiddump;
        result = await reconstructFromTrace(parse(input.bytes, { clock: args.system }), { engine, seconds: args.durationSeconds });
      }
      // The library records a failed second pass in the report, so a cancelled pass must be checked here.
      ctx.signal?.throwIfAborted();
      const { report, score } = result;
      const artifact = await output.write(score, ctx);
      const unsupported = capped(report.unsupported, 10);
      return {
        verdict: report.compile?.ok === false ? "recompile_failed"
          : args.audible ? "recovered"
          : report.strictExact ? "strict_exact" : report.registerStateExact ? "register_state_exact" : "differs",
        strictExact: report.strictExact, registerStateExact: report.registerStateExact,
        ...artifact, ...(args.includeScore ? { sidsource: score } : {}),
        horizon: report.horizon, compile: report.compile,
        fdiff: fdiffSummary(report.fdiffState),
        recovery: {
          notes: report.recovery.noteCount, instruments: report.recovery.instrumentCount, patterns: report.recovery.patternCount,
          tempo: report.recovery.tempo, speed: report.recovery.speed,
          ...(args.audible ? { samples: parseSidSource(score).samples?.defs.size ?? 0 } : {}),
        },
        unsupported: unsupported.items, ...(unsupported.omitted ? { unsupportedOmitted: unsupported.omitted } : {}),
        ...("trace" in result ? { trace: result.trace } : {}),
        ...(args.audible ? { audible: true } : {}),
        ...(args.audible && report.compile?.ok !== false ? {
          // A recovered score starts again at the end of what was read, so its last moments cannot be compared.
          next: {
            op: "compare", inputPath: input.file, comparePath: artifact.outputPath, audible: true, ...(args.song === undefined ? {} : { song: args.song }),
            durationSeconds: Math.max(0.5, report.horizon.seconds - RECOVERY_MARGIN_SECONDS),
          },
        } : {}),
      };
    },
  },
  {
    op: "analyze_music", effect: "read", description: "Musical analysis of a score or SID (key, form, techniques); audio check: analyze.",
    optional: [...SCORE, "song", "durationSeconds"],
    run: async (args, ctx) => {
      const input = await readInput(args);
      const engine = engineFactory(ctx)("sidlite");
      const report = isSid(input.bytes)
        ? await analyzeSid(input.bytes, { engine, song: args.song, seconds: args.durationSeconds, signal: ctx.signal })
        : await analyzeScore(scoreText(input), { read: input.read, engine, seconds: args.durationSeconds });
      ctx.signal?.throwIfAborted();
      const { motifs, techniques, ...rest } = report;
      const shownMotifs = capped(motifs, 5);
      const shownTechniques = capped(techniques, 20);
      const data = {
        ...rest, motifs: shownMotifs.items, techniques: shownTechniques.items,
        omitted: { motifs: shownMotifs.omitted, techniques: shownTechniques.omitted },
      };
      return shortenedWithFile("analysis", data, shownAnalysis(data));
    },
  },
  {
    op: "compare", effect: "read", description: "Compare two scores or SIDs: register differences and verification level. audible: true rates how much of comparePath sounds different from the original in inputPath, and where (level T0: registers only, faster).",
    required: ["comparePath"], optional: [...SCORE, "song", "durationSeconds", "level", "ladder", "audible"],
    run: async (args, ctx) => {
      if (args.audible) return compareAudible(args, ctx);
      const side = (input: Input) => isSid(input.bytes)
        ? { kind: "sid" as const, bytes: input.bytes, source: input.name }
        : { kind: "score" as const, text: scoreText(input), source: input.name, read: input.read };
      const a = side(await readInput(args));
      const b = side(await readFileInput(args.comparePath!));
      const engines = engineFactory(ctx);
      const report = await compare(a, b, {
        engine: engines("sidlite"), a1Engine: engines("residfp"), song: args.song, seconds: args.durationSeconds,
        level: args.level, noLadder: args.ladder === false, signal: ctx.signal,
      });
      ctx.signal?.throwIfAborted();
      const data = {
        equal: report.equal, horizon: report.horizon, fdiff: fdiffSummary(report.fdiffState),
        voices: report.voices,
        ...(report.ladder ? {
          verification: {
            verdict: report.ladder.verdict, requestedLevel: report.ladder.requestedLevel, level: report.ladder.level,
            levels: report.ladder.levels, notes: report.ladder.notes,
          },
        } : {}),
        ...(report.musical ? { musical: { ...report.musical, first: report.musical.first.slice(0, 10) } } : {}),
      };
      if (!report.musical || !data.musical) return data;
      return new ShortenedResult(data, { musical: { ...data.musical, first: data.musical.first.map(shownChange) } });
    },
  },
  {
    op: "sid_info", effect: "read", description: "SID header, song lengths, STIL notes and player.",
    required: ["inputPath"], optional: ["songlengthsPath", "stilPath", "hvscDir", "hvscPath", "sidIdPath"],
    run: async (args) => {
      const input = await readFileInput(args.inputPath!);
      let { songlengthsPath, stilPath, hvscPath } = args;
      if (args.hvscDir !== undefined) {
        // Confinement check only: a directory is not a readable file.
        const root = resolveHostPath(args.hvscDir, { purpose: "write" });
        const databases = hvscDatabases(root);
        songlengthsPath ??= databases.songlengths;
        stilPath ??= databases.stil;
        hvscPath ??= hvscPathOf(root, input.file!);
      }
      const latin = async (path: string) => (await readHostFile(path, { maxBytes: DEFAULT_MAX_READ_BYTES })).toString("latin1");
      const songlengths = songlengthsPath === undefined ? undefined : parseSonglengths(await latin(songlengthsPath));
      if (args.stilPath !== undefined && hvscPath === undefined) {
        throw new ToolValidationError("A STIL lookup needs hvscPath or hvscDir", { path: "$.hvscPath" });
      }
      const stil = stilPath === undefined || hvscPath === undefined ? undefined : queryStil(parseStil(await latin(stilPath)), hvscPath);
      const players = args.sidIdPath === undefined
        ? undefined
        : identifySidPlayer(input.bytes, parseSidIdConfig(await latin(args.sidIdPath)))
          .slice(0, 3).map(({ player, confidence }) => ({ player, confidence }));
      return {
        ...sidInfo(input.bytes, { songlengths }),
        ...(hvscPath === undefined ? {} : { hvscPath }),
        ...(stil ? { stil } : {}),
        ...(players ? { players } : {}),
      };
    },
  },
  sidEditDefinition,
  preserveDefinition,
  {
    op: "compose", effect: "write", description: "Compose a new score with form and harmony, without playing.",
    optional: ["style", "profile", "seed", "system", "root", "cycleBudget", "outputPath", "overwrite", "includeScore"],
    run: async (args, ctx) => {
      const { system, source } = await resolveSidSystem(ctx, args.system);
      const style = (args.style ?? "chiptune") as MusicStyle;
      const seed = args.seed ?? DEFAULT_MUSIC_SEED;
      const profiles = PROFILES.map((profile) => profile.name);
      if (args.profile !== undefined && !profiles.includes(args.profile)) {
        throw new ToolValidationError("Unknown composer profile", { path: "$.profile", details: { allowed: profiles } });
      }
      const result = composeScore({
        style, seed, system, profile: args.profile, cycleBudget: args.cycleBudget, root: args.root as string,
      });
      const artifact = await writeScore(args, { stem: `${args.profile ?? style}-${seed}` }, "composed", documentText(result.score), ctx);
      return {
        ...artifact, style, seed, system, systemSource: source, profile: result.profile.name, key: result.key,
        tempo: result.tempo, bars: result.bars, speed: result.speed,
        sections: result.sections.map(({ name, role, startBar, bars, key, cadence }) => ({ name, role, startBar, bars, key, cadence })),
        cycles: result.cycles, repairs: result.repairs, warnings: result.warnings,
      };
    },
  },
  {
    op: "complete", effect: "write",
    description: "Extend a score by action: continue (bars), harmonise (voice, target), accompany (bass, drums), fill-section (section).",
    required: ["action"], optional: [...SCORE_OUT, "bars", "voice", "target", "bass", "drums", "section", "after", "at", "seed", "harmony", "instrument", "verify"],
    run: async (args, ctx) => {
      const actions = ["continue", "harmonise", "accompany", "fill-section"] as const;
      const action = actions.find((candidate) => candidate === args.action);
      if (!action) throw new ToolValidationError("Unknown complete action", { path: "$.action", details: { allowed: actions } });
      const input = await readInput(args);
      parseScore(input);
      const { bars, voice, target, bass, drums, section, after, at, seed, harmony, instrument, verify } = args;
      const result = completeScore(scoreText(input), action, {
        bars, voice, target, bass, drums, section, after, at, seed, style: harmony, instrument, verify, readOptions: input.read,
      });
      return {
        action, targets: result.targets, entries: result.entries, addedBars: result.addedBars,
        ...(result.protected ? { protected: result.protected } : {}),
        ...(await writeScore(args, input, action, documentText(result.score), ctx)),
      };
    },
  },
];

/** Findings that the lint of a score counts as information; they stand in `lint`, and as a warning they made models write the score again. */
const HINT = /^(?:TEMPO-GRID|TRACK-DRIFT|TABLE-CUT|FILTER-MODEL): /;

export const sidsourceOperations: readonly GroupedOperationConfig[] = definitions.map(operation);

export const sidsourceOperationEffects: Readonly<Record<string, ToolEffect>> = Object.fromEntries(
  definitions.map(({ op, effect }) => [op, effect]),
);
