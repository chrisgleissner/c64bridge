// SID address decoding on a C64 Ultimate (two ARMSID-class chips in the sockets) and an Ultimate 64 Elite (one 6581 in
// Socket 1, Socket 2 empty), checked against the decoder model of ../sidAddressing.mjs and the served labels
// (data/ultimate/multisid.md "Address rules", data/ultimate/hardware.md "Multiple SIDs"):
//   configuration: items, value lists and defaults of the stores SID Addressing, Audio Mixer, UltiSID Configuration and
//     SID Sockets Configuration (REST);
//   defaults: with the default layout (all four decoders at $D400, mirroring on) one gate-on write reaches every chip
//     (the decoders are then separated and ENV3 is read), and a write through $D7E0 reaches $D400;
//   splits: ENV3 identity over the windows of each served UltiSID Range Split example;
//   mirroring: for five layouts, every 32-byte slot of $D400-$D7FF that the model decodes is gated, and the windows that
//     read $FF must equal the windows the model predicts;
//   Ext DualSID Range Split: ENV3 over the 10-SID map (9 windows with one socket chip) for each of A5-A9.
// A write is only made to addresses the model decodes. All settings are runtime-only and restored by the runner.
import { BASIC_STUB, HOSTS } from '../device.mjs';
import { DELAY, identityMatrix, matrixRow } from './multisid-matrix.mjs';
import { addressLabels, collisions, decoders, hits, reached, windows } from '../sidAddressing.mjs';

const hex = (n) => n.toString(16);
const ADDRESSING = 'SID Addressing';
const ITEMS = ['SID Socket 1 Address', 'SID Socket 2 Address', 'Ext DualSID Range Split', 'UltiSID 1 Address', 'UltiSID 2 Address', 'UltiSID Range Split', 'Paddle Override', 'Auto Address Mirroring'];
const SPLIT_LABELS = ['Off', '1/2 (A5)', '1/2 (A6)', '1/2 (A7)', '1/2 (A8)', '1/4 (A5,A6)', '1/4 (A5,A8)', '1/4 (A7,A8)'];
const DETECTED = ['None', '6581', '8580', 'FPGASID', 'SwinSID Ultimate', 'ARMSID', 'ARM2SID', 'SidFx', 'FPGASID Dukestah', 'PDsid', 'SIDKick (Teensy)', 'SIDKick Pico'];
const CURVES = ['8580 Lo', '8580 Hi', '6581', '6581 Alt', 'U2 Low', 'U2 Mid', 'U2 High'];
const MIXER_SID = ['Vol UltiSid 1', 'Vol UltiSid 2', 'Vol Socket 1', 'Vol Socket 2', 'Pan UltiSID 1', 'Pan UltiSID 2', 'Pan Socket 1', 'Pan Socket 2'];
const MIXER_SAMPLER = ['Vol Sampler L', 'Vol Sampler R', 'Pan Sampler L', 'Pan Sampler R'];

/** Program of one ENV3 row per gate address: silence `listed`, gate through `gate`, store ENV3 of `listed` at `out + 8 i`. */
export function rowsProgram(listed, gates, out = 0xc100) {
  const rows = gates.map((g, i) => matrixRow(listed, g, out + 8 * i)).join('\n');
  return `${BASIC_STUB}
start: sei
 lda #0
 sta $c0ff
${rows}
 lda #$a5
 sta $c0ff
hold: jmp hold
${DELAY}`;
}

/** The 32-byte slots in $D400-$D7FF and the listed DE00 window that `settings` decodes: the addresses a probe may write. */
export function decodedSlots(settings, listed) {
  const list = decoders(settings);
  const out = [];
  for (let a = 0xd400; a <= 0xd7e0; a += 0x20) if (hits(list, a).length) out.push(a);
  for (const w of listed) if (w >= 0xde00 && hits(list, w).length && !out.includes(w)) out.push(w);
  return out;
}

/** Items of an { item: { values, default } } map that differ from the expected value list. */
export function listMismatch(info, item, expected) {
  const got = info[item]?.values;
  return JSON.stringify(got) === JSON.stringify(expected) ? '' : `${item}: ${JSON.stringify(got)}`;
}

