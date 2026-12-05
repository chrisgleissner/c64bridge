import { test } from 'node:test';
import assert from 'node:assert/strict';
import { vicDifferences, byteDifferences } from '../scripts/hil/knowledge/cases/reu-overlay.mjs';

test('compares every byte and only excludes changing VIC bits', () => {
  assert.deepEqual(byteDifferences(Buffer.from([1, 2, 3]), Buffer.from([1, 9, 3])), [1]);
  assert.throws(() => byteDifferences(Buffer.alloc(2), Buffer.alloc(3)));
  const before = Buffer.alloc(47), after = Buffer.alloc(47);
  after[0x11] = 0x80; after[0x12] = 1; after[0x13] = 2; after[0x14] = 3; after[0x1e] = 4; after[0x1f] = 5;
  assert.deepEqual(vicDifferences(before, after), []);
  after[0x11] |= 1; after[0x20] = 1;
  assert.deepEqual(vicDifferences(before, after), [0x11, 0x20]);
});

test('overlay primes the stash target and turbo requires a delivered fetch on every run', async () => {
  const { default: reu } = await import('../scripts/hil/knowledge/cases/reu-overlay.mjs');
  const programs = [], checks = [];
  let fetchValue = 0xa5;
  let staleStash = false;
  const ctx = {
    configSet: async () => {}, runPrg: async p => programs.push(p), waitByte: async () => {},
    rest: async () => ({ json: { 'U64 Specific Settings': { 'Turbo Control': {}, 'CPU Speed': {} } } }),
    readmem: async (addr, length) => {
      if (addr === 0xc000 && length === 0x45f) {
        const b = Buffer.alloc(length);
        for (let i = 0; i < 256; i++) b[0x100 + i] = i ^ 0xa5;
        if (staleStash) {
          b.fill(0x5a, 0x200, 0x400);
          b[0x2ff] = b[0x3ff] = 0;
        }
        return b;
      }
      if (addr === 0xc000) return Buffer.from([fetchValue]);
      return Buffer.from([0, 0, 15, 0, 0]);
    },
    observe: () => {}, check: (...args) => checks.push(args),
  };
  await reu.run(ctx);
  assert.match(programs[0], /lda #\$5a\s+ldx #0\s+\w+: sta \$c500,x[\s\S]*?lda #\$00\s+sta \$df02\s+lda #\$c5\s+sta \$df03[\s\S]*?lda #\$02\s+sta \$df05[\s\S]*?lda #\$90\s+sta \$df01[\s\S]*?lda #\$d0\s+sta \$df03/);
  assert.match(programs[1], /lda #\$a5\s+sta \$c020[\s\S]*?lda #\$20\s+sta \$df02[\s\S]*?loop: lda #\$5a\s+sta \$c000[\s\S]*?lda #\$91\s+sta \$df01/);
  assert.equal(checks.find(c => c[3] === 'REU-089')[1], true);
  fetchValue = 0x5a;
  checks.length = 0;
  await reu.run(ctx);
  const check = checks.find(c => c[3] === 'REU-089');
  assert.equal(check[1], false);
  assert.match(check[2], /90/);
  fetchValue = 0xa5;
  staleStash = true;
  checks.length = 0;
  await reu.run(ctx);
  assert.equal(checks.find(c => c[3] === 'REU-083')[1], false);
});
