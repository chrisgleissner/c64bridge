// Which Ultimate devices answer in $DE00-$DFFF while a cartridge image runs (data/ultimate/hardware.md "I/O area",
// ULT-067 to ULT-078). A probe program (crtProbe.mjs) reports: the ACIA control register at $DE03, $DF03 and $DF80+3
// (write $1E, read, write $0E, read), the REU address register $DF02 (write $55 and $AA, read back), the extended REU
// registers ($DF0B-$DF17 reads, $DF0C-$DF0F written and read back), the identification byte $C9 of the UCI at $DE1D,
// $DF1D and $DFFD, and the sampler ($DF21 and $DF23 read as $10, $DF20 reads 0). The probe first runs as a PRG (no
// cartridge) for each ACIA mapping; then as the ROM of a minimal CRT of each class, run with REST run_crt. What each
// class should leave on follows the served table, restricted to the devices the PRG baseline shows (a device that the
// baseline lacks, for example the sampler on an Ultimate II+L, is not expected). `Command Interface` is Enabled, then
// Disabled for the "forced on" statements. The Ultimate II+L runs in the cartridge port of the C64U (u2 rig).
import fs from 'node:fs';
import path from 'node:path';
import { HOSTS } from '../device.mjs';
import { SCRATCH_DIR, ftp, makeScratch, removeScratch } from '../ftp.mjs';
import { CLASSES, FLAG, OUT, classImage, decodeProbe, expectedDevices, probePrg } from '../crtProbe.mjs';

const CART = 'C64 and Cartridge Settings', MODEM = 'Modem Settings', ACIA = 'ACIA (6551) Mapping';
const MAPS = [['DE00/NMI', 0xde00], ['DF00/NMI', 0xdf00], ['DF80/NMI', 0xdf80]];
const KEYS = ['aciaDE00', 'aciaDF00', 'aciaDF80', 'reu', 'sampler', 'uciDF1C', 'uciDE1C'];
const CLASS_IDS = { normal: [], dexx: ['ULT-070'], dfxx: ['ULT-071'], io: ['ULT-072'], ef1: ['ULT-073'], efOther: ['ULT-074'], fc3s1: ['ULT-075'], c128s1: ['ULT-075'], c128s2: ['ULT-076'] };