const LAYOUTS = {
  M1: { note: 'UltiSID 1 $D400, UltiSID 2 $D420 (only A5 differs)', set: { 'UltiSID Range Split': 'Off', 'UltiSID 1 Address': '$D400', 'UltiSID 2 Address': '$D420', 'SID Socket 1 Address': 'Unmapped', 'SID Socket 2 Address': 'Unmapped', 'Ext DualSID Range Split': 'Off' } },
  M2: { note: 'UltiSID 1 $D400, UltiSID 2 $D440 (only A6 differs)', set: { 'UltiSID Range Split': 'Off', 'UltiSID 1 Address': '$D400', 'UltiSID 2 Address': '$D440', 'SID Socket 1 Address': 'Unmapped', 'SID Socket 2 Address': 'Unmapped', 'Ext DualSID Range Split': 'Off' } },
  M3: { note: 'UltiSID 1 and 2 $D400, Socket 1 $D480 (only A7 differs)', set: { 'UltiSID Range Split': 'Off', 'UltiSID 1 Address': '$D400', 'UltiSID 2 Address': '$D400', 'SID Socket 1 Address': '$D480', 'SID Socket 2 Address': 'Unmapped', 'Ext DualSID Range Split': 'Off' } },
  M4: { note: 'UltiSID 1 $D400, UltiSID 2 $D420, Socket 1 $DE00 (A9 differs, but $DE00 is outside $D400-$D7FF)', set: { 'UltiSID Range Split': 'Off', 'UltiSID 1 Address': '$D400', 'UltiSID 2 Address': '$D420', 'SID Socket 1 Address': '$DE00', 'SID Socket 2 Address': 'Unmapped', 'Ext DualSID Range Split': 'Off' } },
  M5: { note: 'UltiSID 1 $D400, UltiSID 2 $D420, UltiSID Range Split 1/2 (A7): the split bit is no care bit', set: { 'UltiSID Range Split': '1/2 (A7)', 'UltiSID 1 Address': '$D400', 'UltiSID 2 Address': '$D420', 'SID Socket 1 Address': 'Unmapped', 'SID Socket 2 Address': 'Unmapped', 'Ext DualSID Range Split': 'Off' } },
};

