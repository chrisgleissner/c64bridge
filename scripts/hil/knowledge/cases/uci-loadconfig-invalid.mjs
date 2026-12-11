// LOAD_CONFIG with invalid lines (data/ultimate/uci.md, game-development skill; GDEV-133, UCI-194, GDEV-134, MSID-005).
// The effect of a store is the sampler mapping: with `Map Ultimate Audio $DF20-DFFF` = Disabled, 255 reads of $DF21 give
// open-bus values; with Enabled every read gives $10. A program sends LOAD_CONFIG commands one after the other and counts
// after each the reads of $DF21 that are not $10 (stored at $CA00 + n; $CA00 is the count before the first command).
//   run A: [bad] a file with `Map ... = Enabled` and `REU Size=Bogus`: status 89, not applied; REST reads the RAM value.
//   run B: [valid] a program started after run A: the count at its start shows whether the pending RAM value took effect
//          at the C64 reset of the program start.
//   run C: [bad, valid] without a reset in between (item set to Disabled first): after bad the mapping is still off, after
//          the later valid file (another item of the same store) it is on.
//   run D: [no =, bad number, outside section, unknown store and item]: statuses and logs.
// Runs on every device with a UCI.
import fs from 'node:fs';
import path from 'node:path';
import { BASIC_STUB, HOSTS } from '../device.mjs';
import { SCRATCH_DIR, ftp, makeScratch, removeScratch } from '../ftp.mjs';
import { ascii, parseSlot, uciProgram } from '../uci-asm.mjs';

const RUN = Date.now().toString(36).slice(-4);
const CART = 'C64 and Cartridge Settings', ITEM = 'Map Ultimate Audio $DF20-DFFF';

/** Assembler that waits about 0.33 s (the store takes effect asynchronously), then stores at $CA00 + i the number of reads of $DF21 (255 reads) that are not $10. */
export const missCount = (i) => ` ldx #0
 ldy #0
w${i}: dex
 bne w${i}
 dey
 bne w${i}
 ldx #0
 ldy #255
m${i}: lda $df21
 cmp #$10
 beq h${i}
 inx
h${i}: dey
 bne m${i}
 stx $ca0${i}`;

/** Program: count, then one LOAD_CONFIG per path with a count after each. */
export function program(paths) {
  return uciProgram(paths.map((p, i) => ({ bytes: [0x04, 0x50, ...ascii(p), 0], after: missCount(i + 1) })), { stub: BASIC_STUB, pre: missCount(0) });
}

