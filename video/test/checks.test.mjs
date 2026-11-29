// Every acceptance check of DESIGN.md section 11 passes on a good input and fails on a deliberately broken one.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeWav } from "../../examples/sidwave-showcase/lib/audio.mjs";
import * as checks from "../lib/checks.mjs";

const noFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0 ? false : "ffmpeg is not installed";
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-video-checks-"));
test.after(() => fs.rmSync(directory, { recursive: true, force: true }));

function media(name, video, audio, seconds) {
  const file = path.join(directory, name);
  const result = spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", video, "-f", "lavfi", "-i", audio,
    "-t", String(seconds), "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", file], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return file;
}
const testPicture = "testsrc2=size=192x108:rate=50";
const tone = (level) => `sine=frequency=440:sample_rate=48000,volume=${level}dB`;

test("check 1: resolution, rate and duration", { skip: noFfmpeg }, () => {
  const expected = { width: 192, height: 108, frames: 200 };
  const good = media("video-good.mp4", testPicture, tone(0), 4);
  assert.deepEqual(checks.checkVideo("full", checks.probeVideo(good), expected), []);
  const bad = media("video-bad.mp4", "testsrc2=size=160x90:rate=25", tone(0), 3.9);
  const failures = checks.checkVideo("full", checks.probeVideo(bad), expected).join("\n");
  assert.match(failures, /160 x 90/);
  assert.match(failures, /frame rate 25\/1/);
  assert.match(failures, /duration/);
  assert.equal(checks.checkVideo("short", undefined).length, 1);
});

test("check 2: loudness, true peak and silences", { skip: noFfmpeg }, () => {
  // sine has an amplitude of 1/8; +7.8 dB of it measures about -14 LUFS in two identical channels.
  const loud = media("loud.mp4", testPicture, `${tone(7.8)},aformat=channel_layouts=stereo`, 4);
  const measured = checks.measureAudio(loud);
  assert.deepEqual(checks.checkLoudness("full", measured), [], JSON.stringify(measured));
  const quiet = media("quiet.mp4", testPicture, "sine=frequency=440:sample_rate=48000,volume=-20dB:enable='lt(t,1)+gt(t,2)',volume=0:enable='between(t,1,2)'", 4);
  const broken = checks.measureAudio(quiet);
  const failures = checks.checkLoudness("full", broken);
  assert.ok(failures.some((f) => /integrated loudness/.test(f)), failures.join("\n"));
  assert.ok(failures.some((f) => /below -50 dBFS/.test(f)), failures.join("\n"));
  assert.ok(!checks.checkLoudness("full", broken, [[1, 2]]).some((f) => /below -50/.test(f)), "a declared silence is accepted");
  assert.match(checks.checkLoudness("full", { lufs: -14, truePeak: 0.3, silences: [] }).join(), /true peak/);
});

test("check 3: black and frozen intervals", { skip: noFfmpeg }, () => {
  const moving = media("moving.mp4", testPicture, tone(0), 5);
  assert.deepEqual(checks.checkBlackFreeze("full", checks.detectBlackAndFreeze(moving)), []);
  const black = media("black.mp4", "color=c=black:size=192x108:rate=50", tone(0), 9);
  const found = checks.detectBlackAndFreeze(black);
  const failures = checks.checkBlackFreeze("full", found).join("\n");
  assert.match(failures, /black from/);
  assert.match(failures, /frozen/);
  assert.ok(!checks.checkBlackFreeze("full", found, [[0, 9]]).some((f) => /frozen/.test(f)), "a static scene may freeze");
});

test("check 4: the first frame is not black and shows the title", { skip: noFfmpeg }, () => {
  const picture = media("first.mp4", testPicture, tone(0), 1);
  const black = media("first-black.mp4", "color=c=0x0b0b12:size=192x108:rate=50", tone(0), 1);
  const title = "c64bridge";
  const audit = { text: "c64bridge\nMake programs" };
  assert.deepEqual(checks.checkFirstFrame("full", { brightShare: checks.firstFrameBrightShare(picture), audit, title }), []);
  assert.match(checks.checkFirstFrame("full", { brightShare: checks.firstFrameBrightShare(black), audit, title }).join(), /black/);
  assert.match(checks.checkFirstFrame("full", { brightShare: 1, audit: { text: "" }, title }).join(), /does not show the title/);
  assert.match(checks.checkFirstFrame("full", { brightShare: 1, audit }).join(), /not a title screen/);
});

