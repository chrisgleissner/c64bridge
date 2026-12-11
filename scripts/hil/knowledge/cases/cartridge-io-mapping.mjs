// Which Ultimate devices answer in $DE00-$DFFF while a cartridge image runs (data/ultimate/hardware.md "I/O area",
// ULT-067 to ULT-078). The probe program (crtProbe.mjs) tests the ACIA at the mapped base, an REU by a DMA stash and fetch of
// four bytes, the extended REU registers $DF0B-$DF17 and $DF0C-$DF0F, the UCI identification byte $C9 at $DE1D, $DF1D and
// $DFFD, and the sampler ($DF21 and $DF23 read $10, $DF20 reads $00). It runs first as a PRG for each ACIA mapping, then as
// the ROM of a minimal CRT of each class, started with REST run_crt from /Temp. The ACIA at $DF00 shares addresses with
// the REU registers and the ACIA at $DF80 with the sampler window, so the REU and the sampler are switched off in the configuration for the
// $DF00 mapping and the sampler for the $DF80 mapping (the probe finds the sampler absent with the ACIA at $DF00); what a class should leave on follows the served table, limited to
// the devices the configuration switches on. `Command Interface` is Enabled, then Disabled for the "forced on" statements.
// The Ultimate II+L runs in the cartridge port of the C64U (u2 rig).
import fs from 'node:fs';
import path from 'node:path';
import { HOSTS } from '../device.mjs';
import { SCRATCH_DIR, ftp, makeScratch, removeScratch } from '../ftp.mjs';
import { CLASSES, FLAG, OUT, classImage, decodeProbe, expectedDevices, probePrg } from '../crtProbe.mjs';

const CART = 'C64 and Cartridge Settings', MODEM = 'Modem Settings', ACIA = 'ACIA (6551) Mapping';
const MAPS = [
  { name: 'DE00/NMI', base: 0xde00, reuCfg: true, samplerCfg: true },
  { name: 'DF00/NMI', base: 0xdf00, reuCfg: false, samplerCfg: false },
  { name: 'DF80/NMI', base: 0xdf80, reuCfg: true, samplerCfg: false },
];
const KEYS = ['acia', 'reu', 'sampler', 'uciDF1C', 'uciDE1C'];
const CLASS_IDS = { normal: [], dexx: ['ULT-070'], dfxx: ['ULT-071'], io: ['ULT-072'], ef1: ['ULT-073'], efOther: ['ULT-188'], fc3s1: ['ULT-075'], c128s1: ['ULT-075'], c128s2: ['ULT-076'] };
const ACIA_VALUES = ['Off', 'DE00/IRQ', 'DE00/NMI', 'DF00/IRQ', 'DF00/NMI', 'DF80/IRQ', 'DF80/NMI'];
const imageName = (cls, base) => `kc-${cls}-${base === null ? 'off' : base.toString(16)}.crt`;

