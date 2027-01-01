// The history of a run without its waiting: what the diagnosis of run_and_check gets to see of a game that waits most of the time.
import test from "#test/runner";
import assert from "#test/assert";
import { BusyLog } from "../src/testing/review/busyLog.js";
import { ScriptPlayer } from "../src/testing/review/script.js";
import { DIAGNOSED_BUSY, MOST_BUSY, runForReview } from "../src/testing/review/runVice.js";
import { judge } from "../src/tools/programReview.js";
import { parseCpuHistory } from "../src/vice/viceClient.js";
import { readSkillResource } from "../src/mcp/skills.js";
import { knowledgeTest } from "./helpers/knowledge.mjs";
import { METADATA, historyFrame, reviewMonitor } from "./helpers/reviewMonitor.mjs";

const STRIDE = 48;
/** An answer of VICE with an instruction at each address, and the answer after its waiting was taken out. `answers`: the addresses of each answer; `waits`: the addresses of the wait, whose first one starts a pass. */
function busy(answers, waits, size = 1_000) {
  const pieces = [];
  const log = new BusyLog(size, (answer) => pieces.push(answer));
  let cycle = 0n;
  let known;
  for (const addresses of answers) {
    const frame = historyFrame(addresses.map((pc) => ({ pc, a: 0, x: 0, y: 0, sp: 0xff, flags: 0, cycle: cycle += 3n, bytes: [0xea, 0, 0] })));
    addresses.forEach((pc, index) => {
      if (known !== undefined) log.finished(waits.includes(known) && waits.includes(pc), known === waits[0]);
      log.add(frame, 16 + index * STRIDE, STRIDE);
      known = pc;
    });
    log.keep();
    frame.fill(0xff); // the client may use its memory again
  }
  return [...pieces, log.take()].map((answer) => parseCpuHistory(answer, METADATA).map(({ pc }) => pc));
}

const WAIT = [0x2000, 0x2003];
const passes = (count) => Array.from({ length: count }, () => WAIT).flat();

test("of a wait its first and its last pass stay, and everything else in its order", () => {
  const [pcs] = busy([[0x1000, 0x1001, ...passes(50), 0x3000, ...passes(2), 0x1000]], WAIT);
  // The last instruction is not finished, so it is not there yet.
  assert.deepEqual(pcs, [0x1000, 0x1001, ...WAIT, ...WAIT, 0x3000, ...WAIT, ...WAIT]);
});

test("a wait that goes on in the next answer of VICE, at any place of it, gives whole items", () => {
  for (let cut = 1; cut < 12; cut += 1) {
    const all = [0x1000, ...passes(5), 0x3000, 0x3001];
    const [pcs] = busy([all.slice(0, cut), all.slice(cut)], WAIT);
    assert.deepEqual(pcs.filter((pc) => !WAIT.includes(pc)), [0x1000, 0x3000], `cut at ${cut}`);
    assert.equal(pcs[1], WAIT[0], `cut at ${cut}`);
  }
});

test("a full piece is handed over, and the next one starts empty", () => {
  const pieces = busy([Array.from({ length: 25 }, (_, index) => 0x1000 + index)], WAIT, 10);
  assert.deepEqual(pieces.map((pcs) => pcs.length), [10, 10, 4]);
  assert.equal(pieces[1][0], 0x100a);
});

/** A main loop once per frame, in which every 40th frame calls `routine`; the rest of the frame is a wait. */
const GAME = (routine) => `* = $c000
start: ldx #0
main: lda $d012
 cmp #200
 bne main
next: lda $d012
 cmp #200
 beq next
 inc $0400
 inc count
 lda count
 cmp #40
 bne main
 lda #0
 sta count
 jsr rare
 jmp main
rare: ${routine}
count: .byte 0
table: .fill 64, 0
level: .fill 64, 1`;

async function checked(source, frames) {
  const monitor = reviewMonitor(source);
  const { prg, symbols } = monitor.machine;
  const player = new ScriptPlayer([], 50);
  const names = new Map([...symbols].map(([label, address]) => [address, label]));
  const result = await runForReview(monitor, { prg, frames, player, bootToBasic: async () => ({ promptOk: true }), symbols: names });
  return judge(result, player, names, new Map(), frames);
}

knowledgeTest(["TOOL-111"], "a fault in a routine that runs in one frame of 40 is named although the last frames only wait", async () => {
  const { text } = readSkillResource("c64://skills/memory-debug");
  assert.ok(text.includes(`in up to ${MOST_BUSY + 1} parts of ${DIAGNOSED_BUSY} instructions`));
  const bad = await checked(GAME("ldy #80\nfill: lda #7\n sta table,y\n dey\n bpl fill\n rts"), 70);
  assert.ok(bad.seen.some((text) => /STA table,Y at fill\+2 .* writes up to table\+80, but level/.test(text)), JSON.stringify(bad.seen));
  const good = await checked(GAME("ldy #63\nfill: lda #7\n sta table,y\n dey\n bpl fill\n rts"), 70);
  assert.deepEqual([good.faults, good.seen], [[], []]);
});