export default {
  assertions: ['A:MSID-002', 'A:MSID-003', 'A:MSID-004', 'A:MSID-006', 'A:MSID-014', 'A:MSID-015', 'A:MSID-016', 'A:MSID-017', 'A:MSID-019', 'A:MSID-040', 'A:MSID-045', 'A:SMP-036'],
  targets: ['c64u', 'u64'],
  needs: ['config:SID Addressing'],
  description: 'SID address decoding: configuration items and value lists, default layout, UltiSID splits, Auto Address Mirroring rule and Ext DualSID Range Split against the decoder model, by ENV3',
  timeoutMs: 1200000,
  async run(ctx) {
    const host = HOSTS[ctx.target];
    ctx.observe('host', host);
    // ---- configuration (no change) ----
    const info = async (cat, names) => {
      const out = {};
      for (const n of names) {
        const r = await ctx.rest('GET', `/v1/configs/${encodeURIComponent(cat)}/${encodeURIComponent(n)}`);
        const v = r.json?.[cat]?.[n];
        out[n] = v && typeof v === 'object' ? v : { missing: r.status };
      }
      return out;
    };
    const store = async (cat) => Object.keys((await ctx.rest('GET', `/v1/configs/${encodeURIComponent(cat)}`)).json?.[cat] ?? {});
    const addressingItems = await store(ADDRESSING);
    const a = await info(ADDRESSING, ITEMS);
    const mixerItems = await store('Audio Mixer');
    const ultiItems = await store('UltiSID Configuration');
    const sockItems = await store('SID Sockets Configuration');
    const u = await info('UltiSID Configuration', ultiItems);
    const det = await info('SID Sockets Configuration', ['SID Detected Socket 1', 'SID Detected Socket 2']);
    ctx.observe('storeSIDAddressing', addressingItems);
    ctx.observe('storeAudioMixer', mixerItems);
    ctx.observe('storeUltiSIDConfiguration', ultiItems);
    ctx.observe('storeSIDSocketsConfiguration', sockItems);
    ctx.observe('detected', [det['SID Detected Socket 1'].current, det['SID Detected Socket 2'].current]);
    ctx.observe('defaults', Object.fromEntries(ITEMS.map((i) => [i, a[i].default])));
    ctx.check('store SID Addressing holds exactly the eight listed items; Auto Address Mirroring defaults to Enabled', JSON.stringify([...addressingItems].sort()) === JSON.stringify([...ITEMS].sort()) && a['Auto Address Mirroring'].default === 'Enabled', JSON.stringify({ addressingItems, default: a['Auto Address Mirroring'].default }), 'MSID-002');
    const labels = addressLabels();
    const addrItems = ['SID Socket 1 Address', 'SID Socket 2 Address', 'UltiSID 1 Address', 'UltiSID 2 Address'];
    const badLabels = addrItems.map((i) => listMismatch(a, i, labels)).filter(Boolean);
    ctx.check('the four address items accept exactly Unmapped, $D400-$D7E0 and $DE00-$DFE0 in steps of $20 (49 labels)', badLabels.length === 0 && labels.length === 49, badLabels.join('; '), ['MSID-003', 'MSID-015']);
    ctx.check('UltiSID Range Split values: Off, 1/2 (A5), 1/2 (A6), 1/2 (A7), 1/2 (A8), 1/4 (A5,A6), 1/4 (A5,A8), 1/4 (A7,A8)', !listMismatch(a, 'UltiSID Range Split', SPLIT_LABELS), listMismatch(a, 'UltiSID Range Split', SPLIT_LABELS), 'MSID-016');
    ctx.check('Ext DualSID Range Split values: Off, A5 to A9', !listMismatch(a, 'Ext DualSID Range Split', ['Off', 'A5', 'A6', 'A7', 'A8', 'A9']), listMismatch(a, 'Ext DualSID Range Split', ['Off', 'A5', 'A6', 'A7', 'A8', 'A9']), 'MSID-017');
    ctx.check('defaults: all four decoders $D400, both splits Off, Auto Address Mirroring Enabled', addrItems.every((i) => a[i].default === '$D400') && a['UltiSID Range Split'].default === 'Off' && a['Ext DualSID Range Split'].default === 'Off' && a['Auto Address Mirroring'].default === 'Enabled', JSON.stringify(Object.fromEntries(ITEMS.map((i) => [i, a[i].default]))), 'MSID-014');
    ctx.check('Audio Mixer holds Vol and Pan items for UltiSID 1, UltiSID 2, Socket 1 and Socket 2', MIXER_SID.every((i) => mixerItems.includes(i)), JSON.stringify(mixerItems.filter((i) => !MIXER_SID.includes(i))), 'MSID-004');
    ctx.check('Audio Mixer holds Vol Sampler L, Vol Sampler R, Pan Sampler L, Pan Sampler R', MIXER_SAMPLER.every((i) => mixerItems.includes(i)), JSON.stringify(mixerItems), 'SMP-036');
    const ultiWant = {
      'UltiSID 1 Filter Curve': CURVES, 'UltiSID 2 Filter Curve': CURVES, 'UltiSID 1 Filter Resonance': ['Low', 'High'], 'UltiSID 2 Filter Resonance': ['Low', 'High'],
      'UltiSID 1 Combined Waveforms': ['6581', '8580'], 'UltiSID 2 Combined Waveforms': ['6581', '8580'], 'UltiSID 1 Digis Level': ['Off', 'Low', 'Medium', 'High'], 'UltiSID 2 Digis Level': ['Off', 'Low', 'Medium', 'High'],
    };
    const ultiDefault = { 'Filter Curve': '8580 Lo', 'Filter Resonance': 'Low', 'Combined Waveforms': '6581', 'Digis Level': 'Medium' };
    const badUlti = Object.entries(ultiWant).filter(([i, v]) => JSON.stringify(u[i]?.values) !== JSON.stringify(v) || u[i]?.default !== ultiDefault[i.replace(/^UltiSID \d /, '')]).map(([i]) => `${i}: ${JSON.stringify(u[i])}`);
    ctx.check('UltiSID Configuration: per UltiSID the filter curves, resonance, combined waveforms and digis levels with the served values and defaults', badUlti.length === 0 && ultiItems.length === 8, badUlti.join('; '), 'MSID-045');
    await ctx.configSet('UltiSID Configuration', 'UltiSID 1 Filter Curve', '6581');
    await ctx.configSet('UltiSID Configuration', 'UltiSID 2 Filter Curve', 'U2 High');
    const curves = [await ctx.configGet('UltiSID Configuration', 'UltiSID 1 Filter Curve'), await ctx.configGet('UltiSID Configuration', 'UltiSID 2 Filter Curve')];
    ctx.check('the two UltiSIDs hold different filter curves at the same time', curves[0] === '6581' && curves[1] === 'U2 High', JSON.stringify(curves), 'MSID-045');
    const detectedOk = ['SID Detected Socket 1', 'SID Detected Socket 2'].every((i) => JSON.stringify(det[i].values) === JSON.stringify(DETECTED) && DETECTED.includes(det[i].current));
    ctx.check('SID Detected Socket 1 and 2 offer the twelve chip names and report one of them', detectedOk, JSON.stringify(det), 'MSID-040');

    // ---- ENV3 behaviour ----
    await ctx.configSet('U64 Specific Settings', 'Turbo Control', 'Off');
    const sockets = ctx.target === 'u64' ? [1] : [1, 2];
    for (const n of sockets) await ctx.configSet('SID Sockets Configuration', `SID Socket ${n}`, 'Enabled');
    const chipsAt = ctx.target === 'u64' ? ['SID Socket 1'] : ['SID Socket 1', 'SID Socket 2'];
    const detectedNow = [await ctx.configGet('SID Sockets Configuration', 'SID Detected Socket 1'), await ctx.configGet('SID Sockets Configuration', 'SID Detected Socket 2')];
    ctx.observe('socketsDetectedWhenEnabled', detectedNow);
    const apply = async (s) => { for (const [k, v] of Object.entries(s)) await ctx.configSet(ADDRESSING, k, v); };
    const settingsOf = async () => Object.fromEntries(await Promise.all(['Auto Address Mirroring', 'UltiSID Range Split', 'UltiSID 1 Address', 'UltiSID 2 Address', 'SID Socket 1 Address', 'SID Socket 2 Address', 'Ext DualSID Range Split'].map(async (k) => [k, await ctx.configGet(ADDRESSING, k)])));
    const run = async (listed, gates) => {
      await ctx.runPrg(rowsProgram(listed, gates));
      await ctx.waitByte(0xc0ff, (b) => b === 0xa5, { firstDelayMs: 2000, timeoutMs: 20000 + 1500 * gates.length });
      const m = await ctx.readmem(0xc100, 8 * gates.length);
      const rows = gates.map((_, i) => [...m.subarray(8 * i, 8 * i + listed.length)]);
      for (const w of listed) { await ctx.writemem(w + 0x12, Buffer.from([0])); await ctx.writemem(w + 0x18, Buffer.from([0])); }
      return rows;
    };
    const FF = (vec) => vec.map((v) => v === 255);

    // Default layout: one write reaches every chip (MSID-014) and mirrors through $D7E0 (MSID-003).
    for (const [item, spec] of Object.entries(a)) if (['SID Socket 1 Address', 'SID Socket 2 Address', 'UltiSID 1 Address', 'UltiSID 2 Address', 'UltiSID Range Split', 'Ext DualSID Range Split', 'Auto Address Mirroring'].includes(item)) await ctx.configSet(ADDRESSING, item, spec.default);
    await ctx.runPrg(`${BASIC_STUB}
start: sei
 lda #0
 sta $c0ff
 lda #$00
 sta $d412
 sta $d413
 sta $d414
 sta $d418
 jsr delay
 lda #$ff
 sta $d7ee
 lda #$3f
 sta $d7ef
 lda #0
 sta $d7f3
 lda #$f0
 sta $d7f4
 lda #$0f
 sta $d7f8
 lda #$21
 sta $d7f2
 jsr delay
 lda #$a5
 sta $c0ff
hold: jmp hold
${DELAY}`);
    await ctx.waitByte(0xc0ff, (b) => b === 0xa5, { firstDelayMs: 2000, timeoutMs: 15000 });
    // The write went to $D7F2 etc. (mirrors of $D412...). Separate the decoders and read every chip.
    const separate = { 'Auto Address Mirroring': 'Disabled', 'UltiSID Range Split': 'Off', 'UltiSID 1 Address': '$D400', 'UltiSID 2 Address': '$D420', 'SID Socket 1 Address': '$D440', 'SID Socket 2 Address': '$D460', 'Ext DualSID Range Split': 'Off' };
    await apply(separate);
    const heardWindows = [0xd400, 0xd420, 0xd440, ...(ctx.target === 'u64' ? [] : [0xd460])];
    const heard = [];
    for (const w of heardWindows) heard.push((await ctx.readmem(w + 0x1c, 1))[0]);
    for (const w of heardWindows) { await ctx.writemem(w + 0x12, Buffer.from([0])); await ctx.writemem(w + 0x18, Buffer.from([0])); }
    await ctx.sleep(500);
    const released = [];
    for (const w of heardWindows) released.push((await ctx.readmem(w + 0x1c, 1))[0]);
    ctx.observe('defaultLayoutGateAtD7F2', { windows: heardWindows.map(hex), heard, afterRelease: released });
    ctx.check('default layout: a gate-on written at $D7F2 (mirror of $D412) reaches UltiSID 1, UltiSID 2 and every socket chip: ENV3 $FF in each window once the decoders are separated, $00 after the gate-off', heard.every((v) => v === 255) && released.every((v) => v === 0), JSON.stringify({ heard, released }), ['MSID-003', 'MSID-014']);

    // UltiSID Range Split examples: ENV3 identity over each window set.
    const splitRows = {};
    for (const split of ['1/2 (A6)', '1/2 (A7)', '1/2 (A8)', '1/4 (A7,A8)']) {
      const s = { ...separate, 'UltiSID Range Split': split, 'SID Socket 1 Address': 'Unmapped', 'SID Socket 2 Address': 'Unmapped' };
      await apply(s);
      const listed = windows(s).map((x) => x.address);
      const rows = await run(listed, listed);
      splitRows[split] = { listed: listed.map(hex), rows };
      ctx.check(`UltiSID Range Split ${split}: the ${listed.length} windows ${listed.map(hex).join(' ')} are independent SIDs (ENV3 identity)`, identityMatrix(rows), JSON.stringify(rows), split === '1/4 (A7,A8)' ? ['MSID-016', 'MSID-006'] : 'MSID-016');
    }
    ctx.observe('splitRows', splitRows);

    // Auto Address Mirroring rule: every decoded 32-byte slot is gated; the windows that read $FF equal the model.
    const mirror = {};
    for (const [name, lay] of Object.entries(LAYOUTS)) {
      const base = { ...lay.set, 'Auto Address Mirroring': 'Enabled' };
      await apply(base);
      const settings = await settingsOf();
      const listed = [...new Set(windows(settings).map((x) => x.address))];
      const gates = decodedSlots(settings, listed);
      const rows = await run(listed, gates);
      const predicted = gates.map((g) => reached(settings, listed, g));
      const mismatches = gates.filter((g, i) => JSON.stringify(FF(rows[i])) !== JSON.stringify(predicted[i])).map((g) => hex(g));
      mirror[name] = { note: lay.note, listed: listed.map(hex), gates: gates.map(hex), rows, mismatches };
      ctx.check(`mirroring ${name} (${lay.note}): at each of the ${gates.length} decoded slots the windows that read $FF equal the rule's prediction`, mismatches.length === 0 && gates.length > 0, `slots ${mismatches.join(' ')} differ; listed ${listed.map(hex).join(' ')}`, 'MSID-019');
      if (name === 'M1') ctx.check('mirroring M1: all 32 slots of $D400-$D7FF are decoded and every one reaches one of the two windows (the map repeats through $D7FF)', gates.length === 32 && rows.every((r) => r.filter((v) => v === 255).length >= 1), JSON.stringify({ n: gates.length }), 'MSID-003');
    }
    ctx.observe('mirroring', mirror);

    // Ext DualSID Range Split in the 10-SID map (9 windows with one socket chip): the intended windows are those of the map
    // with Ext Off; a second half of a socket decoder that falls on another decoder's window makes them collide.
    const ext = {};
    const tenMap = { ...separate, 'UltiSID Range Split': '1/4 (A7,A8)', 'SID Socket 2 Address': ctx.target === 'u64' ? 'Unmapped' : '$D460' };
    const owners = windows(tenMap);
    const listed10 = owners.map((x) => x.address);
    for (const bit of ['A5', 'A6', 'A7', 'A8', 'A9']) {
      const s = { ...tenMap, 'Ext DualSID Range Split': bit };
      await apply(s);
      const rows = await run(listed10, listed10);
      const found = collisions(s, owners);
      ext[bit] = { collisions: found, identity: identityMatrix(rows), rows };
    }
    ctx.observe('extSplit', { listed: listed10.map(hex), ...ext });
    for (const [bit, e] of Object.entries(ext)) ctx.check(`Ext DualSID Range Split ${bit}, ${listed10.length} windows of the 10-SID map: ENV3 identity exactly when the decoder model finds no collision (${e.collisions.length ? `collides: ${e.collisions.map((c) => `${hex(c.address)} ${c.hits.join('+')}`).join(', ')}` : 'no collision'})`, e.identity === (e.collisions.length === 0), JSON.stringify({ identity: e.identity, rows: e.rows }), 'MSID-017');
    ctx.check('Ext DualSID Range Split A7, A8 and A9 collide with no window of the map; A6 does (ENV3)', ['A7', 'A8', 'A9'].every((b) => ext[b].identity) && !ext.A6.identity, JSON.stringify(Object.fromEntries(Object.entries(ext).map(([b, e]) => [b, e.identity]))), 'MSID-017');
    await apply({ ...separate, 'Auto Address Mirroring': 'Enabled', 'UltiSID 1 Address': '$D400', 'UltiSID 2 Address': '$D400', 'SID Socket 1 Address': '$D400', 'SID Socket 2 Address': '$D400' });
    await ctx.writemem(0xd418, Buffer.from([0]));
  },
};