export default {
  assertions: ['A:ULT-067', 'A:ULT-189', 'A:ULT-069', 'A:ULT-070', 'A:ULT-071', 'A:ULT-072', 'A:ULT-073', 'A:ULT-188', 'A:ULT-075', 'A:ULT-076', 'A:ULT-077', 'A:ULT-078'],
  targets: ['c64u', 'u64', 'u2'],
  description: 'Devices left on in $DE00-$DFFF per cartridge class (probe in a minimal CRT per class, three ACIA mappings, Command Interface Enabled and Disabled)',
  timeoutMs: 1200000,
  async run(ctx) {
    const host = HOSTS[ctx.target];
    await ctx.configSet(CART, 'Command Interface', 'Enabled');
    await ctx.configSet(CART, 'REU Size', '2 MB');
    const runs = [], notRun = [];
    ctx.observe('runs', runs);
    ctx.observe('notRun', notRun);
    const aciaItem = (await ctx.rest('GET', `/v1/configs/${encodeURIComponent(MODEM)}/${encodeURIComponent(ACIA)}`)).json?.[MODEM]?.[ACIA];
    ctx.observe('aciaItem', aciaItem);
    ctx.check('ACIA (6551) Mapping lists Off, DE00/IRQ, DE00/NMI, DF00/IRQ, DF00/NMI, DF80/IRQ, DF80/NMI, default Off (U64, U2) or DE00/NMI (C64U)', JSON.stringify(aciaItem?.values) === JSON.stringify(ACIA_VALUES) && aciaItem?.default === (ctx.target === 'c64u' ? 'DE00/NMI' : 'Off'), JSON.stringify(aciaItem), ['ULT-189']);

    const leftover = makeScratch(host, '/Temp');
    ctx.check('scratch folder on /Temp', leftover !== false, 'cannot create the /Temp scratch folder', []);
    if (leftover === false) return;
    const names = [];
    try {
      const bases = [...MAPS.map((m) => m.base), null];
      for (const cls of Object.keys(CLASSES)) {
        for (const base of bases) {
          const name = imageName(cls, base);
          const local = path.join(ctx.workDir, name);
          fs.writeFileSync(local, await classImage(cls, ctx.assemble, base));
          try { ftp(host, ['-T', local, `ftp://${host}/Temp/${SCRATCH_DIR}/${name}`]); } finally { fs.rmSync(local, { force: true }); }
          names.push(name);
        }
      }

      async function trial(cls, map, uci) {
        const cfg = map ?? { name: 'Off', base: null, reuCfg: true, samplerCfg: true };
        await ctx.configSet(CART, 'Command Interface', uci);
        await ctx.configSet(CART, 'RAM Expansion Unit', cfg.reuCfg ? 'Enabled' : 'Disabled');
        await ctx.configSet(CART, 'Map Ultimate Audio $DF20-DFFF', cfg.samplerCfg ? 'Enabled' : 'Disabled');
        await ctx.configSet(MODEM, ACIA, cfg.name);
        await ctx.writemem(FLAG, [0]);
        if (cls === null) await ctx.runPrg(probePrg(cfg.base));
        else {
          const r = await ctx.rest('PUT', `/v1/runners:run_crt?file=${encodeURIComponent(`/Temp/${SCRATCH_DIR}/${imageName(cls, cfg.base)}`)}`, { timeoutMs: 20000 });
          if (r.status >= 300) return { cls, map: cfg.name, uci, error: `run_crt ${r.status} ${String(r.text ?? '').slice(0, 120)}` };
        }
        const t0 = Date.now();
        try { await ctx.waitByte(FLAG, (b) => b === 0xa5, { firstDelayMs: 2500, timeoutMs: cls && cls.startsWith('c128') ? 12000 : 45000 }); } catch { return { cls, map: cfg.name, uci, error: 'probe did not finish', waitedMs: Date.now() - t0 }; }
        return { cls, map: cfg.name, uci, cfg, waitedMs: Date.now() - t0, got: decodeProbe(Buffer.from(await ctx.readmem(OUT, 0x50))) };
      }
      const show = (t) => JSON.stringify({ differs: t.differs, got: Object.fromEntries(KEYS.map((k) => [k, t.got[k]])) });

      // Baseline: the PRG probe per ACIA mapping.
      const baseline = [];
      for (const m of MAPS) {
        const t = await trial(null, m, 'Enabled');
        runs.push(t);
        baseline.push(t);
        if (t.error) { ctx.check(`baseline, ACIA ${m.name}: the probe runs`, false, t.error, ['ULT-189']); continue; }
        const want = expectedDevices(null, m.base, m);
        t.differs = KEYS.filter((k) => !!t.got[k] !== !!want[k]);
        ctx.check(`baseline PRG, ACIA ${m.name}: devices on = ${KEYS.filter((k) => want[k]).join(', ')}`, t.differs.length === 0, show(t), ['ULT-189']);
      }
      const b0 = baseline[0];
      if (!b0.got) return;
      const ext = b0.got;
      ctx.check('REU registers with the REU on: $DF02 reads back, reads of $DF0B-$DF17 return $FF, a write to $DF0C-$DF0F changes nothing', ext.reu && ext.reuAddressRegister && ext.reuExtReads.every((v) => v === 0xff) && ext.reuExtWriteBack.every((v) => v === 0xff), JSON.stringify({ reu: ext.reu, address: ext.reuAddressRegister, reads: ext.reuExtReads, writeBack: ext.reuExtWriteBack }), ['ULT-067']);

      // Cartridge classes.
      for (const cls of Object.keys(CLASSES)) {
        for (const m of MAPS) {
          const t = await trial(cls, m, 'Enabled');
          runs.push(t);
          const extra = (cls === 'dexx' && m.base === 0xdf00) || (cls === 'dfxx' && (m.base === 0xde00 || m.base === 0xdf80)) || (cls === 'io' && m.base === 0xdf80) ? ['ULT-077'] : [];
          const ids = [...CLASS_IDS[cls], 'ULT-069', ...extra];
          if (t.error) { notRun.push(`${CLASSES[cls].label}, ACIA ${m.name}: ${t.error}`); continue; }
          const want = expectedDevices(cls, m.base, m);
          t.differs = KEYS.filter((k) => !!t.got[k] !== !!want[k]);
          ctx.check(`${CLASSES[cls].label}, ACIA ${m.name}: devices on = ${KEYS.filter((k) => want[k]).join(', ') || 'none'}`, t.differs.length === 0, show(t), ids);
        }
      }
      // Forced on although the Command Interface is Disabled.
      for (const cls of ['ef1', 'efOther', 'c128s1', 'c128s2', 'dexx', 'normal']) {
        const t = await trial(cls, null, 'Disabled');
        runs.push(t);
        if (t.error) { notRun.push(`${CLASSES[cls].label}, Command Interface Disabled: ${t.error}`); continue; }
        const want = expectedDevices(cls, null, { uciSetting: 'Disabled' });
        t.differs = KEYS.filter((k) => !!t.got[k] !== !!want[k]);
        ctx.check(`${CLASSES[cls].label}, Command Interface Disabled: UCI ${want.uciDE1C ? 'at $DE1C' : want.uciDF1C ? 'at $DF1C' : 'off'}`, t.differs.length === 0, show(t), ['ULT-078']);
      }
      if (!runs.some((r) => r.cls === 'c128s2' && !r.error)) ctx.notApplicable(['ULT-076'], `the C128 cartridge image did not run on this C64 core: ${notRun.filter((n) => n.startsWith(CLASSES.c128s2.label)).join('; ')}`);
    } finally {
      const left = removeScratch(host, '/Temp', names, leftover);
      ctx.check('cleanup /Temp scratch folder', left.length === 0, `left: ${left.join(', ')}`, []);
    }
  },
};
