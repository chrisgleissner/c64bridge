// The pilot of c64_program run_and_check: expressions over the memory of a program, rules for every frame, and a game that
// is played with them. The bee of test/fixtures/pilot/bee.asm flies in a model of the C64.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import { joinRanges, parseExpression } from "../src/testing/review/expression.js";
import { parsePilot, Pilot, Watch } from "../src/testing/review/pilot.js";
import { runForReview } from "../src/testing/review/runVice.js";
import { parseScript, ScriptPlayer } from "../src/testing/review/script.js";
import { ScenarioValidationError } from "../src/testing/scenario.js";
import { reviewMonitor } from "./helpers/reviewMonitor.mjs";

const SYMBOLS = new Map([["beex", 0x10], ["waspx", 0x11], ["state", 0x12], ["score", 0x20], ["table", 0x30], ["speed", 5], ["game.lives", 0x40]]);
/** A machine whose memory has `bytes` at their addresses. */
const machine = (bytes = {}, frame = 0) => ({ frame, byte: (address) => bytes[address] ?? 0 });
const value = (source, bytes, frame) => parseExpression(source, SYMBOLS, "$").value(machine(bytes, frame));

test("an expression reads labels, words and arrays, and calculates with the precedence of a checkpoint condition", () => {
  const bytes = { 0x10: 40, 0x11: 60, 0x12: 1, 0x20: 0x10, 0x21: 2, 0x32: 7, 0x33: 1, 0x40: 3, 0xd010: 5, 0x05: 99 };
  for (const [source, expected] of [
    ["beex", 40], ["beex - waspx", -20], ["abs(waspx-beex) < 20 && state == 1", 0], ["abs(beex-waspx) <= 20 && state == 1", 1],
    ["word(score)", 0x210], ["word(score+1)", 2], ["byte(score+1)", 2], ["table[2]", 7], ["table[state+1]", 7], ["word(table[state*2])", 0x107],
    ["@$d010", 5], ["@(score+1)", 2], ["@beex", 40], ["#speed", 5], ["speed", 99], ["game.lives", 3],
    ["1 + 2 * 3", 7], ["(1 + 2) * 3", 9], ["7 / 2", 3], ["7 % 4", 3], ["%101", 5], ["7 & %11", 3], ["beex %3", 1], ["$1f + 0x01", 32], ["-beex + 50", 10], ["!state", 0], ["!0", 1],
    ["1 | 2 == 3", 1], ["1 == 1 || 0 == 1", 1], ["0 && 1 || 1", 1], ["5 != 5", 0], ["5 >= 5", 1], ["6 > 7", 0], ["1 / 0", 0], ["1 % 0", 0], ["frame % 20 < 5", 1],
  ]) assert.equal(value(source, bytes, 43), expected, source);
});

test("the words of an expression come before labels with the same name, and @ reads the label", () => {
  const symbols = new Map([["frame", 0x50], ["word", 0x51], ["abs", 0x52], ["score", 0x20]]);
  const read = (source) => parseExpression(source, symbols, "$");
  const now = machine({ 0x50: 7, 0x51: 8, 0x20: 1, 0x21: 1 }, 430);
  assert.deepEqual(["frame > 400", "frame", "@frame", "word(score)", "word", "abs(0-3)"].map((source) => read(source).value(now)), [1, 430, 7, 257, 8, 3]);
  assert.equal(read("frame > 400").besideLabel, true);
  assert.equal(read("@frame > 4").besideLabel, undefined);
  assert.equal(parseExpression("frame > 400", SYMBOLS, "$").besideLabel, undefined);
});

test("an expression names what it cannot read, with its place", () => {
  const refused = (source, message) => assert.throws(() => parseExpression(source, SYMBOLS, "$.pilot[2].if"), (error) => error instanceof ScenarioValidationError && error.path === "$.pilot[2].if" && message.test(error.message), source);
  refused("beeX < 3", /"beeX" is no label/);
  refused("beex <", /ends where a value/);
  refused("beex = 3", /"=" is not understood/);
  refused("(beex", /"\)" is missing/);
  refused("beex 3", /"3" is not expected/);
  refused("table[1", /"\]" is missing/);
  refused("sin(beex)", /"sin\(" is no function/);
  refused("< 3", /a value is expected before "<"/);
  refused("%", /binary digits/);
  refused("@", /an address is missing/);
  refused("@(beex-20)", /no address/);
  refused("1".repeat(401), /longer than/);
});

test("the memory of all rules is read in few ranges", () => {
  const ranges = (source) => parseExpression(source, SYMBOLS, "$").reads;
  assert.deepEqual(ranges("beex + word(score)"), [{ from: 0x10, to: 0x10 }, { from: 0x20, to: 0x21 }]);
  assert.deepEqual(ranges("table[state]"), [{ from: 0x30, to: 0x12f }, { from: 0x12, to: 0x12 }].sort((a, b) => ranges("table[state]")[0].from === a.from ? -1 : 1));
  assert.deepEqual(ranges("@$ffff[1]"), [{ from: 0xffff, to: 0xffff }]);
  assert.equal(value("@$ffff[1]"), 0);
  assert.deepEqual(joinRanges([{ from: 0x400, to: 0x410 }, { from: 0x10, to: 0x20 }, { from: 0x22, to: 0x23 }, { from: 0x12, to: 0x13 }]), [{ from: 0x10, to: 0x23 }, { from: 0x400, to: 0x410 }]);
});

