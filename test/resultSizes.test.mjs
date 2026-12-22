// Upper limits in bytes for the text of frequent results with fixed inputs, so that padding and repetition do not return.
import test from "#test/runner";
import assert from "#test/assert";
import { resultText } from "../src/mcp/resultText.js";
import { memoryOperationHandlers as groupedMemoryHandlers } from "../src/tools/memory.js";
import { missingFacts } from "./helpers/wireText.mjs";

const PROGRAM = Uint8Array.from("78A9128D1403A9088D1503A97F8D0DDCA9018D1AD0A9648D12D0AD11D0297F8D11D058EE50084C2F08EE4F08EE20D0204608CE20D0A9FF8D19D04C31EAA214CAD0FD60".match(/../g), (byte) => Number.parseInt(byte, 16));
const row = (text) => text.padEnd(40);
const SCREEN = Array.from({ length: 25 }, (_, index) => row({ 1: "    **** COMMODORE 64 BASIC V2 ****", 3: " 64K RAM SYSTEM  38911 BASIC BYTES FREE", 5: "READY." }[index] ?? "")).join("\n");
const ctx = {
  client: {
    readMemoryRaw: async (_address, length) => PROGRAM.slice(0, length),
    readScreenDetailed: async () => ({ text: SCREEN, baseAddress: 0x0400, charset: "upper" }),
  },
  logger: { debug() {}, info() {}, warn() {}, error() {} },
};
const bytes = (text) => Buffer.byteLength(text);

test("disassemble takes at most 25 bytes per instruction and states address, bytes and operand", async () => {
  const result = await groupedMemoryHandlers.disassemble({ op: "disassemble", address: "$0810", instructionCount: 24 }, ctx);
  const text = resultText(result);
  const { lines } = result.structuredContent.data;
  assert.equal(lines.length, 24);
  assert.ok(bytes(text) <= 25 * 24, `${bytes(text)} bytes`);
  assert.equal(text.split("\n")[2], "0811 A912 LDA #$12");
  assert.deepEqual(missingFacts(lines.map(({ address, mnemonic, operand }) => ({ address, mnemonic, operand })), text), []);
});

test("read_screen states the used rows with their numbers, without blank rows and trailing blanks", async () => {
  const text = resultText(await groupedMemoryHandlers.read_screen({ op: "read_screen" }, ctx));
  assert.ok(bytes(text) <= 220, `${bytes(text)} bytes`);
  assert.match(text, /^1\| {4}\*{4} COMMODORE 64 BASIC V2 \*{4}\n3\| 64K RAM SYSTEM {2}38911 BASIC BYTES FREE\n5\|READY\.\n/m);
  assert.match(text, /screenBase: \$0400/);
  const blank = { ...ctx, client: { readScreenDetailed: async () => ({ text: Array(25).fill(row("")).join("\n"), baseAddress: 0x0400, charset: "upper" }) } };
  assert.match(resultText(await groupedMemoryHandlers.read_screen({ op: "read_screen" }, blank)), /^screen: blank\n/);
});
