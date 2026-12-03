// VICE 3.10 (x64sc) experiments for the REU facts of data/ultimate/reu.md. Each experiment runs a short program that does
// REU DMA and reads the result back from the REU image that VICE writes on exit (test/helpers/reuVice.mjs).
// The Ultimate side is taken from the model of reu.vhd in test/helpers/reuModel.mjs, which is a source reading and not a hardware result.
// The tests skip when x64sc is not installed.
import assert from "#test/assert";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { readDoc } from "../helpers/knowledgeDocs.mjs";
import { runBatch, viceAvailable } from "../helpers/reuVice.mjs";
import { ultimateOffset, ultimateVerifyMismatch } from "../helpers/reuModel.mjs";

const available = viceAvailable();
const DOC = readDoc("data/ultimate/reu.md");
const hex = (bytes) => bytes.map((b) => b.toString(16).padStart(2, "0")).join(" ");
const VERIFY_DATA = [0x11, 0x22, 0x33, 0xee, 0x55, 0x66, 0x77, 0x88]; // byte 3 differs from the REU seed
const VERIFY_SEED = [{ at: 0x100, bytes: [0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88] }];

const S = {
  wrap: { sizeKb: 1024, data: [1, 2, 3, 4, 5, 6, 7, 8], steps: [{ cmd: 0x90, c64: 0xc000, reu: 0x7fffc, len: 8 }] },
  small: { sizeKb: 256, data: [0xa1, 0xb2], steps: [{ cmd: 0x90, c64: 0xc000, reu: 0x040010, len: 1 }, { cmd: 0x90, c64: 0xc001, reu: 0x080020, len: 1 }] },
  st128: { sizeKb: 128, data: [1], steps: [{ cmd: 0x90, c64: 0xc000, reu: 0x100, len: 1 }] },
  st256: { sizeKb: 256, data: [1], steps: [{ cmd: 0x90, c64: 0xc000, reu: 0x100, len: 1 }] },
  st512: { sizeKb: 512, data: [1], steps: [{ cmd: 0x90, c64: 0xc000, reu: 0x100, len: 1 }] },
  plain: { sizeKb: 512, data: VERIFY_DATA, reuSeed: VERIFY_SEED, steps: [{ cmd: 0x93, c64: 0xc000, reu: 0x100, len: 8 }] },
  auto: { sizeKb: 512, data: VERIFY_DATA, reuSeed: VERIFY_SEED, steps: [{ cmd: 0xb3, c64: 0xc000, reu: 0x100, len: 8 }] },
  ok: { sizeKb: 512, data: VERIFY_SEED[0].bytes, reuSeed: VERIFY_SEED, steps: [{ cmd: 0x93, c64: 0xc000, reu: 0x100, len: 8 }] },
};
let batch;
// One acquisition of the shared VICE lock for all experiments.
function run(name) {
  if (!batch) {
    const results = runBatch(Object.values(S));
    batch = Object.fromEntries(Object.keys(S).map((k, i) => [k, results[i]]));
  }
  return batch[name];
}
// $DF00..$DF0A as read after the last step
const reg = (r) => ({ status: r[0], command: r[1], c64: r[2] | (r[3] << 8), reu: r[4] | (r[5] << 8), bank: r[6], length: r[7] | (r[8] << 8), irq: r[9], control: r[10] });

knowledgeTest(["REU-072", "REU-073"], "VICE 3.10 wraps a transfer inside its 512 KB block like the Ultimate model", (t) => {
  if (!available) return t.skip("x64sc is not installed");
  const { image } = run('wrap');
  const model = Buffer.alloc(1024 * 1024);
  for (let i = 0; i < 8; i++) model[ultimateOffset(1024, 0x7fffc, i)] = i + 1;
  assert.deepEqual([...image.subarray(0x7fffc, 0x80000)], [1, 2, 3, 4]);
  assert.deepEqual([...image.subarray(0, 4)], [5, 6, 7, 8]);
  assert.equal(Buffer.compare(image.subarray(0, 0x1f000), model.subarray(0, 0x1f000)), 0, "bytes 0 to 0x1efff equal the model");
  assert.equal(Buffer.compare(image.subarray(0x80000), model.subarray(0x80000)), 0, "the block above 512 KB is untouched");
  assert.match(DOC, /VICE 3\.10 does the same/);
});