test("check 5: determinism", () => {
  assert.deepEqual(checks.checkDeterminism("full", { 0: "a", 777: "b" }, { 777: "b", 0: "a" }), []);
  assert.match(checks.checkDeterminism("full", { 0: "a", 777: "b" }, { 777: "c", 0: "a" }).join(), /frame 777 differs/);
  assert.match(checks.checkDeterminism("full", {}, { 0: "a" }).join(), /frame 0 differs/);
  assert.equal(checks.checkDeterminism("full", {}, {}).length, 1);
});

const response = (call, isError = false, seq = call) => ({ seq, ch: "mcp", kind: "response", id: call, call, isError });
const request = (call, seq = call + 100) => ({ seq, ch: "mcp", kind: "request", id: call, call, method: "tools/call", raw: "{}" });

function goodShots() {
  const shots = Object.fromEntries(Object.entries(checks.SHOT_FRAMES).map(([name, frames]) => [name, { frameFiles: frames, trace: [], info: { frames, marks: {}, transitions: [] } }]));
  shots.bugfix.trace = [response(2, true)];
  shots.game.info.transitions = checks.GAME_STATES.map((state, frame) => ({ state, frame }));
  shots.game.info.audioOffsetSeconds = 5;
  shots.game.sound = { start: 5.01, seconds: 5 + 4300 / 50.1246 };
  shots.debug.info = { frames: 202, marks: { resumed: { first: 2, count: 200 } }, transitions: [], soundSeconds: { running: 1, stopped: 2, resumed: 2.2 } };
  return shots;
}

test("check 6: shots", () => {
  assert.deepEqual(checks.checkShots(goodShots()), []);
  const broken = goodShots();
  broken.hello.frameFiles = 399;
  broken.hello.trace = [response(2, true)];
  broken.game.info.transitions = broken.game.info.transitions.slice(0, 3);
  broken.game.sound.seconds += 0.2;
  broken.debug.info.soundSeconds.stopped = 0.5;
  delete broken.midi;
  const failures = checks.checkShots(broken).join("\n");
  for (const expected of [/shot hello: 400 frames \(399 files\)/, /unexpected error response: hello call 2/, /did not reach boss, bossDies/, /differ by 0\.2/, /not in order/, /midi is not recorded/]) {
    assert.match(failures, expected);
  }
  const late = goodShots();
  late.game.sound.start = 6;
  assert.match(checks.checkShots(late).join(), /differ by Infinity/);
});

test("check 6: the start of the sound is measured from the recording", () => {
  const file = path.join(directory, "sound.wav");
  const samples = new Int16Array(44100 * 2);
  for (let i = 44100; i < samples.length; i += 1) samples[i] = i % 100 < 50 ? 8000 : -8000;
  writeWav(file, { rate: 44100, channels: 1, samples });
  const { start, seconds } = checks.measureSound(file);
  assert.ok(Math.abs(start - 1) < 0.01);
  assert.equal(seconds, 2);
});

test("check 7: trace integrity", () => {
  const shots = { hello: { trace: [request(1), response(1)] } };
  const timeline = { scenes: [{ id: "S04", shots: ["hello"], beats: [{ ref: { shot: "hello", call: 1 } }] }] };
  const audits = [{ scene: "S04", frame: 0, drawn: [{ element: "packet", seq: "101" }] }];
  assert.deepEqual(checks.checkTraces({ full: timeline }, shots, { full: audits }), []);
  const broken = { scenes: [{ id: "S04", shots: ["hello"], beats: [{ ref: { shot: "hello", call: 9 } }] }] };
  const failures = checks.checkTraces({ full: broken }, { hello: { trace: [request(1), response(1), request(2)] } },
    { full: [{ scene: "S04", frame: 5, drawn: [{ element: "packet" }, { element: "bm-row", seq: "999" }] }] }).join("\n");
  for (const expected of [/2 tools\/call requests, 1 responses/, /no hello call 9/, /packet has no trace line \(seq none\)/, /bm-row has no trace line \(seq 999\)/]) {
    assert.match(failures, expected);
  }
});

test("check 8: claims and captions with digits", () => {
  const timelineDoc = { scenes: [{ captions: [{ text: "A C64." }] }] };
  const claims = [{ id: "a", text: "A C64.", evidence: [{ file: "README.md", pattern: "a C64" }] }];
  const run = (change) => checks.checkAllClaims({ claims, readText: () => "This is a C64.", facts: {}, timelineDoc, ...change });
  assert.deepEqual(run(), []);
  assert.match(run({ readText: () => "changed" }).join(), /unsupported evidence/);
  assert.match(run({ claims: [] }).join(), /no matching claim/);
});

