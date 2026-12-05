// LOAD_CONFIG from a running 6510 program (data/ultimate/multisid.md: Recipe MSID-022, run-time pan MSID-027,
// LOAD_CONFIG MSID-035, restore MSID-038). The .cfg files are put into /Temp/_kc-scratch over FTP and deleted at the
// end. One program sends five LOAD_CONFIG commands; before each it writes a ready marker to $CF01 and waits until the
// host writes the same value to $CF00, so the host measures between the commands while the program keeps running:
//   c0 invalid line (Pan UltiSID 2=Right 5 plus an invalid value), c1 only Pan UltiSID 2=Right 5, c2 an unknown store,
//   c3 the recipe (after it the program runs the ENV3 matrix of the 8 windows into $CA00), c4 the restore file.
// Effects are measured, not only the stored values: the pan of a host-written tone in the UDP audio stream and the
// ENV3 matrix. Every item the files change is registered through ctx.configSet first, so the runner restores it.
import fs from 'node:fs';
import path from 'node:path';
import { BASIC_STUB, HOSTS } from '../device.mjs';
import { SCRATCH_DIR, ftp, makeScratch, removeScratch } from '../ftp.mjs';
import { ascii, parseSlot, uciProgram } from '../uci-asm.mjs';
import { attenuationDb, captureAudio, stereoLevels } from '../audio.mjs';
import { DELAY, WINDOWS, identityMatrix, matrixRow } from './multisid-matrix.mjs';

const RUN = Date.now().toString(36).slice(-4);
const W8 = WINDOWS.slice(0, 8);
const STORES = ['SID Addressing', 'Audio Mixer'];
// Hard pan: the far channel at least 60 dB below the near one. The device measurement (MSID-032) found more than
// 95 dB; 60 dB leaves 35 dB for the noise of the stream. A centred tone is near 0 dB, so 20 dB separates "not hard".
const HARD_DB = 60, NOT_HARD_DB = 20;
// A sawtooth voice at volume 15 peaks near 0.24 of full scale (MSID-034); 1000 (0.03) proves the tone is present.
const TONE_RMS = 1000;

/** .cfg text: `[Store]` then `Item=value` lines. */
export function cfgText(sections) {
  return Object.entries(sections).map(([store, items]) => `[${store}]\n${Object.entries(items).map(([k, v]) => `${k}=${v}\n`).join('')}`).join('');
}

/** Item values of one store from a REST GET /v1/configs/<store> reply (plain values or { current }). */
export function storeValues(json, store) {
  const items = json?.[store];
  if (!items || typeof items !== 'object') throw new Error(`no store ${store} in the reply`);
  return Object.fromEntries(Object.entries(items).map(([k, v]) => [k, String(v && typeof v === 'object' ? v.current : v)]));
}

/** "store/item" of every item whose value differs between two { store: { item: value } } snapshots. */
export function changedItems(a, b) {
  const out = [];
  for (const store of new Set([...Object.keys(a), ...Object.keys(b)])) {
    for (const item of new Set([...Object.keys(a[store] ?? {}), ...Object.keys(b[store] ?? {})])) {
      if (a[store]?.[item] !== b[store]?.[item]) out.push(`${store}/${item}`);
    }
  }
  return out;
}

/** The program: pre waits for go $41; after command i (and the matrix after c3) marker $42+i, wait for go $42+i. */
export function loadConfigProgram(names) {
  const handshake = (v, tag) => ` lda #$${v.toString(16)}\n sta $cf01\n${tag}: lda $cf00\n cmp #$${v.toString(16)}\n bne ${tag}`;
  const matrix = W8.map((a, i) => matrixRow(W8, a, 0xca00 + 8 * i)).join('\n');
  const cmds = names.map((n, i) => ({ bytes: [0x04, 0x50, ...ascii(n), 0], after: `${i === 3 ? matrix : ''}\n${i < names.length - 1 ? handshake(0x42 + i, `go${i + 1}`) : ''}` }));
  return uciProgram(cmds, { stub: BASIC_STUB, pre: ` jmp pgo\n${DELAY}pgo:\n${handshake(0x41, 'go0')}` });
}

