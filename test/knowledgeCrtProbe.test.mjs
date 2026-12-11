import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assemble } from '../scripts/hil/knowledge/device.mjs';
import { CLASSES, RAM_AT, classImage, probeBlob, crtFile, decodeProbe, expectedDevices, probePrg } from '../scripts/hil/knowledge/crtProbe.mjs';

test('crtFile: header fields at the offsets the firmware reads (type 0x16, EXROM 0x18, GAME 0x19, subtype 0x1A) and CHIP packets', () => {
  const f = crtFile({ type: 32, subtype: 1, exrom: 1, game: 0, chips: [{ bank: 2, load: 0xa000, data: Buffer.alloc(0x2000, 7) }] });
  assert.equal(f.subarray(0, 16).toString('latin1'), 'C64 CARTRIDGE   ');
  assert.equal(f.readUInt32BE(0x10), 0x40);
  assert.deepEqual([f.readUInt16BE(0x16), f[0x18], f[0x19], f[0x1a]], [32, 1, 0, 1]);
  assert.equal(f.subarray(0x40, 0x44).toString('latin1'), 'CHIP');
  assert.deepEqual([f.readUInt32BE(0x44), f.readUInt16BE(0x4a), f.readUInt16BE(0x4c), f.readUInt16BE(0x4e)], [0x2010, 2, 0xa000, 0x2000]);
  assert.equal(f.length, 0x40 + 0x10 + 0x2000);
});

test('every class image assembles; ROML images start with the CBM80 signature, the EasyFlash ROMH holds its vectors at $1FFA', async () => {
  for (const cls of Object.keys(CLASSES)) {
    const f = await classImage(cls, assemble);
    const rom = f.subarray(0x50, 0x50 + 0x2000);
    if (cls === 'ef1' || cls === 'efOther') {
      const romh = f.subarray(0x40 + 0x10 + 0x2000 + 0x10);
      assert.equal(romh.readUInt16LE(0x1ffc), 0xe000);
      assert.equal(romh[0], 0x78); // sei
    } else assert.deepEqual([...rom.subarray(4, 9)], [0xc3, 0xc2, 0xcd, 0x38, 0x30]);
  }
  assert.ok((await assemble(probePrg())).prg.length > 100);
});

test('expected devices per class follow the served table: DEXX takes ACIA at $DE00 only, DFXX takes ACIA at $DF00, REU, UCI and sampler, an ACIA at $DF80 always stays', () => {
  const on = { acia: false, reu: true, sampler: true, uciDF1C: true, uciDE1C: false };
  assert.deepEqual(expectedDevices('dexx', 0xde00), { ...on, acia: false });
  assert.equal(expectedDevices('dexx', 0xdf00).acia, true);
  const d = expectedDevices('dfxx', 0xdf00);
  assert.deepEqual([d.acia, d.reu, d.uciDF1C, d.sampler], [false, false, false, false]);
  assert.equal(expectedDevices('dfxx', 0xde00).acia, true);
  assert.equal(expectedDevices('dfxx', 0xdf80).acia, true);
  assert.equal(expectedDevices('io', 0xdf80).acia, true);
  assert.deepEqual(expectedDevices('ef1', 0xdf80), { acia: true, reu: true, sampler: false, uciDF1C: false, uciDE1C: true });
  assert.equal(expectedDevices('efOther', 0xdf80).reu, false);
  assert.equal(expectedDevices(null, 0xde00).acia, true);
  assert.equal(expectedDevices(null, null).acia, false);
  assert.equal(expectedDevices(null, null, { uciSetting: 'Disabled' }).uciDF1C, false);
  assert.equal(expectedDevices('c128s2', null, { uciSetting: 'Disabled' }).uciDF1C, true);
  assert.equal(expectedDevices(null, 0xdf00, { reuCfg: false }).reu, false);
});