export default {
  assertions: ['A:ULT-067', 'A:ULT-068', 'A:ULT-069', 'A:ULT-070', 'A:ULT-071', 'A:ULT-072', 'A:ULT-073', 'A:ULT-074', 'A:ULT-075', 'A:ULT-076', 'A:ULT-077', 'A:ULT-078'],
  targets: ['c64u', 'u64', 'u2'],
  description: 'Devices left on in $DE00-$DFFF per cartridge class (probe in a minimal CRT per class, three ACIA mappings, Command Interface Enabled and Disabled)',
  timeoutMs: 900000,
  async run(ctx) {
    const host = HOSTS[ctx.target];
    await ctx.configSet(CART, 'RAM Expansion Unit', 'Enabled');
    await ctx.configSet(CART, 'REU Size', '2 MB');
    await ctx.configSet(CART, 'Command Interface', 'Enabled');
    const hasSampler = ctx.target !== 'u2' || true;
    if (hasSampler) await ctx.configSet(CART, 'Map Ultimate Audio $DF20-DFFF', 'Enabled');
    const runs = [];
    ctx.observe('runs', runs);

    async function trial(cls, mapName, base, uci) {
      await ctx.configSet(CART, 'Command Interface', uci);
      await ctx.configSet(MODEM, ACIA, mapName);
      await ctx.writemem(FLAG, [0]);
      if (cls === null) await ctx.runPrg(probePrg());
      else {
        const r = await ctx.rest('PUT', `/v1/runners:run_crt?file=${encodeURIComponent(`/Temp/${SCRATCH_DIR}/kc-${cls}.crt`)}`, { timeoutMs: 20000 });
        if (r.status >= 300) return { cls, map: mapName, uci, error: `run_crt ${r.status} ${String(r.text ?? '').slice(0, 120)}` };
      }
      let flagged = true;
      try { await ctx.waitByte(FLAG, (b) => b === 0xa5, { firstDelayMs: 2500, timeoutMs: 15000 }); } catch { flagged = false; }
      if (!flagged) return { cls, map: mapName, uci, error: 'probe did not finish' };
      const d = decodeProbe(Buffer.from(await ctx.readmem(OUT, 0x50)));
      return { cls, map: mapName, uci, base, got: d };
    }

    const leftover = makeScratch(host, '/Temp');
    ctx.check('scratch folder on /Temp', leftover !== false, 'cannot create the /Temp scratch folder', []);
    if (leftover === false) return;
    const names = [];
    try {
      for (const cls of Object.keys(CLASSES)) {
        const local = path.join(ctx.workDir, `kc-${cls}.crt`);
        fs.writeFileSync(local, await classImage(cls, ctx.assemble));
        try { ftp(host, ['-T', local, `ftp://${host}/Temp/${SCRATCH_DIR}/kc-${cls}.crt`]); } finally { fs.rmSync(local, { force: true }); }
        names.push(`kc-${cls}.crt`);
      }
      // Baseline: the PRG probe, Command Interface Enabled.
      const baseline = {};
      for (const [name, base] of MAPS) {
        const t = await trial(null, name, base, 'Enabled');
        runs.push(t);
        baseline[name] = t;
      }
      const b0 = baseline['DE00/NMI'];
      ctx.check('baseline: the probe runs without a cartridge', MAPS.every(([n]) => baseline[n].got), JSON.stringify(Object.values(baseline).map((t) => t.error)), []);
      if (!b0.got) return;

      // ULT-068: an ACIA answers at the mapped base only.
      for (const [name, base] of MAPS) {
        const g = baseline[name].got;
        const only = KEYS.slice(0, 3).map((k, i) => (g[k] === (MAPS[i][1] === base)));
        ctx.check(`ACIA mapping ${name}: a control register that reads back answers at ${base.toString(16)} and at no other of $DE00, $DF00, $DF80`, only.every(Boolean), JSON.stringify({ aciaDE00: g.aciaDE00, aciaDF00: g.aciaDF00, aciaDF80: g.aciaDF80 }), ['ULT-068']);
      }
      // ULT-067: extended REU registers.
      const ext = b0.got;
      ctx.check('REU registers: $DF02 reads back what is written; reads of $DF0B-$DF17 return $FF and a write to $DF0C-$DF0F does not change them', ext.reu && ext.reuExtReads.every((v) => v === 0xff) && ext.reuExtWriteBack.every((v) => v === 0xff), JSON.stringify({ reu: ext.reu, reads: ext.reuExtReads, writeBack: ext.reuExtWriteBack }), ['ULT-067']);
      const have = { reu: b0.got.reu, sampler: b0.got.sampler, uci: b0.got.uciDF1C };
      ctx.observe('baseline devices', have);
      ctx.check('baseline: REU, sampler and UCI at $DF1C answer without a cartridge', have.reu && have.sampler && have.uci, JSON.stringify(have), []);

      // Cartridge classes.
      const classes = Object.keys(CLASSES);
      for (const cls of classes) {
        for (const [name, base] of MAPS) {
          const t = await trial(cls, name, base, 'Enabled');
          runs.push(t);
          if (t.error) { ctx.notApplicable(CLASS_IDS[cls], `${CLASSES[cls].label}: ${t.error}`); continue; }
          const want = expectedDevices(cls, base);
          const diff = KEYS.filter((k) => !!t.got[k] !== !!want[k]);
          const ids = [...CLASS_IDS[cls], 'ULT-069', ...(name === 'DF80/NMI' || (cls === 'dexx' && base === 0xdf00) || (cls === 'dfxx' && base === 0xde00) ? ['ULT-077'] : [])];
          ctx.check(`${CLASSES[cls].label}, ACIA ${name}: devices left on = ${KEYS.filter((k) => want[k]).join(', ') || 'none'}`, diff.length === 0, JSON.stringify({ differs: diff, got: Object.fromEntries(KEYS.map((k) => [k, t.got[k]])) }), ids);
        }
      }
      // Forced on although the Command Interface is Disabled.
      for (const cls of ['ef1', 'efOther', 'c128s1', 'c128s2', 'dexx']) {
        const t = await trial(cls, 'Off', 0, 'Disabled');
        runs.push(t);
        if (t.error) continue;
        const want = expectedDevices(cls, null, { uciSetting: 'Disabled' });
        const diff = KEYS.filter((k) => !!t.got[k] !== !!want[k]);
        ctx.check(`${CLASSES[cls].label}, Command Interface Disabled: UCI ${want.uciDE1C ? 'at $DE1C' : want.uciDF1C ? 'at $DF1C' : 'off'}`, diff.length === 0, JSON.stringify({ differs: diff, got: Object.fromEntries(KEYS.map((k) => [k, t.got[k]])) }), ['ULT-078']);
      }
    } finally {
      const left = removeScratch(host, '/Temp', names, leftover);
      ctx.check('cleanup /Temp scratch folder', left.length === 0, `left: ${left.join(', ')}`, []);
    }
  },
};
