// GET_HWINFO ($04 $28) device 0 and 1 against the REST SID settings (data/ultimate/multisid.md, Detection, MSID-039),
// in three layouts: the 10-SID map with both sockets enabled, the same with SID Socket 2 disabled, and UltiSID Range
// Split Off. The expected device 1 list is the served rule applied to the settings REST reports in the run.
import { BASIC_STUB } from '../device.mjs';
import { parseSlot, uciProgram } from '../uci-asm.mjs';

/** Decodes a GET_HWINFO device 1 reply: a count, then 5 bytes per decoder. */
export function parseHwinfo1(bytes) {
  const b = [...bytes];
  const entries = [];
  for (let i = 1; i + 5 <= b.length; i += 5) entries.push({ address: b[i] | (b[i + 1] << 8), b3: b[i + 2], b4: b[i + 3], type: b[i + 4] });
  return { count: b[0], length: b.length, entries };
}

const addr = (v) => /^\$[0-9a-f]{4}$/i.test(v) ? parseInt(v.slice(1), 16) : null;

/**
 * The served rule for settings with `Auto Address Mirroring=Disabled`: UltiSID 1, UltiSID 2, then each socket whose
 * `SID Socket n` is Enabled; type 2 (UltiSID) or 4 (socket) when the decoder has no split, else 3 or 5; +128 always;
 * bytes 3-4 are $00.
 */
export function expectedHwinfo1(addressing, sockets) {
  const entries = [
    { address: addr(addressing['UltiSID 1 Address']), split: addressing['UltiSID Range Split'] !== 'Off', base: 2 },
    { address: addr(addressing['UltiSID 2 Address']), split: addressing['UltiSID Range Split'] !== 'Off', base: 2 },
    ...[1, 2].filter((n) => sockets[`SID Socket ${n}`] === 'Enabled')
      .map((n) => ({ address: addr(addressing[`SID Socket ${n} Address`]), split: addressing['Ext DualSID Range Split'] !== 'Off', base: 4 })),
  ].map((e) => ({ address: e.address, b3: 0, b4: 0, type: (e.base + (e.split ? 1 : 0)) | 128 }));
  return { count: entries.length, length: 1 + 5 * entries.length, entries };
}

const ITEMS = ['Auto Address Mirroring', 'UltiSID Range Split', 'UltiSID 1 Address', 'UltiSID 2 Address', 'Ext DualSID Range Split', 'SID Socket 1 Address', 'SID Socket 2 Address'];

export default {
  assertions: ['A:MSID-039', 'A:MSID-005', 'A:MSID-036'],
  targets: ['c64u', 'u64'],
  needs: ['config:SID Addressing'],
  description: 'UCI GET_HWINFO device 0 product and device 1 SID list against the REST SID settings in three layouts',
  timeoutMs: 120000,
  async run(ctx) {
    await ctx.configSet('C64 and Cartridge Settings', 'Command Interface', 'Enabled');
    await ctx.configSet('U64 Specific Settings', 'Turbo Control', 'Off');
    const tenMap = { 'Auto Address Mirroring': 'Disabled', 'UltiSID Range Split': '1/4 (A7,A8)', 'UltiSID 1 Address': '$D400', 'UltiSID 2 Address': '$D420', 'Ext DualSID Range Split': 'Off', 'SID Socket 1 Address': '$D440', 'SID Socket 2 Address': '$D460' };
    const layouts = [
      ['10-SID map, both sockets Enabled', {}, { 'SID Socket 1': 'Enabled', 'SID Socket 2': 'Enabled' }],
      ['10-SID map, SID Socket 2 Disabled', {}, { 'SID Socket 1': 'Enabled', 'SID Socket 2': 'Disabled' }],
      ['UltiSID Range Split Off, both sockets Enabled', { 'UltiSID Range Split': 'Off' }, { 'SID Socket 1': 'Enabled', 'SID Socket 2': 'Enabled' }],
    ];
    const results = [];
    for (const [name, change, sockets] of layouts) {
      for (const [item, value] of Object.entries({ ...tenMap, ...change })) await ctx.configSet('SID Addressing', item, value);
      for (const [item, value] of Object.entries(sockets)) await ctx.configSet('SID Sockets Configuration', item, value);
      const addressing = {}, enabled = {};
      for (const item of ITEMS) addressing[item] = await ctx.configGet('SID Addressing', item);
      for (const item of ['SID Socket 1', 'SID Socket 2']) enabled[item] = await ctx.configGet('SID Sockets Configuration', item);
      await ctx.runPrg(uciProgram([[0x04, 0x28, 0x00], [0x04, 0x28, 0x01]], { stub: BASIC_STUB }));
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 2000, timeoutMs: 20000 });
      const mem = await ctx.readmem(0xc000, 256);
      const d0 = parseSlot(mem.subarray(0, 128)), d1 = parseSlot(mem.subarray(128, 256));
      const got = parseHwinfo1(Buffer.from(d1.respHex, 'hex'));
      const want = expectedHwinfo1(addressing, enabled);
      results.push({ name, addressing, enabled, product: d0.resp, status: [d0.status, d1.status], respHex: d1.respHex, got, want });
    }
    ctx.observe('layouts', results);
    ctx.expect('layouts', 'device 0: the product string of /v1/info; device 1: count, then UltiSID 1, UltiSID 2, each enabled socket: address lo/hi, $00, $00, type (2/3 UltiSID, 4/5 socket) + 128');
    for (const r of results) {
      ctx.check(`${r.name}: device 0 returns the product string of REST /v1/info (${ctx.info.product})`, r.product === ctx.info.product && r.status[0] === '00,OK', JSON.stringify({ product: r.product, info: ctx.info.product, status: r.status[0] }), 'MSID-039');
      ctx.check(`${r.name}: device 1 list matches the REST settings`, r.status[1] === '00,OK' && JSON.stringify(r.got) === JSON.stringify(r.want), `got ${r.respHex} ${JSON.stringify(r.got)}; want ${JSON.stringify(r.want)}; status ${r.status[1]}`, ['MSID-039', 'MSID-005', 'MSID-036']);
    }
    // The served device example for the 10-SID map.
    ctx.check('10-SID map: device 1 begins 04 00D4.. 20D4.. 40D4.. 60D4..', /^0400d4.{6}20d4.{6}40d4.{6}60d4/.test(results[0].respHex), results[0].respHex, 'MSID-039');
  },
};