export default {
  assertions: ['A:GDEV-133', 'A:UCI-194', 'A:GDEV-134', 'A:MSID-005'],
  targets: ['c64u', 'u64', 'u2'],
  description: 'LOAD_CONFIG line outcomes: one invalid line gives status 89 and no store is applied; a later valid load applies the stored value; skipped and erroneous line kinds',
  timeoutMs: 300000,
  async run(ctx) {
    const host = HOSTS[ctx.target];
    await ctx.configSet(CART, 'Command Interface', 'Enabled');
    await ctx.configSet(CART, ITEM, 'Disabled');
    const files = {
      bad: [`b${RUN}.cfg`, `[${CART}]\n${ITEM}=Enabled\nREU Size=Bogus\n`],
      valid: [`v${RUN}.cfg`, `[${CART}]\nCommand Interface=Enabled\n`],
      noEquals: [`e${RUN}.cfg`, `[${CART}]\nREU Size\n`],
      badNumber: [`n${RUN}.cfg`, `[Modem Settings]\nLoop Delay=abc\n`],
      outside: [`o${RUN}.cfg`, `REU Size=1 MB\n`],
      unknown: [`u${RUN}.cfg`, `[No Such Store]\nA=1\n[${CART}]\nNo Such Item=1\n`],
    };
    const remote = (k) => `/Temp/${SCRATCH_DIR}/${files[k][0]}`;
    const leftover = makeScratch(host, '/Temp');
    ctx.check('scratch folder on /Temp', leftover !== false, 'cannot create /Temp scratch folder');
    const obs = {};
    ctx.observe('phases', obs);
    try {
      for (const [n, text] of Object.values(files)) {
        const local = path.join(ctx.workDir, n);
        fs.writeFileSync(local, text);
        try { ftp(host, ['-T', local, `ftp://${host}/Temp/${SCRATCH_DIR}/${n}`]); } finally { fs.rmSync(local, { force: true }); }
      }
      const once = async (keys) => {
        await ctx.runPrg(program(keys.map(remote)));
        await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 3000, timeoutMs: 60000 });
        const slots = [], mem = await ctx.readmem(0xc000, 128 * keys.length);
        keys.forEach((_, i) => slots.push(parseSlot(mem.subarray(128 * i, 128 * i + 128))));
        const misses = [...await ctx.readmem(0xca00, keys.length + 1)];
        return { statuses: slots.map((s) => s.status), logs: slots.map((s) => s.resp), slots: slots.map((s) => ({ timeout: s.timeout, blocks: s.blocks, before: s.before, afterPush: s.afterPush, afterBusy: s.afterBusy, end: s.end, respCount: s.respCount, statCount: s.statCount })), misses, itemByRest: await ctx.configGet(CART, ITEM) };
      };
      obs.runA = await once(['bad']);
      obs.runB = await once(['valid']);
      await ctx.configSet(CART, ITEM, 'Disabled');
      obs.runC = await once(['bad', 'valid']);
      obs.runD = await once(['noEquals', 'badNumber', 'outside', 'unknown']);
    } finally {
      const left = removeScratch(host, '/Temp', Object.values(files).map((f) => f[0]), leftover || []);
      ctx.check('cleanup /Temp scratch folder', left.length === 0, `left: ${left.join(', ')}`);
    }
    const { runA: A, runB: B, runC: C, runD: D } = obs;
    ctx.expect('misses', 'mapping off: about 255 of 255 reads of $DF21 are not $10; mapping on: 0');
    ctx.check('a file with one invalid enum value answers status 89 and the log names the line', /^89/.test(A.statuses[0]) && /REU Size|Bogus/.test(A.logs[0]), JSON.stringify(A), ['GDEV-133', 'UCI-194']);
    ctx.check('after the invalid file the valid line is in RAM (REST reads Enabled) but its store is not applied: at least 200 of 255 reads of $DF21 are not $10 before and after the command', A.itemByRest === 'Enabled' && A.misses[0] >= 200 && A.misses[1] >= 200, JSON.stringify(A), ['GDEV-133', 'UCI-194', 'GDEV-134']);
    // On the U64 (ea0ec543) a LOAD_CONFIG that effectuates the C64 and Cartridge store gives no status: the interface is
    // reset while the command runs. The effect is still checked.
    const noStatus = (r, i) => r.slots[i].statCount === 0 && r.slots[i].respCount === 0 && r.statuses[i] === '';
    const statusOk = (r, i) => (ctx.target === 'u64' ? noStatus(r, i) : r.statuses[i] === '00,OK');
    ctx.check('run C: bad file, then a valid file of another item of the same store, no reset in between: after the bad file the mapping is still off, after the valid file every read gives $10', C.statuses[0].startsWith('89') && C.misses[0] >= 200 && C.misses[1] >= 200 && C.misses[2] === 0, JSON.stringify(C), ['GDEV-133', 'UCI-194', 'MSID-005']);
    ctx.check(`run C: the valid file that applies the C64 and Cartridge store ${ctx.target === 'u64' ? 'gives no status and no data (U64)' : 'answers 00,OK'}`, statusOk(C, 1), JSON.stringify(C), ctx.target === 'u64' ? [] : ['UCI-194']);
    ctx.check('a line without = answers status 89 and a log line', /^89/.test(D.statuses[0]) && /Line 2/.test(D.logs[0]), JSON.stringify(D), ['GDEV-133', 'UCI-194']);
    ctx.check('a number item with a value that does not parse answers status 89', /^89/.test(D.statuses[1]), JSON.stringify(D), ['GDEV-133', 'UCI-194']);
    ctx.check('an item line outside a section answers status 89 and a log line', /^89/.test(D.statuses[2]) && /Line 1/.test(D.logs[2]), JSON.stringify(D), ['GDEV-133', 'UCI-194']);
    ctx.check('a section and an item the machine does not have are skipped: status 00,OK', D.statuses[3] === '00,OK', JSON.stringify(D), ['GDEV-133', 'UCI-194']);
    // Observation: whether the pending value took effect at the reset that starts the next program (item re-read at reset).
    ctx.observe('runBStartCount', B.misses[0]);
    ctx.check('run B: a program started after run A (pending RAM value) loads a valid file; the mapping is on after it', statusOk(B, 0) && B.misses[1] === 0, JSON.stringify(B), ctx.target === 'u64' ? [] : ['UCI-194']);
  },
};