knowledgeTest(["REU-090", "REU-079"], "VICE with 256 KB drops a write to bank 4 and aliases bank 8, where the Ultimate model aliases both", (t) => {
  if (!available) return t.skip("x64sc is not installed");
  const r = run('small');
  assert.equal(r.image[0x10], 0x00, "VICE: the write to 256 KB is not backed by DRAM and is dropped");
  assert.equal(r.image[0x20], 0xb2, "VICE: 512 KB aliases to 0");
  assert.equal(ultimateOffset(256, 0x040010, 0), 0x10, "Ultimate model: the size mask maps bank 4 onto bank 0");
  assert.equal(ultimateOffset(256, 0x080020, 0), 0x20);
  assert.match(DOC, /256 KB: addresses 256 KB to 512 KB are not backed/);
  assert.match(DOC, /VICE with 256 KB reports 512 KB/);
});

knowledgeTest(["REU-091", "REU-098"], "status after a stash: bit 4 is 0 with 128 KB and 1 with 256 KB and larger", (t) => {
  if (!available) return t.skip("x64sc is not installed");
  const status = (sizeKb) => reg(run(`st${sizeKb}`).registers).status;
  assert.equal(status(128), 0x40);
  assert.equal(status(256), 0x50);
  assert.equal(status(512), 0x50);
  assert.match(DOC, /With 128 KB the status after a stash was `\$40`, with 256 KB `\$50`/);
});

knowledgeTest(["REU-044", "REU-046", "REU-092", "REU-093", "REU-097"], "VICE registers after a verify mismatch differ from the Ultimate prediction in address, length and autoload", (t) => {
  if (!available) return t.skip("x64sc is not installed");
  const plain = reg(run('plain').registers);
  const autoload = reg(run('auto').registers);
  const ok = reg(run('ok').registers);
  // VICE: FAULT (plus the 256 KB size bit), END OF BLOCK clear, addresses one byte past the mismatch (index 3), length 4
  assert.deepEqual([plain.status, plain.c64, plain.reu, plain.length], [0x30, 0xc004, 0x0104, 4]);
  // VICE with autoload: the base registers are restored although the verify failed
  assert.deepEqual([autoload.status, autoload.c64, autoload.reu, autoload.length], [0x30, 0xc000, 0x0100, 8]);
  // a verify without mismatch ends with END OF BLOCK, addresses past the last byte and length 1 (REU-041)
  assert.deepEqual([ok.status, ok.c64, ok.reu, ok.length], [0x50, 0xc008, 0x0108, 1]);
  // Ultimate model (source reading): addresses stay at the mismatching byte, length is the bytes not yet verified, no autoload
  const u = ultimateVerifyMismatch({ c64: 0xc000, reu: 0x100, length: 8, k: 3 });
  assert.deepEqual([u.c64, u.reu, u.length], [0xc003, 0x0103, 5]);
  assert.notEqual(u.c64, plain.c64);
  assert.match(DOC, /left the C64 address at `\$C004`, the REU address at `\$0104` and the length at 4 with status `\$30`/);
  assert.match(DOC, /restored to `\$C000`, `\$0100` and 8/);
});

knowledgeTest(["REU-099"], "VICE stash across $07FFFC with 1 MB and with bank 4 on 256 KB, as the document describes", (t) => {
  if (!available) return t.skip("x64sc is not installed");
  const r = run('wrap');
  assert.deepEqual([...r.image.subarray(0x7fffc, 0x80000)], [1, 2, 3, 4]);
  assert.deepEqual([...r.image.subarray(0, 4)], [5, 6, 7, 8]);
  assert.match(DOC, /wrote 4 bytes at `\$07FFFC-\$07FFFF` and 4 bytes at `\$000000-\$000003`/);
});

knowledgeTest(["REU-092"], "the verify check fails when the expected VICE address is the mismatching byte itself", (t) => {
  if (!available) return t.skip("x64sc is not installed");
  const plain = reg(run('plain').registers);
  assert.notEqual(plain.c64, 0xc003, "VICE does not stop at the mismatching byte, which is what the Ultimate does");
});
