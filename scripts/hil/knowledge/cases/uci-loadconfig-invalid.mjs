// LOAD_CONFIG with one invalid line (data/ultimate/uci.md, game-development skill; GDEV-133, UCI-194, GDEV-134). The
// effect of a store is the sampler mapping: with `Map Ultimate Audio $DF20-DFFF` = Disabled, 255 reads of $DF21 give
// open-bus values; with Enabled every read gives $10. Command 0: a file with that item = Enabled and an invalid value for
// REU Size (status 89). Command 1: a file with only the item = Enabled (status 00). After each command the program counts
// the reads of $DF21 that are not $10. Between them the host reads the item by REST. Runs on every device with a UCI.
import fs from 'node:fs';
import path from 'node:path';
import { BASIC_STUB, HOSTS } from '../device.mjs';
import { SCRATCH_DIR, ftp, makeScratch, removeScratch } from '../ftp.mjs';
import { ascii, parseSlot, uciProgram } from '../uci-asm.mjs';

const RUN = Date.now().toString(36).slice(-4);
const CART = 'C64 and Cartridge Settings', ITEM = 'Map Ultimate Audio $DF20-DFFF';

/** Assembler that stores at $CA00 + i the number of reads of $DF21 (255 reads) that are not $10. */
export const missCount = (i) => ` ldx #0
 ldy #255
m${i}: lda $df21
 cmp #$10
 beq h${i}
 inx
h${i}: dey
 bne m${i}
 stx $ca0${i}`;

/** Program: baseline count, then command 0 and 1 with a count after each, the host reading REST between them is not needed (the counts are stored). */
export function program(name) {
  return uciProgram([{ bytes: [0x04, 0x50, ...ascii(name), 0], after: missCount(1) }], { stub: BASIC_STUB, pre: missCount(0) });
}

export default {
  assertions: ['A:GDEV-133', 'A:UCI-194', 'A:GDEV-134', 'A:MSID-005'],
  targets: ['c64u', 'u64', 'u2'],
  description: 'LOAD_CONFIG with one invalid line: status 89, the valid line is in RAM but its store is not applied; a later valid load applies it',
  timeoutMs: 300000,
  async run(ctx) {
    const host = HOSTS[ctx.target];
    await ctx.configSet(CART, 'Command Interface', 'Enabled');
    await ctx.configSet(CART, ITEM, 'Disabled');
    const files = {
      [`b${RUN}.cfg`]: `[${CART}]\n${ITEM}=Enabled\nREU Size=Bogus\n`,
      [`v${RUN}.cfg`]: `[${CART}]\nCommand Interface=Enabled\n`,
      [`e${RUN}.cfg`]: `[${CART}]\nREU Size\n`,
      [`n${RUN}.cfg`]: `[Modem Settings]\nLoop Delay=abc\n`,
      [`o${RUN}.cfg`]: `REU Size=1 MB\n`,
      [`u${RUN}.cfg`]: `[No Such Store]\nA=1\n[${CART}]\nNo Such Item=1\n`,
    };
    const leftover = makeScratch(host, '/Temp');
    ctx.check('scratch folder on /Temp', leftover !== false, 'cannot create /Temp scratch folder');
    const obs = {};
    ctx.observe('phases', obs);
    try {
      for (const [n, text] of Object.entries(files)) {
        const local = path.join(ctx.workDir, n);
        fs.writeFileSync(local, text);
        try { ftp(host, ['-T', local, `ftp://${host}/Temp/${SCRATCH_DIR}/${n}`]); } finally { fs.rmSync(local, { force: true }); }
      }
      const names = Object.keys(files);
      const once = async (n) => {
        await ctx.runPrg(program(`/Temp/${SCRATCH_DIR}/${n}`));
        await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 3000, timeoutMs: 40000 });
        const slot = parseSlot(await ctx.readmem(0xc000, 128));
        const misses = [...await ctx.readmem(0xca00, 2)];
        return { status: slot.status, log: slot.resp, missesBefore: misses[0], missesAfter: misses[1], itemByRest: await ctx.configGet(CART, ITEM) };
      };
      obs.invalid = await once(names[0]);
      // A later successful load (one valid line of the same store) applies the store, with the earlier valid line.
      obs.valid = await once(names[1]);
      obs.noEquals = await once(names[2]);
      obs.badNumber = await once(names[3]);
      obs.outside = await once(names[4]);
      obs.unknown = await once(names[5]);
    } finally {
      const left = removeScratch(host, '/Temp', Object.keys(files), leftover || []);
      ctx.check('cleanup /Temp scratch folder', left.length === 0, `left: ${left.join(', ')}`);
    }
    ctx.expect('misses', 'before the invalid load and after it about 255 of 255 reads are not $10 (mapping off); after the valid load 0');
    ctx.check('a file with one invalid line answers status 89 and the log names the line', /^89/.test(obs.invalid.status) && /REU Size|Bogus/.test(obs.invalid.log), JSON.stringify(obs.invalid), ['GDEV-133', 'UCI-194']);
    ctx.check('after the invalid file the valid line is in RAM (REST reads Enabled) but its store is not applied: the sampler window still reads open bus (at least 200 of 255 reads of $DF21 are not $10), as before the load', obs.invalid.itemByRest === 'Enabled' && obs.invalid.missesBefore >= 200 && obs.invalid.missesAfter >= 200, JSON.stringify(obs.invalid), ['GDEV-133', 'UCI-194', 'GDEV-134']);
    ctx.check('a later successful load of the same store: status 00,OK, and the earlier valid line takes effect (every one of 255 reads of $DF21 gives $10)', obs.valid.status === '00,OK' && obs.valid.missesAfter === 0 && obs.valid.missesBefore >= 200, JSON.stringify(obs.valid), ['GDEV-133', 'UCI-194', 'MSID-005']);
    ctx.check('a line without = answers status 89 and a log line', /^89/.test(obs.noEquals.status) && /Line 2/.test(obs.noEquals.log), JSON.stringify(obs.noEquals), ['GDEV-133', 'UCI-194']);
    ctx.check('a number item with a value that does not parse answers status 89 and a log line', /^89/.test(obs.badNumber.status) && /Line 2/.test(obs.badNumber.log), JSON.stringify(obs.badNumber), ['GDEV-133', 'UCI-194']);
    ctx.check('an item line outside a section answers status 89 and a log line', /^89/.test(obs.outside.status) && /Line 1/.test(obs.outside.log), JSON.stringify(obs.outside), ['GDEV-133', 'UCI-194']);
    ctx.check('a section and an item the machine does not have are skipped: status 00,OK', obs.unknown.status === '00,OK', JSON.stringify(obs.unknown), ['GDEV-133', 'UCI-194']);
  },
};