test('decodeProbe reads the result bytes', () => {
  const b = Buffer.alloc(0x100);
  b[0] = 0x10; b[1] = 0x1e; b[2] = 0x0e; b[0x44] = 1; b[0x45] = 2; b[0x46] = 3; b[0x47] = 4; b[0x21] = 16; b[0x30] = 64; b[0x31] = 64; b[0x32] = 64;
  assert.deepEqual([decodeProbe(b).acia, decodeProbe(b).reu, decodeProbe(b).uciDF1C, decodeProbe(b).uciDE1C, decodeProbe(b).sampler], [true, true, true, false, true]);
  b[0] = 0xff; // RAM that echoes the $FF written to the status register is not an ACIA
  assert.equal(decodeProbe(b).acia, false);
  b[0x46] = 0;
  assert.equal(decodeProbe(b).reu, false);
});

test('the probe runs from RAM: the cartridge ROM holds a loader and the probe bytes, no I/O access', async () => {
  const blob = await probeBlob(assemble, 0xdf00);
  assert.ok(blob.length > 100 && blob.length <= 512);
  const f = await classImage('dfxx', assemble, 0xdf00);
  const rom = f.subarray(0x50, 0x50 + 0x2000);
  // the ROM code before the blob is the loader only: it must not touch $DF00-$DFFF
  const loader = rom.subarray(9, rom.indexOf(blob.subarray(0, 8)));
  for (let i = 0; i + 2 < loader.length; i++) assert.ok(!(loader[i + 2] === 0xdf && [0x8d, 0xad, 0x9d, 0xbd].includes(loader[i])), `loader touches $DFxx at ${i}`);
  assert.ok(RAM_AT === 0x0800);
  assert.ok(rom.includes(blob));
});

test('expected devices for every class and mapping follow the served table', () => {
  // [class, ACIA base] -> acia, reu, sampler, uciDF1C, uciDE1C
  const rows = [
    ['normal', 0xde00, true, true, true, true, false],
    ['io', 0xde00, false, false, false, false, false],
    ['io', 0xdf00, false, false, false, false, false],
    ['io', 0xdf80, true, false, false, false, false],
    ['ef1', 0xde00, false, true, false, false, true],
    ['ef1', 0xdf00, false, true, false, false, true],
    ['efOther', 0xde00, false, false, false, false, true],
    ['efOther', 0xdf80, true, false, false, false, true],
    ['fc3s1', 0xde00, false, true, false, true, false],
    ['fc3s1', 0xdf00, false, true, false, true, false],
    ['fc3s1', 0xdf80, true, true, false, true, false],
    ['c128s1', 0xdf00, false, true, false, true, false],
    ['c128s2', 0xde00, true, true, false, true, false],
    ['c128s2', 0xdf00, false, true, false, true, false],
  ];
  for (const [cls, base, acia, reu, sampler, df, de] of rows) {
    assert.deepEqual(expectedDevices(cls, base), { acia, reu, sampler, uciDF1C: df, uciDE1C: de }, `${cls} ${base.toString(16)}`);
  }
  assert.equal(expectedDevices('efOther', null, { uciSetting: 'Disabled' }).uciDE1C, true);
  assert.equal(expectedDevices('c128s1', null, { uciSetting: 'Disabled' }).uciDF1C, true);
  assert.equal(expectedDevices('fc3s1', null, { uciSetting: 'Disabled' }).uciDF1C, false);
});

test('decodeProbe: the sampler needs all three counts, and each class has a table row', () => {
  const b = Buffer.alloc(0x100);
  b[0x30] = 64; b[0x31] = 64; b[0x32] = 64;
  assert.equal(decodeProbe(b).sampler, true);
  for (const i of [0x30, 0x31, 0x32]) { const c = Buffer.from(b); c[i] = 63; assert.equal(decodeProbe(c).sampler, false); }
  assert.deepEqual(Object.keys(CLASSES).sort(), ['c128s1', 'c128s2', 'dexx', 'dfxx', 'ef1', 'efOther', 'fc3s1', 'io', 'normal']);
  assert.deepEqual(CLASSES.io.prohibit.sort(), ['aciaDE', 'aciaDF', 'reu', 'sampler', 'uciDF']);
});