const pilot = (rules) => new Pilot(parsePilot(rules, SYMBOLS));

test("the first rule that holds decides for each joystick port, and only changes are sent", () => {
  const player = pilot([{ if: "beex < 10", joy2: "right" }, { if: "beex < 20", joy2: "left", joy1: "fire" }, { if: "beex == 30", joy2: ["up", "fire"] }]);
  const joy = (beex, steering = true) => player.frame(machine({ 0x10: beex }), steering).joy;
  assert.deepEqual(joy(5, false), []);
  assert.deepEqual(joy(5), [{ port: 2, mask: 0xf7 }, { port: 1, mask: 0xef }]);
  assert.deepEqual(joy(6), []);
  assert.deepEqual(joy(15), [{ port: 2, mask: 0xfb }]);
  assert.deepEqual(joy(25), [{ port: 2, mask: 0xff }, { port: 1, mask: 0xff }]);
  assert.deepEqual(joy(30), [{ port: 2, mask: 0xee }]);
  assert.equal(player.summary(), "Pilot, frames or times that each rule was used: 2, 3, 1.");
});

test("a rule without an action releases the joysticks in its case", () => {
  const player = pilot([{ if: "beex == 10" }, { if: "beex < 20", joy2: "right" }, { joy1: "up" }]);
  const joy = (beex) => player.frame(machine({ 0x10: beex }), true).joy;
  assert.deepEqual(joy(5), [{ port: 2, mask: 0xf7 }, { port: 1, mask: 0xfe }]);
  assert.deepEqual(joy(10), [{ port: 2, mask: 0xff }, { port: 1, mask: 0xff }]);
  assert.deepEqual(joy(12), [{ port: 2, mask: 0xf7 }, { port: 1, mask: 0xfe }]);
  assert.equal(player.summary(), "Pilot, frames or times that each rule was used: 1, 2, 2.");
});

test("keys, pictures, writes and the end follow a condition that becomes true", () => {
  const player = pilot([
    { if: "state == 1", key: " " }, { if: "state == 1", shot: "level 1" }, { if: "state == 1", set: { "game.lives": 1, score: 1000, table: [1, "$02"] } }, { set: { state: 0 } },
    { if: "state == 9", end: true }, { if: "state == 8", shot: "boss" }, { if: `state == 7 ${"&& state == 7 ".repeat(6)}`, joy2: "up" },
  ]);
  const turn = (state, steering = true) => player.frame(machine({ 0x12: state }), steering);
  assert.deepEqual(turn(0), { joy: [], keys: [], shots: [], stores: [{ address: 0x12, bytes: [0] }], end: false });
  assert.deepEqual(turn(1), { joy: [], keys: [" "], shots: ["level 1"], stores: [{ address: 0x40, bytes: [1] }, { address: 0x20, bytes: [0xe8, 3] }, { address: 0x30, bytes: [1, 2] }], end: false });
  assert.deepEqual(turn(1), { joy: [], keys: [], shots: [], stores: [], end: false });
  turn(0);
  // A picture is taken once, a key is typed each time, but not while the script plays.
  assert.deepEqual([turn(1).keys, turn(0).keys, turn(1, false).keys], [[" "], [], []]);
  assert.match(player.summary(), /: 2, 3, 3, 1, 0, 0, 0; never: 5 \(end\), 6 \(shot boss\), 7\.$/);
  assert.equal(turn(9).end, true);
});

test("a rule names its mistake", () => {
  const refused = (rule, message) => assert.throws(() => pilot([{ joy2: "up" }, rule]), message);
  refused({}, /pilot\[1\]: needs `if` or something to do/);
  refused({ joy2: "jump" }, /pilot\[1\]\.joy2/);
  refused({ if: "nolabel", joy2: "up" }, /pilot\[1\]\.if.*"nolabel"/);
  refused({ set: { nolabel: 1 } }, /nolabel/);
  refused({ set: { state: 70000 } }, /does not fit/);
  refused({ set: { state: [256] } }, /does not fit/);
  refused({ set: { state: "beex" } }, /not a place in memory/);
  refused({ set: { state: true } }, /number or a list/);
  refused({ set: { $FFFF: 1000 } }, /past \$FFFF/);
});

test("watched values show their end and their range", () => {
  const watch = new Watch(["word(score)", "state"].map((source) => parseExpression(source, SYMBOLS, "$")));
  assert.equal(watch.summary(), "word(score) not seen, state not seen");
  for (const score of [0, 30, 20]) watch.frame(machine({ 0x20: score, 0x12: 2 }));
  assert.equal(watch.summary(), "word(score) 20 (0 to 30), state 2");
});

