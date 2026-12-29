/** `c64_sidsource` op `compare` with `audible`: how much of a tune sounds different from its original, and where. */
import { compileSidSourceBytes, parseSidFile } from "sidsource";
import { modelOfScore } from "sidsource/analyze";
import { formatReplica, judgeReplica, type ReplicaInput } from "sidsource/replica";
import { writeSessionArtifact } from "../runArtifacts.js";
import { ToolValidationError } from "./errors.js";
import type { ToolExecutionContext } from "./types.js";
import { engineFactory, isSid, parseScore, readFileInput, readInput, type Args, type Input } from "./sidsourceShared.js";

/** A score recovered from a tune is read this much longer than it is compared; the library uses the same margin. */
export const RECOVERY_MARGIN_SECONDS = 1.5;
const DEFAULT_SECONDS = 30;
const MIN_SECONDS = 0.5;

/** One of the two tunes as a SID program. `seconds` is the length of a score. */
function program(input: Input, song: number | undefined, last: boolean): ReplicaInput & { seconds?: number } {
  if (isSid(input.bytes)) {
    const { songs } = parseSidFile(input.bytes);
    // A replica often holds only the one song that was recovered.
    if (last && songs === 1) return { bytes: input.bytes };
    if (song !== undefined && (song < 1 || song > songs)) {
      throw new ToolValidationError(`song must be 1..${songs} for ${input.name}`, { path: "$.song" });
    }
    return { bytes: input.bytes, song };
  }
  const document = parseScore(input);
  const songs = document.songs?.length ?? 1;
  const wanted = last && songs === 1 ? 1 : song ?? 1;
  if (wanted < 1 || wanted > songs) throw new ToolValidationError(`song must be 1..${songs} for ${input.name}`, { path: "$.song" });
  const compiled = compileSidSourceBytes(document, { format: "sid", ...(document.songs ? { song: wanted - 1 } : {}) });
  return {
    bytes: new Uint8Array(compiled.bytes), ...(document.songs ? { song: wanted } : { model: modelOfScore(document) }),
    seconds: compiled.summary.durationSeconds,
  };
}

export async function compareAudible(args: Args, ctx: ToolExecutionContext) {
  if (args.ladder) throw new ToolValidationError("ladder does not apply with audible", { path: "$.ladder" });
  const original = program(await readInput(args), args.song, false);
  const replica = program(await readFileInput(args.comparePath!), args.song, true);
  const length = replica.seconds === undefined ? DEFAULT_SECONDS : Math.max(MIN_SECONDS, replica.seconds - RECOVERY_MARGIN_SECONDS);
  const seconds = args.durationSeconds ?? Math.min(DEFAULT_SECONDS, Math.round(length * 10) / 10);
  const registersOnly = args.level === "T0" || args.level === "T1";
  const engines = engineFactory(ctx);
  const { report } = await judgeReplica(original, replica, {
    seconds, engine: engines("sidlite"), audioEngine: engines("residfp"), registersOnly, signal: ctx.signal,
  });
  ctx.signal?.throwIfAborted();
  // Every difference in time order, for a closer look than the text gives.
  let completeFile: string | undefined;
  try { completeFile = writeSessionArtifact("audible.json", JSON.stringify(report, null, 1)); } catch { /* the text has the main differences */ }
  return {
    audible: true, verdict: report.verdict, score: report.score, seconds, soundCompared: !registersOnly, notes: report.notes,
    audibleSeconds: report.audible.seconds,
    basis: "The verdict is calculated from hearing thresholds. It was not checked with listeners, so listen to both tunes (op render) before you rely on it.",
    report: formatReplica(report).replace("run without --registers-only for the verdict on the sound", "leave out level for the verdict on the sound")
      .split("\n").filter((line) => line.trim() !== ""),
    ...(completeFile ? { completeFile } : {}),
  };
}
