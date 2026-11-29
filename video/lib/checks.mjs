// The acceptance checks of DESIGN.md section 11. Every check is a function of its inputs that returns a list of
// failures; `runChecks` gathers the results. The functions that measure media files use ffmpeg and ffprobe.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { checkClaims } from "./claims.mjs";
import { findMessage } from "../web/lib/trace.js";
import { readWav } from "../../examples/sidwave-showcase/lib/audio.mjs";
import { soundStart } from "./step.mjs";
import { PAL_HZ } from "../web/lib/clip.js";
import { visibleBeats, PANEL_COMPONENTS } from "../web/lib/slots.js";
import { chapters } from "./package.mjs";
import { checkTour } from "./tour-check.mjs";
import { checkFormats } from "./formats-check.mjs";
import { checkArchitecture } from "./architecture-check.mjs";

export const EXPECTED = Object.freeze({
  // The length of the full cut follows from timeline.yaml and the pace of its scenes (`checkTimelineDuration`).
  full: Object.freeze({ width: 1920, height: 1080 }),
  short: Object.freeze({ width: 1080, height: 1920, frames: 2990 }),
});
export const SHOT_FRAMES = Object.freeze({ lists: 300, hello: 400, bugfix: 400, card: 900, game: 4300, debug: 202, midi: 1, preset: 1, sidwave: 3, tour: 3, "audio-render": 0 });
export const GAME_STATES = Object.freeze(["title", "play", "warn", "boss", "bossDies"]);
const EXPECTED_ERRORS = ["bugfix call 2"];

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, ...options });
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed:\n${String(result.stderr ?? result.error?.message).slice(-2000)}`);
  return result;
}
const ffmpegLog = (args) => run("ffmpeg", ["-hide_banner", "-nostdin", "-y", ...args]).stderr;

// 1. Resolution, rate and duration.
export function probeVideo(file) {
  return JSON.parse(run("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,width,height,r_frame_rate,duration,nb_frames:format=duration", "-of", "json", file]).stdout);
}

export function checkVideo(cut, probe, expected = EXPECTED[cut]) {
  const video = probe?.streams?.find((stream) => stream.codec_type === "video");
  if (!video) return [`${cut}: the output is missing or has no video stream`];
  const failures = [];
  const seconds = expected.frames / 50;
  if (video.width !== expected.width || video.height !== expected.height) failures.push(`${cut}: ${video.width} x ${video.height}, expected ${expected.width} x ${expected.height}`);
  if (video.r_frame_rate !== "50/1") failures.push(`${cut}: frame rate ${video.r_frame_rate}, expected 50/1`);
  for (const [what, value] of [["video", Number(video.duration)], ["file", Number(probe.format?.duration)]]) {
    if (!(Math.abs(value - seconds) <= 0.0201 + 1e-9)) failures.push(`${cut}: ${what} duration ${value} s, expected ${seconds} s (± 1 frame)`);
  }
  if (!probe.streams.some((stream) => stream.codec_type === "audio")) failures.push(`${cut}: no audio stream`);
  return failures;
}

export function checkTimelineDuration(timeline) {
  const seconds = timeline.frames / timeline.fps;
  return timeline.cut === "full" && !(seconds >= 420 && seconds <= 570)
    ? [`full: ${seconds} s is outside 420-570 s`] : [];
}

// 2. Loudness and silences.
const intervals = (log, startName, endName, total) => {
  const found = [];
  const pattern = new RegExp(`(${startName}|${endName}):\\s*(-?[0-9.]+)`, "g");
  let start;
  for (const [, name, value] of log.matchAll(pattern)) {
    if (name === startName) start = Math.max(0, Number(value));
    else if (start !== undefined) {
      found.push([start, Number(value)]);
      start = undefined;
    }
  }
  if (start !== undefined) found.push([start, total]);
  return found;
};

export function measureAudio(file) {
  const log = ffmpegLog(["-i", file, "-map", "0:a", "-af", "ebur128=peak=true", "-f", "null", "-"]);
  const summary = log.slice(log.lastIndexOf("Summary:"));
  const value = (label) => Number(new RegExp(`${label}:\\s+(-?[0-9.]+)`).exec(summary)?.[1] ?? Number.NaN);
  const silence = ffmpegLog(["-i", file, "-map", "0:a", "-af", "silencedetect=noise=-50dB:d=0.5", "-f", "null", "-"]);
  const duration = Number(probeVideo(file).format.duration);
  return { lufs: value("I"), truePeak: value("Peak"), silences: intervals(silence, "silence_start", "silence_end", duration) };
}

/** `allowed`: the intervals, in seconds, that the timeline declares silent. */
const uncovered = ([start, end], allowed) => {
  let parts = [[start, end]];
  for (const [from, to] of allowed) {
    parts = parts.flatMap(([a, b]) => [[a, Math.min(b, from)], [Math.max(a, to), b]]).filter(([a, b]) => b > a);
  }
  return parts;
};

export function checkLoudness(cut, { lufs, truePeak, silences }, allowed = []) {
  const failures = [];
  if (!(Math.abs(lufs + 14) <= 0.5)) failures.push(`${cut}: integrated loudness ${lufs} LUFS, expected -14 ± 0.5`);
  if (!(truePeak <= -1)) failures.push(`${cut}: true peak ${truePeak} dBTP, expected at most -1.0`);
  // A declared silence may begin and end inside the cross-fades around it.
  const padded = allowed.map(([from, to]) => [from - 0.15, to + 0.15]);
  for (const interval of silences) {
    for (const [from, to] of uncovered(interval, padded)) {
      if (to - from > 0.5) failures.push(`${cut}: below -50 dBFS from ${from.toFixed(2)} s to ${to.toFixed(2)} s`);
    }
  }
  return failures;
}

// 3. Black and frozen intervals.
/** A text that is read stays unchanged for up to this long, so only a longer still picture counts as frozen. */
export const MAX_FREEZE_SECONDS = 8;
export function detectBlackAndFreeze(file) {
  // pic_th 0.995: the page background is nearly black, so a frame counts as black when under 0.5 % of it is brighter.
  const log = ffmpegLog(["-i", file, "-map", "0:v", "-vf", "blackdetect=d=0.2:pic_th=0.995,freezedetect=n=-60dB:d=3", "-f", "null", "-"]);
  const duration = Number(probeVideo(file).format.duration);
  return {
    black: [...log.matchAll(/black_start:([0-9.]+) black_end:([0-9.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]),
    freeze: intervals(log, "freeze_start", "freeze_end", duration),
  };
}

export function checkBlackFreeze(cut, { black, freeze }, staticRanges = []) {
  const failures = black.filter(([a, b]) => b - a > 0.2).map(([a, b]) => `${cut}: black from ${a.toFixed(2)} s to ${b.toFixed(2)} s`);
  for (const interval of freeze) {
    for (const [from, to] of uncovered(interval, staticRanges)) {
      if (to - from > MAX_FREEZE_SECONDS) failures.push(`${cut}: frozen from ${from.toFixed(2)} s to ${to.toFixed(2)} s outside a static scene`);
    }
  }
  return failures;
}

// 4. The first frame.
/** The share of pixels of the first frame that are brighter than the page background. */
export function firstFrameBrightShare(file) {
  const result = run("ffmpeg", ["-v", "error", "-nostdin", "-i", file, "-frames:v", "1", "-vf", "format=gray", "-f", "rawvideo", "-"], { encoding: "buffer" });
  let bright = 0;
  for (const value of result.stdout) if (value > 40) bright += 1;
  return bright / result.stdout.length;
}

/** `title`: the product name, which the title screen shows from the first frame. */
export function checkFirstFrame(cut, { brightShare, audit, title }) {
  const failures = [];
  if (!(brightShare >= 0.005)) failures.push(`${cut}: frame 0 is black`);
  if (!title) failures.push(`${cut}: the first scene is not a title screen`);
  else if (!audit?.text.includes(title)) failures.push(`${cut}: frame 0 does not show the title "${title}"`);
  return failures;
}

// 5. Determinism.
export function checkDeterminism(cut, sequential, fresh) {
  const frames = Object.keys(fresh);
  if (!frames.length) return [`${cut}: no frame was compared`];
  return frames.filter((n) => !sequential[n] || sequential[n] !== fresh[n])
    .map((n) => `${cut}: frame ${n} differs between the sequential render and a fresh Chrome`);
}

// 6. Shots.
/** shots: { name: { trace, info, frameFiles, sound? } }, with `sound` from measureSound for shot game */
export function checkShots(shots, expected = SHOT_FRAMES) {
  const failures = [];
  for (const [name, frames] of Object.entries(expected)) {
    const shot = shots[name];
    if (!shot) {
      failures.push(`shot ${name} is not recorded`);
      continue;
    }
    if (shot.info.frames !== frames || shot.frameFiles !== frames) failures.push(`shot ${name}: ${shot.info.frames} frames (${shot.frameFiles} files), requested ${frames}`);
    for (const record of shot.trace) {
      if (record.ch === "mcp" && record.kind === "response" && record.isError) {
        const call = `${name} call ${record.call ?? "(harness)"}`;
        if (!EXPECTED_ERRORS.includes(call)) failures.push(`unexpected error response: ${call}, trace seq ${record.seq}`);
      }
    }
  }
  const game = shots.game;
  if (game) {
    const missing = GAME_STATES.filter((state) => !game.info.transitions.some((t) => t.state === state));
    if (missing.length) failures.push(`shot game did not reach ${missing.join(", ")}`);
    const residue = soundResidue(game);
    if (!(Math.abs(residue) < 0.1)) failures.push(`shot game: sound and frames differ by ${residue.toFixed(3)} s`);
  }
  const debug = shots.debug;
  if (debug) {
    const { running, stopped, resumed } = debug.info.soundSeconds ?? {};
    if (!(running < stopped && stopped < resumed + 0.1)) failures.push(`shot debug: sound positions are not in order (${running}, ${stopped}, ${resumed})`);
    if (debug.info.marks.resumed?.count !== 200) failures.push("shot debug: 200 resumed frames expected");
  }
  return failures;
}

/** The length of a sound recording and where its first sustained sound starts, in seconds. */
export function measureSound(file) {
  const wav = readWav(file);
  return { seconds: wav.samples.length / wav.rate / wav.channels, start: soundStart(wav) };
}

/**
 * Recorded seconds after the alignment offset, minus the duration of the stepped frames. The start of the sound is
 * measured again (`shot.sound`), so that a wrong audioOffsetSeconds in shot.json is found as well.
 */
export function soundResidue({ info, sound }) {
  if (sound?.start === undefined || !(Math.abs(sound.start - info.audioOffsetSeconds) < 0.1)) return Number.POSITIVE_INFINITY;
  return sound.seconds - info.audioOffsetSeconds - info.frames / PAL_HZ;
}

// 7. Trace integrity.
const refsOf = (beat) => [beat.ref, beat.fix, ...(beat.refs ?? [])].filter(Boolean);

export function checkTraces(timelines, shots, audits) {
  const failures = [];
  for (const [name, shot] of Object.entries(shots)) {
    const calls = (kind) => new Set(shot.trace.filter((r) => r.ch === "mcp" && r.kind === kind).map((r) => r.id));
    const requests = shot.trace.filter((r) => r.ch === "mcp" && r.kind === "request" && r.method === "tools/call");
    const responses = calls("response");
    const unanswered = requests.filter((r) => !responses.has(r.id));
    if (unanswered.length) failures.push(`shot ${name}: ${requests.length} tools/call requests, ${requests.length - unanswered.length} responses`);
  }
  const seqs = new Map(Object.entries(shots).map(([name, shot]) => [name, new Set(shot.trace.map((r) => r.seq))]));
  for (const [cut, timeline] of Object.entries(timelines)) {
    for (const scene of timeline.scenes) {
      for (const ref of scene.beats.flatMap(refsOf)) {
        try {
          findMessage(shots[ref.shot]?.trace ?? [], ref);
        } catch (error) {
          failures.push(`${cut} ${scene.id}: ${error.message}`);
        }
      }
    }
    for (const audit of audits[cut] ?? []) {
      const known = timeline.scenes.find((scene) => scene.id === audit.scene)?.shots ?? [];
      for (const drawn of audit.drawn ?? []) {
        const seq = Number(drawn.seq);
        if (!drawn.seq || !known.some((shot) => seqs.get(shot)?.has(seq))) {
          failures.push(`${cut} ${audit.scene} frame ${audit.frame}: ${drawn.element} has no trace line (seq ${drawn.seq ?? "none"})`);
        }
      }
    }
  }
  return [...new Set(failures)];
}

// 8. Claims.
export function checkAllClaims({ claims, readText, facts, timelineDoc }) {
  const captions = timelineDoc.scenes.flatMap((scene) => scene.captions ?? []).map((caption) => caption.text);
  const structuralTexts = new Set(timelineDoc.scenes.flatMap((scene) =>
    scene.id === "S01b" ? (scene.captions ?? []).map((caption) => caption.text) : scene.card ? [scene.title] : []));
  const failures = claims.flatMap((claim) => claim.kind === "structure" &&
    (claim.evidence?.length || !structuralTexts.has(claim.text))
    ? [`Claim ${claim.id} is not an allowed structure claim`] : []);
  return [...failures, ...checkClaims(claims.filter((claim) => claim.kind !== "structure"),
    { readText, facts, captions: [...new Set(captions)].filter((text) => !claims.some((claim) => claim.kind === "structure" && claim.text === text)) })];
}

/** The bed of a scene's chapter: an `insert` bed, which the script puts under one scene, is not one. */
const bedOf = (audio) => [audio].flat().find((part) => part?.bed && !part.insert)?.bed;
const hasSting = (audio) => Array.isArray(audio)
  ? audio.some((part) => part.bed === "sting") : audio?.bed === "sting";

/** Checks chapter boundaries and their four public title lists. */
export function checkChapters(timeline, { indicatorTitles = [], overviewTitles = [] } = {}) {
  const failures = [];
  const scenes = timeline.scenes;
  const cards = scenes.filter((scene) => scene.card);
  const titles = cards.map((scene) => scene.title);
  if (cards.length !== 6 || cards.some((scene, index) => scene.chapter !== index + 1 || scene.layout !== "chapter")) {
    failures.push("chapters 1-6 must each start with a chapter card");
  }
  for (const chapter of [1, 2, 3, 4, 5, 6]) {
    const first = scenes.find((scene) => scene.chapter === chapter);
    if (!first?.card) failures.push(`chapter ${chapter} does not start with a card`);
  }
  for (const [name, actual] of [["indicator", indicatorTitles], ["overview", overviewTitles],
    ["YouTube chapters", chapters(timeline).filter((entry) => entry.title !== "Intro" && entry.title !== "Get started").map((entry) => entry.title)]]) {
    if (JSON.stringify(actual) !== JSON.stringify(titles)) failures.push(`${name} titles differ from card titles`);
  }
  for (const card of cards) if (!hasSting(card.audio)) failures.push(`${card.id}: chapter card has no sting`);
  let previousBed;
  let cardSinceBed = false;
  for (const scene of scenes) {
    if (scene.card) cardSinceBed = true;
    const bed = bedOf(scene.audio);
    if (bed && previousBed && bed !== previousBed && !cardSinceBed) failures.push(`${scene.id}: bed changed outside a card`);
    if (bed && bed !== "sting") { previousBed = bed; cardSinceBed = false; }
  }
  return failures;
}

/** A split scene has both right-column slots for every frame after its entrance. */
export function checkRightColumn(timeline) {
  const failures = [];
  for (const scene of timeline.scenes.filter((item) => item.layout === "split")) {
    const slotOf = (beat) => beat.slot ?? (PANEL_COMPONENTS.has(beat.do) ? "panel" : beat.do);
    // The entrance takes 40 frames, and as much longer as the scene's pace stretches it.
    for (let frame = Math.round(40 * (scene.pace ?? 1)); frame < scene.frames; frame += 1) {
      const slots = visibleBeats(scene.beats, frame, slotOf);
      if (!slots.has("rail") || !slots.has("panel")) {
        failures.push(`${scene.id} frame ${frame}: split right column lacks ${["rail", "panel"].filter((slot) => !slots.has(slot)).join(" and ")}`);
        break;
      }
    }
  }
  return failures;
}

/** Sources are caption, card, thumbnail and generated YouTube text, each with a name. */
export function checkCredit(sources) {
  const failures = [];
  const pattern = /\b(?:AI|agent)\b[^.]*\b(?:wrote|written|made|fixed|composed)\b|\bby AI\b/i;
  for (const { name, text } of sources) {
    for (const sentence of String(text).split(/(?<=[.!?])\s+|\n+/)) {
      if (pattern.test(sentence) && !/c64bridge/i.test(sentence)) failures.push(`${name}: AI credit omits c64bridge: ${sentence}`);
    }
  }
  return failures;
}

export function checkLandingPage({ descriptions, endCards }) {
  const landing = "https://chrisgleissner.github.io/c64bridge";
  const failures = [];
  if (descriptions.length !== 2) failures.push("both descriptions are required");
  if (endCards.length !== 2) failures.push("both end cards are required");
  return [...failures, ...[...descriptions, ...endCards].flatMap(({ name, text }) => {
    const first = String(text).match(/https?:\/\/[^\s<>)]+|(?:chrisgleissner\.github\.io|github\.com)\/[^\s<>)]+/i)?.[0]?.replace(/[.,]$/, "");
    return first === landing || first === landing.slice(8) ? [] : [`${name}: first URL must be ${landing}`];
  })];
}

export function checkTone(sources) {
  const banned = /\b(?:powerful|amazing|seamless|easy|simply|just|best|revolutionary|incredible|effortless)\b|!/i;
  return sources.flatMap(({ name, text }) => banned.test(text) ? [`${name}: forbidden tone`] : []);
}

function scriptTexts(timeline) {
  const credit = [];
  const tone = [];
  for (const scene of timeline.scenes) {
    for (const caption of scene.captions ?? []) {
      const source = { name: `${scene.id} caption`, text: caption.text };
      credit.push(source);
      tone.push(source);
    }
    if (scene.card) {
      const source = { name: `${scene.id} card title`, text: scene.title };
      credit.push(source);
      tone.push(source);
    }
    for (const beat of scene.beats ?? []) {
      if (!scene.card && !PANEL_COMPONENTS.has(beat.do)) continue;
      const pieces = [beat.text, beat.name, beat.title, ...(beat.items ?? []),
        ...(beat.lines ?? []).map((line) => line.text), ...(beat.steps ?? []).map((step) => step.text)]
        .filter((piece) => typeof piece === "string");
      const source = { name: `${scene.id} ${beat.do}`, text: pieces.join(" ") };
      if (scene.card) credit.push(source);
      tone.push(source);
    }
  }
  return { credit, tone };
}

/** S2 registration. The caller supplies rendered text and titles when they are available. */
export function round2Checks({ timeline, indicatorTitles, overviewTitles, texts = [], descriptions = [], endCards = [], toolNames, toolOps, recordedFormats, viewFormats }) {
  const script = scriptTexts(timeline);
  return [
    { id: 16, name: "chapters", run: () => checkChapters(timeline, { indicatorTitles, overviewTitles }) },
    { id: 17, name: "right column", run: () => checkRightColumn(timeline) },
    { id: 18, name: "AI credit", run: () => checkCredit([...script.credit, ...texts]) },
    { id: 19, name: "tool coverage", run: () => checkTour({ timeline, toolOps }) },
    { id: 20, name: "formats", run: () => checkFormats(recordedFormats, viewFormats) },
    { id: 21, name: "landing page", run: () => checkLandingPage({ descriptions, endCards }) },
    { id: 22, name: "tone", run: () => checkTone([...script.tone, ...texts]) },
    { id: 23, name: "architecture", run: () => checkArchitecture({ toolNames }) },
  ];
}

// 9 and 10. Text fit and safe areas, from the page audit.
const perAudit = (audits, kind, describe) => {
  const found = new Map();
  for (const [cut, list] of Object.entries(audits)) {
    for (const audit of list) {
      for (const entry of audit[kind] ?? []) {
        const key = `${cut} ${audit.scene} ${entry.element}`;
        if (!found.has(key)) found.set(key, `${cut} ${audit.scene} frame ${audit.frame}: ${describe(entry)}`);
      }
    }
  }
  if (!Object.values(audits).some((list) => list.length)) return ["no frame was audited"];
  return [...found.values()];
};

export const checkFit = (audits) => perAudit(audits, "fit", (e) => `${e.element} does not fit (${e.scroll} in ${e.client})`);
export const checkSafe = (audits) => perAudit(audits, "unsafe", (e) => `${e.element} lies outside its zones (${e.rect})`);
export const checkOverlap = (audits) => perAudit(audits, "overlap", (e) => `${e.element}`);

// 11. Contrast.
const parseColour = (css) => {
  const found = /rgba?\(([^)]+)\)/.exec(css) ?? /color\(srgb ([^)]+)\)/.exec(css);
  if (!found) throw new Error(`unknown colour ${css}`);
  const parts = found[1].split(/[\s,/]+/).filter(Boolean).map(Number);
  const scale = css.startsWith("color(") ? 255 : 1;
  return { rgb: parts.slice(0, 3).map((v) => v * scale), alpha: parts[3] ?? 1 };
};
const luminance = (rgb) => {
  const [r, g, b] = rgb.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** The lowest contrast of text on a translucent plate, over a black and over a white picture behind it. */
export function contrast(text, plate) {
  const fg = parseColour(text);
  const bg = parseColour(plate);
  return Math.min(...[0, 255].map((behind) => {
    const under = bg.rgb.map((v) => v * bg.alpha + behind * (1 - bg.alpha));
    const over = fg.rgb.map((v, i) => v * fg.alpha + under[i] * (1 - fg.alpha));
    const [a, b] = [luminance(over), luminance(under)].sort((x, y) => y - x);
    return (a + 0.05) / (b + 0.05);
  }));
}

export function checkContrast(audits) {
  const pairs = new Map();
  for (const [cut, list] of Object.entries(audits)) {
    for (const audit of list) for (const caption of audit.captions) pairs.set(`${cut} ${caption.color} on ${caption.background}`, caption);
  }
  if (!pairs.size) return ["no caption was audited"];
  return [...pairs].map(([key, caption]) => ({ key, ratio: contrast(caption.color, caption.background) }))
    .filter(({ ratio }) => !(ratio >= 7)).map(({ key, ratio }) => `${key}: contrast ${ratio.toFixed(2)}:1, at least 7:1 required`);
}

// 12. Privacy.
/** Accounts of CI machines whose name is an ordinary word; their home directories are still searched for. */
const GENERIC_USERS = new Set(["root", "runner"]);

export function privacyNeedles({ home, user }) {
  const needles = ["/home/", "/Users/", "youtube.com/@", "youtube.com/channel"].map((text) => ({ text, pattern: new RegExp(text.replace(/[.]/g, "\\.")) }));
  if (home && home !== "/") needles.push({ text: "the home directory", pattern: new RegExp(`${escape(home)}(?![A-Za-z0-9_])`) });
  // The user name as a word of its own: it may be part of a longer public name, such as the repository owner.
  if (user && !GENERIC_USERS.has(user)) needles.push({ text: "the user name", pattern: new RegExp(`(?<![A-Za-z0-9])${escape(user)}(?![A-Za-z0-9])`) });
  return needles;
}
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The hex strings of the monitor traffic in a trace, as text, so that paths inside them are found. */
export function decodedHex(traceText) {
  return traceText.split("\n").filter((line) => line.includes('"hex"')).map((line) => {
    const { hex } = JSON.parse(line);
    return Buffer.from(typeof hex === "string" ? hex : (hex?.elided?.head ?? ""), "hex").toString("latin1");
  }).join("\n");
}

/** sources: [{ name, text }] */
export function checkPrivacy(sources, needles) {
  const failures = [];
  for (const { name, text } of sources) {
    for (const needle of needles) if (needle.pattern.test(text)) failures.push(`${name} contains ${needle.text}`);
  }
  return failures;
}

export function filesBelow(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? filesBelow(file) : [file];
  });
}

// 13. ROMs.
/** recorded: { "basic.rom": sha256, ... } from preflight; pinned: the same from Dockerfile.sidwave-render. */
export function checkRoms(recorded, pinned, shots) {
  const failures = Object.keys(pinned).filter((file) => recorded?.[file] !== pinned[file]).map((file) => `${file} does not have the pinned SHA-256`);
  for (const [name, shot] of Object.entries(shots)) {
    if (!(shot.info.frames > 0)) continue;
    const args = shot.trace.find((r) => r.ch === "proc" && r.name === "vice")?.args ?? [];
    for (const [flag, file] of [["-basic", "basic.rom"], ["-kernal", "kernal.rom"], ["-chargen", "chargen.rom"]]) {
      const value = args[args.indexOf(flag) + 1];
      if (!args.includes(flag) || path.basename(value ?? "") !== file) failures.push(`shot ${name}: the VICE command line has no ${flag} <rom directory>/${file}`);
    }
  }
  return failures;
}

// 14. The npm package.
export function packedFiles(repoRoot) {
  const [report] = JSON.parse(run("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: repoRoot }).stdout);
  return report.files.map((file) => file.path);
}

export function checkPackageFiles(files) {
  if (!files.length) return ["npm pack lists no file"];
  return files.filter((file) => file.startsWith("video/")).map((file) => `the npm package contains ${file}`);
}

/** Runs [{ id, name, run }] and returns [{ id, name, passed, failures }]; a check that throws has failed. */
export async function runChecks(checks) {
  const results = [];
  for (const { id, name, run: check } of checks) {
    let failures;
    try {
      failures = await check();
    } catch (error) {
      failures = [`the check did not run: ${error.message}`];
    }
    results.push({ id, name, passed: failures.length === 0, failures });
  }
  return results;
}