const BEE = fs.readFileSync(new URL("./fixtures/pilot/bee.asm", import.meta.url), "utf8").replace(/^\*=\$0801[^]*?(?=\*=\$0810)/m, "");
const TO_FLOWER = [
  { if: "beex < flowerx - 2 && beey < flowery - 2", joy2: "right down" }, { if: "beex < flowerx - 2 && beey > flowery + 2", joy2: "right up" },
  { if: "beex > flowerx + 2 && beey < flowery - 2", joy2: "left down" }, { if: "beex > flowerx + 2 && beey > flowery + 2", joy2: "left up" },
  { if: "beex < flowerx - 2", joy2: "right" }, { if: "beex > flowerx + 2", joy2: "left" }, { if: "beey < flowery - 2", joy2: "down" }, { if: "beey > flowery + 2", joy2: "up" },
];

/** Plays the bee's game with rules. */
async function play(rules, { frames = 200, script = [], source = BEE, watch = [], ...options } = {}) {
  const monitor = reviewMonitor(source, options);
  const { prg, symbols } = monitor.machine;
  const player = new ScriptPlayer(parseScript(script, symbols), 50);
  const pilot = new Pilot(parsePilot(rules, symbols));
  const watched = new Watch(watch.map((expression) => parseExpression(expression, symbols, "$")));
  const result = await runForReview(monitor, { prg, frames, player, pilot, onFrame: (frame, byte) => watched.frame({ frame, byte }), bootToBasic: async () => ({ promptOk: true }), symbols: new Map() });
  return { result, pilot, player, monitor, watched: watched.summary(), byte: (label) => monitor.machine.read().ram[symbols.get(label)] };
}

test("[A:TOOL-107] a pilot plays a game: it flies to the flowers, takes pictures of moments and ends the run", async () => {
  const { result, watched, monitor } = await play([
    { if: "state == 0 && frame > 3", joy2: "fire" }, ...TO_FLOWER,
    { if: "word(score) >= 20", shot: "20 points" }, { if: "word(score) >= 30", end: true },
  ], { frames: 500, watch: ["word(score)", "state"] });
  assert.equal(result.replay.gap, false);
  assert.match(watched, /^word\(score\) 30 \(0 to 30\), state 1 \(0 to 1\)$/);
  assert.ok(result.replay.completed < 400, `${result.replay.completed} frames`);
  assert.deepEqual(result.pictures.map(({ label }) => label), ["start", "20 points", "end"]);
  assert.equal(monitor.values.get("JoyPort2Device"), 1);
});

test("a rule writes memory while the machine stands still, and the replay knows it", async () => {
  const { result, byte, watched } = await play([{ if: "state == 0 && frame > 3", joy2: "fire" }, { if: "state == 1", set: { lives: 1, waspx: 140, waspy: 150 } }, { if: "state == 3", end: true }], { watch: ["lives", "state"] });
  assert.equal(byte("state"), 3);
  assert.equal(watched, "lives 0 (0 to 1), state 3 (0 to 3)");
  assert.equal(result.replay.gap, false);
});

test("the script plays first, then the pilot; keys go into the buffer of the KERNAL", async () => {
  const { monitor, result } = await play([{ joy2: "up" }, { if: "state == 1", key: "a" }], { frames: 60, script: [{ at: 10, joy2: "fire", hold: 5 }] });
  const joystick = monitor.log.filter((line) => line.startsWith("joy2"));
  assert.match(joystick[0], /^joy2 ef at 1[0-2]$/);
  assert.match(joystick[1], /^joy2 ff at 1[5-8]$/);
  assert.match(joystick[2], /^joy2 fe at 1[5-9]$/);
  assert.ok(monitor.log.includes("write 277 41") && monitor.log.includes("write c6 01"), monitor.log.join("\n"));
  assert.deepEqual(result.inputs.map(({ label }) => label), ["fire"]);
});

test("a frame that VICE has run before the answer came is read again, without a gap", async () => {
  const { result } = await play(TO_FLOWER, { frames: 80, late: (batch) => batch % 7 === 6 });
  assert.equal(result.replay.gap, false);
  assert.ok(result.replay.completed >= 80 && result.replay.completed <= 84, `${result.replay.completed} frames`);
});

test("a CPU that halts ends the run of a pilot, and a long run keeps its history", async () => {
  const jam = "*=$c000\n sei\n ldx #1\nl: ldy #0\nm: dey\n bne m\n dec $02\n bne m\n dex\n bne l\n !byte $02";
  const { result } = await play([{ if: "frame == 2", joy2: "up" }], { source: jam, frames: 60 });
  assert.equal(result.replay.end?.kind, "jam");
  const long = await play([{ if: "state > 0", joy2: "up" }], { frames: 90 });
  assert.equal(long.result.replay.gap, false);
});