export default {
  assertions: ['A:MSID-022', 'A:MSID-027', 'A:MSID-035', 'A:MSID-038'],
  targets: ['c64u'],
  needs: ['config:SID Addressing'],
  description: 'LOAD_CONFIG from a running program: invalid line, run-time pan, unknown store, recipe, restore; effects measured by audio-stream pan and ENV3',
  timeoutMs: 240000,
  async run(ctx) {
    const host = HOSTS[ctx.target];
    await ctx.configSet('C64 and Cartridge Settings', 'Command Interface', 'Enabled');
    await ctx.configSet('U64 Specific Settings', 'Turbo Control', 'Off');
    // Baseline that differs from the recipe; every item that a file changes is registered here.
    const baseline = { 'Auto Address Mirroring': 'Enabled', 'UltiSID Range Split': 'Off', 'UltiSID 1 Address': '$D400', 'UltiSID 2 Address': '$D420', 'SID Socket 1 Address': 'Unmapped', 'SID Socket 2 Address': 'Unmapped', 'Ext DualSID Range Split': 'Off' };
    for (const [item, value] of Object.entries(baseline)) await ctx.configSet('SID Addressing', item, value);
    for (const item of ['Pan UltiSID 1', 'Pan UltiSID 2']) await ctx.configSet('Audio Mixer', item, 'Center');
    // Only the UltiSIDs in the stream.
    for (const item of ['Vol Socket 1', 'Vol Socket 2', 'Vol Sampler L', 'Vol Sampler R', 'Vol Drive 1', 'Vol Drive 2', 'Vol Tape Read', 'Vol Tape Write']) await ctx.configSet('Audio Mixer', item, 'OFF');

    const stores = async () => {
      const out = {};
      for (const s of STORES) {
        const r = await ctx.rest('GET', `/v1/configs/${encodeURIComponent(s)}`);
        if (r.status >= 300) throw new Error(`GET ${s}: HTTP ${r.status}`);
        out[s] = storeValues(r.json, s);
      }
      return out;
    };
    const silence = async () => { for (const a of W8) { await ctx.writemem(a + 0x04, Buffer.from([0x20])); await ctx.writemem(a + 0x12, Buffer.from([0x20])); await ctx.writemem(a + 0x18, Buffer.from([0])); } };
    // Sawtooth on voice 1 of the window, about 490 Hz, sustain 15, volume 15.
    const tone = async (base) => {
      await silence();
      await ctx.writemem(base + 0x05, Buffer.from([0x00, 0xf0]));
      await ctx.writemem(base + 0x18, Buffer.from([0x0f]));
      await ctx.writemem(base, Buffer.from([0x00, 0x20, 0x00, 0x08, 0x21]));
      await ctx.sleep(100);
      const { pcm, lost } = await captureAudio(ctx, host, 500);
      const l = stereoLevels(pcm);
      return { left: Math.round(l.left), right: Math.round(l.right), leftDown: +attenuationDb(l, 'left').toFixed(1), rightDown: +attenuationDb(l, 'right').toFixed(1), lost };
    };
    const go = async (v) => {
      await ctx.writemem(0xcf00, Buffer.from([v]));
      await ctx.waitByte(0xcf01, (b) => b === v + 1, { firstDelayMs: 300, timeoutMs: 30000 });
    };

    const s0 = await stores();
    const recipe = { 'SID Addressing': { 'Auto Address Mirroring': 'Disabled', 'UltiSID Range Split': '1/4 (A7,A8)', 'UltiSID 1 Address': '$D400', 'UltiSID 2 Address': '$D420', 'SID Socket 1 Address': 'Unmapped', 'SID Socket 2 Address': 'Unmapped', 'Ext DualSID Range Split': 'Off' }, 'Audio Mixer': { 'Pan UltiSID 1': 'Left 5', 'Pan UltiSID 2': 'Right 5' } };
    const files = {
      [`i${RUN}.cfg`]: cfgText({ 'Audio Mixer': { 'Pan UltiSID 2': 'Right 5', 'Pan UltiSID 1': 'Bogus' } }),
      [`p${RUN}.cfg`]: cfgText({ 'Audio Mixer': { 'Pan UltiSID 2': 'Right 5' } }),
      [`u${RUN}.cfg`]: cfgText({ 'No Such Store': { Foo: '1' }, 'Audio Mixer': { 'Pan UltiSID 2': 'Right 5' } }),
      [`g${RUN}.cfg`]: cfgText(recipe),
      [`r${RUN}.cfg`]: cfgText(s0),
    };
    const leftover = makeScratch(host, '/Temp');
    ctx.check('scratch folder on /Temp', leftover !== false, 'cannot create /Temp scratch folder');
    const obs = { files: Object.fromEntries(Object.entries(files).map(([n, t]) => [n, t.split('\n').length - 1 + ' lines'])) };
    // Recorded by reference before the first phase, so that a run that fails part-way keeps what it measured.
    ctx.observe('phases', obs);
    try {
      for (const [n, text] of Object.entries(files)) {
        const local = path.join(ctx.workDir, n);
        fs.writeFileSync(local, text);
        try { ftp(host, ['-T', local, `ftp://${host}/Temp/${SCRATCH_DIR}/${n}`]); } finally { fs.rmSync(local, { force: true }); }
      }
      const names = Object.keys(files).map((n) => `/Temp/${SCRATCH_DIR}/${n}`);
      await ctx.writemem(0xcf00, Buffer.from([0, 0]));
      await ctx.runPrg(loadConfigProgram(names));
      await ctx.waitByte(0xcf01, (b) => b === 0x41, { firstDelayMs: 1500, timeoutMs: 20000 });
      const slot = async (i) => { const s = parseSlot(await ctx.readmem(0xc000 + 128 * i, 128)); return { status: s.status, log: s.resp, timeout: s.timeout }; };

      obs.c0before = await tone(0xd420);
      await go(0x41);
      obs.c0 = await slot(0);
      obs.c0after = await tone(0xd420);
      obs.c0pan2InRam = await ctx.configGet('Audio Mixer', 'Pan UltiSID 2');
      await ctx.configSet('Audio Mixer', 'Pan UltiSID 2', 'Center');
      const s1 = await stores();
      obs.c1before = await tone(0xd420);
      await go(0x42);
      obs.c1 = await slot(1);
      obs.c1after = await tone(0xd420);
      const s2 = await stores();
      obs.c1changed = changedItems(s1, s2);
      obs.c1pan2 = s2['Audio Mixer']['Pan UltiSID 2'];
      await go(0x43);
      obs.c2 = await slot(2);
      await silence();
      await go(0x44);
      obs.c3 = await slot(3);
      const m = await ctx.readmem(0xca00, 64);
      obs.c3matrix = Array.from({ length: 8 }, (_, i) => [...m.subarray(8 * i, 8 * i + 8)]);
      const s3 = await stores();
      obs.c3mismatch = Object.entries(recipe).flatMap(([st, items]) => Object.entries(items).filter(([k, v]) => s3[st][k] !== v).map(([k, v]) => `${st}/${k}: ${s3[st][k]} (file ${v})`));
      obs.c3tone1 = await tone(0xd400);
      obs.c3tone2 = await tone(0xd420);
      await silence();
      await ctx.writemem(0xcf00, Buffer.from([0x45]));
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 500, timeoutMs: 30000 });
      obs.c4 = await slot(4);
      const s4 = await stores();
      obs.c4changed = changedItems(s0, s4);
      obs.c4tone1 = await tone(0xd400);
      await silence();
    } finally {
      const left = removeScratch(host, '/Temp', Object.keys(files), leftover || []);
      ctx.check('cleanup /Temp scratch folder', left.length === 0, `left: ${left.join(', ')}`);
    }
    ctx.artifact('loadconfig.json', obs);

    const present = (t) => Math.max(t.left, t.right) > TONE_RMS;
    const hardRight = (t) => t.leftDown >= HARD_DB && t.right > TONE_RMS, hardLeft = (t) => t.rightDown >= HARD_DB && t.left > TONE_RMS;
    const notHard = (t) => present(t) && Math.abs(t.leftDown) < NOT_HARD_DB;
    ctx.expect('pan', `hard: far channel >= ${HARD_DB} dB down, near channel RMS > ${TONE_RMS}; not hard: |L-R| < ${NOT_HARD_DB} dB`);
    ctx.check('precondition: UltiSID 2 tone centred before c0 and before c1', notHard(obs.c0before) && notHard(obs.c1before), JSON.stringify([obs.c0before, obs.c1before]));

    // MSID-035
    ctx.check('c0 (one invalid line): status 89', /^89/.test(obs.c0.status), JSON.stringify(obs.c0), 'MSID-035');
    ctx.check('c0: no store applied, UltiSID 2 stays centred while the program runs', notHard(obs.c0after), JSON.stringify(obs.c0after), 'MSID-035');
    ctx.check('c1 (valid): status 00,OK and the pan takes effect while the program runs', obs.c1.status === '00,OK' && hardRight(obs.c1after), JSON.stringify([obs.c1, obs.c1after]), 'MSID-035');
    const unknownLine = "Line 1: Store name 'No Such Store' not found; section ignored.";
    ctx.check('c2 (unknown store): status 00,OK, the log names the store', obs.c2.status === '00,OK' && obs.c2.log.includes(unknownLine), JSON.stringify(obs.c2), 'MSID-035');
    // MSID-027
    ctx.check('c1: only Pan UltiSID 2 changed, to Right 5, in SID Addressing and Audio Mixer', JSON.stringify(obs.c1changed) === JSON.stringify(['Audio Mixer/Pan UltiSID 2']) && obs.c1pan2 === 'Right 5', JSON.stringify([obs.c1changed, obs.c1pan2]), 'MSID-027');
    ctx.check('c1: UltiSID 2 tone hard right in the stream', hardRight(obs.c1after), JSON.stringify(obs.c1after), 'MSID-027');
    // MSID-022
    ctx.check('c3 (recipe): status 00,OK and REST reports every listed value', obs.c3.status === '00,OK' && obs.c3mismatch.length === 0, JSON.stringify([obs.c3, obs.c3mismatch]), 'MSID-022');
    ctx.check('c3: the 8 windows are 8 SIDs (ENV3 identity, measured by the program after LOAD_CONFIG)', identityMatrix(obs.c3matrix), JSON.stringify(obs.c3matrix), 'MSID-022');
    ctx.check('c3: UltiSID 1 tone hard left, UltiSID 2 tone hard right', hardLeft(obs.c3tone1) && hardRight(obs.c3tone2), JSON.stringify([obs.c3tone1, obs.c3tone2]), 'MSID-022');
    // MSID-038
    ctx.check('c4 (restore file from REST GET): status 00,OK and both stores equal the install-time values', obs.c4.status === '00,OK' && obs.c4changed.length === 0, JSON.stringify([obs.c4, obs.c4changed]), 'MSID-038');
    ctx.check('c4: UltiSID 1 tone centred again (the restored pan is in effect)', notHard(obs.c4tone1), JSON.stringify(obs.c4tone1), 'MSID-038');
  },
};