const audit = { scene: "S01", frame: 0, fit: [], unsafe: [], captions: [{ text: "x", color: "rgb(242, 242, 245)", background: "rgba(11, 11, 18, 0.85)" }], drawn: [], text: "x" };

test("checks 9 and 10: text fit and safe areas", () => {
  assert.deepEqual(checks.checkFit({ full: [audit] }), []);
  assert.deepEqual(checks.checkSafe({ full: [audit] }), []);
  assert.match(checks.checkFit({ full: [{ ...audit, fit: [{ element: "panel", scroll: [9, 9], client: [5, 5] }] }] }).join(), /does not fit/);
  assert.match(checks.checkSafe({ full: [{ ...audit, unsafe: [{ element: "chip", rect: [0, 0, 1, 1] }] }] }).join(), /outside its zones/);
  assert.equal(checks.checkFit({ full: [] }).length, 1);
  assert.deepEqual(checks.checkOverlap({ full: [audit] }), []);
  assert.match(checks.checkOverlap({ full: [{ ...audit, overlap: [{ element: '"REST API" over tile u64' }] }] }).join(), /REST API/);
});

test("check 11: caption contrast", () => {
  assert.deepEqual(checks.checkContrast({ full: [audit] }), []);
  const grey = { ...audit, captions: [{ text: "x", color: "rgb(154, 154, 174)", background: "rgba(11, 11, 18, 0.85)" }] };
  assert.match(checks.checkContrast({ full: [grey] }).join(), /contrast/);
  const thin = { ...audit, captions: [{ text: "x", color: "rgb(242, 242, 245)", background: "rgba(11, 11, 18, 0.3)" }] };
  assert.match(checks.checkContrast({ full: [thin] }).join(), /contrast/);
  assert.equal(checks.checkContrast({ full: [] }).length, 1);
});

test("check 12: privacy", () => {
  const needles = checks.privacyNeedles({ home: "/srv/people/jane", user: "jane" });
  const clean = [{ name: "a", text: "github.com/janedoe/c64bridge <repo>/video ~/x" }];
  assert.deepEqual(checks.checkPrivacy(clean, needles), []);
  for (const text of ["/home/x", "/Users/x", "youtube.com/@name", "youtube.com/channel/1", "/srv/people/jane/x", "user jane here"]) {
    assert.ok(checks.checkPrivacy([{ name: "b", text }], needles).length, text);
  }
  const hex = Buffer.from("load /home/jane/file").toString("hex");
  const decoded = checks.decodedHex(`${JSON.stringify({ ch: "bm", hex })}\n${JSON.stringify({ ch: "bm", hex: { elided: { head: hex } } })}`);
  assert.equal(checks.checkPrivacy([{ name: "trace", text: decoded }], needles).length > 0, true);
  assert.deepEqual(checks.checkPrivacy([{ name: "ci", text: "the repository root" }], checks.privacyNeedles({ home: "/root", user: "root" })), []);
});

test("check 13: ROMs", () => {
  const pinned = { "basic.rom": "a", "kernal.rom": "b", "chargen.rom": "c" };
  const args = ["x64sc", "-basic", "/r/basic.rom", "-kernal", "/r/kernal.rom", "-chargen", "/r/chargen.rom"];
  const shots = (vice) => ({ hello: { info: { frames: 1 }, trace: [{ ch: "proc", name: "vice", args: vice }] }, "audio-render": { info: { frames: 0 }, trace: [] } });
  assert.deepEqual(checks.checkRoms(pinned, pinned, shots(args)), []);
  assert.match(checks.checkRoms({ ...pinned, "basic.rom": "z" }, pinned, shots(args)).join(), /basic\.rom does not have the pinned/);
  assert.match(checks.checkRoms(pinned, pinned, shots(args.slice(0, 5))).join(), /no -chargen/);
});

test("check 14: the npm package holds nothing below video/", () => {
  assert.deepEqual(checks.checkPackageFiles(["dist/mcp-server.js", "data/video.md"]), []);
  assert.match(checks.checkPackageFiles(["dist/a.js", "video/build.mjs"]).join(), /contains video\/build\.mjs/);
  assert.equal(checks.checkPackageFiles([]).length, 1);
});

test("a check that throws has failed", async () => {
  const [result] = await checks.runChecks([{ id: 1, name: "x", run: () => { throw new Error("boom"); } }]);
  assert.equal(result.passed, false);
  assert.match(result.failures[0], /boom/);
});
