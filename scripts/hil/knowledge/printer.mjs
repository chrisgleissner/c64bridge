// Printer emulation helpers for knowledge cases: a PNG decoder (the emulation writes 8-bit and 2-bit PNG pages), a C64
// program that sends bytes to device 4 through the KERNAL, and the job runner that sets the printer configuration,
// prints and fetches the output files over FTP (data/printer/*.md).
import zlib from "node:zlib";
import { SCRATCH_DIR, ftpGet, ftpList, ftpQuote, makeScratch, removeScratch } from "./ftp.mjs";

/** Decoded PNG: { width, height, bitDepth, colorType, palette (array of [r,g,b] or null), pixels (one sample per pixel: the palette index, gray level or, for RGB, a 24-bit value) }. */
export function decodePng(buf) {
  if (!buf || buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(4) !== 0x0d0a1a0a) throw new Error("not a PNG");
  let off = 8, hdr = null, palette = null;
  const idat = [];
  let ended = false;
  while (off + 12 <= buf.length) {
    const len = buf.readUInt32BE(off), type = buf.toString("latin1", off + 4, off + 8);
    if (off + 12 + len > buf.length) throw new Error("truncated PNG");
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") hdr = { width: data.readUInt32BE(0), height: data.readUInt32BE(4), bitDepth: data[8], colorType: data[9], interlace: data[12] };
    else if (type === "PLTE") { palette = []; for (let i = 0; i + 2 < data.length; i += 3) palette.push([data[i], data[i + 1], data[i + 2]]); }
    else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") { ended = true; break; }
    off += 12 + len;
  }
  if (!hdr || !ended) throw new Error("PNG without IHDR or IEND");
  if (hdr.interlace) throw new Error("interlaced PNG");
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[hdr.colorType];
  const bpp = Math.max(1, (channels * hdr.bitDepth) >> 3);
  const stride = (hdr.width * channels * hdr.bitDepth + 7) >> 3;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  if (raw.length !== (stride + 1) * hdr.height) throw new Error(`PNG data of ${raw.length} bytes, expected ${(stride + 1) * hdr.height}`);
  const rows = Buffer.alloc(stride * hdr.height);
  for (let y = 0; y < hdr.height; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride;
    for (let i = 0; i < stride; i++) {
      const x = raw[src + i];
      const a = i >= bpp ? rows[dst + i - bpp] : 0, b = y ? rows[dst - stride + i] : 0, c = y && i >= bpp ? rows[dst - stride + i - bpp] : 0;
      let v;
      if (f === 0) v = x;
      else if (f === 1) v = x + a;
      else if (f === 2) v = x + b;
      else if (f === 3) v = x + ((a + b) >> 1);
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); }
      else throw new Error(`PNG filter ${f}`);
      rows[dst + i] = v & 255;
    }
  }
  const pixels = new Uint32Array(hdr.width * hdr.height);
  for (let y = 0; y < hdr.height; y++) {
    for (let x = 0; x < hdr.width; x++) {
      let v;
      if (hdr.bitDepth < 8 && channels === 1) {
        const bit = x * hdr.bitDepth, byte = rows[y * stride + (bit >> 3)];
        v = (byte >> (8 - hdr.bitDepth - (bit & 7))) & ((1 << hdr.bitDepth) - 1);
      } else if (hdr.bitDepth === 8 && channels === 1) v = rows[y * stride + x];
      else if (hdr.bitDepth === 8) { const o = y * stride + x * channels; v = (rows[o] << 16) | (rows[o + 1] << 8) | rows[o + 2]; }
      else throw new Error(`PNG bit depth ${hdr.bitDepth} with ${channels} channels`);
      pixels[y * hdr.width + x] = v;
    }
  }
  return { ...hdr, palette, pixels };
}

// ---------------------------------------------------------------------------------------------------------------------
// Page geometry of the emulation (software/io/printer/mps_printer.h): the PNG is 1984 x 2520 pixels (240 x 216 dpi, the
// pHYs chunk says 9449 and 8504 pixels per metre); the printable area starts 32 pixels from the left edge and `top` lines of
// 36 pixels (1/6 inch) from the top edge. Dot coordinates below are relative to that origin.
export const PAGE = Object.freeze({ width: 1984, height: 2520, left: 32, printableWidth: 1920, lineHeight: 36, columnPitch: 24 });

/** Ink dots of a decoded 2-bit page (palette index 0 is white): [x, y, level] relative to the printable origin. */
export function inkDots(png, topLines = 5) {
  const dots = [];
  const top = topLines * PAGE.lineHeight;
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      const v = png.pixels[y * png.width + x];
      if (v) dots.push([x - PAGE.left, y - top, v]);
    }
  }
  return dots;
}

/** Bounding box of dots, or null for none. */
export function bounds(dots) {
  if (!dots.length) return null;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const [x, y] of dots) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return { x0, x1, y0, y1 };
}

/** The dots of the cell at column `col` and line `line` (pitch and line height in pixels), shifted so the cell origin is (0, 0). */
export function cell(dots, col, line, pitch = PAGE.columnPitch, height = PAGE.lineHeight) {
  const ox = col * pitch, oy = line * height;
  return dots.filter(([x, y]) => x >= ox && x < ox + pitch && y >= oy && y < oy + height).map(([x, y, v]) => [x - ox, y - oy, v]);
}

/** The shape of dots independent of position: sorted "x,y" keys after moving the bounding box to the origin. */
export function shape(dots) {
  const b = bounds(dots);
  if (!b) return "";
  return dots.map(([x, y]) => `${x - b.x0},${y - b.y0}`).sort().join(" ");
}

/** Both pages hold ink and the shapes (dots relative to their top left corner) differ; an empty page is never "different". */
export const differs = (a, b) => a.length > 0 && b.length > 0 && shape(a) !== shape(b);

/** Rows (y values) that hold ink, ascending. */
export const inkRows = (dots) => [...new Set(dots.map(([, y]) => y))].sort((a, b) => a - b);
/** Columns (x values) that hold ink, ascending. */
export const inkColumns = (dots) => [...new Set(dots.map(([x]) => x))].sort((a, b) => a - b);

/**
 * 6502 source that opens logical file 1 to device `device` with secondary address `sa`, selects it for output, sends
 * `bytes` unchanged through CHROUT, restores the channels and closes the file. Status bytes: $C0FC = the OR of READST
 * after CHKOUT, every CHROUT and CLOSE; $C0FD = READST after CHKOUT alone; $C0FF = $A5 when the job ended. Memory is not
 * read by the case while the job prints (a REST read can hang the KERNAL EOI wait, data/ultimate/hardware.md, ULT-187).
 */
export function senderSource(bytes, { sa = 0, device = 4 } = {}) {
  const n = bytes.length;
  return `* = $0801
.word $080b, 10
.byte $9e
.text "2061"
.byte 0, 0, 0
start: lda #0
 sta $c0ff
 sta $c0fc
 lda #1
 ldx #${device}
 ldy #${sa}
 jsr $ffba
 lda #0
 ldx #0
 ldy #0
 jsr $ffbd
 jsr $ffc0
 ldx #1
 jsr $ffc9
 lda $90
 sta $c0fd
 sta $c0fc
 lda #<data
 sta $fb
 lda #>data
 sta $fc
 lda #${n & 255}
 sta $fd
 lda #${n >> 8}
 sta $fe
 lda $fd
 ora $fe
 beq done
loop: ldy #0
 lda ($fb),y
 jsr $ffd2
 lda $90
 ora $c0fc
 sta $c0fc
 inc $fb
 bne n1
 inc $fc
n1: lda $fd
 bne n2
 dec $fe
n2: dec $fd
 lda $fd
 ora $fe
 bne loop
done: jsr $ffcc
 lda #1
 jsr $ffc3
 lda $90
 ora $c0fc
 sta $c0fc
 lda #$a5
 sta $c0ff
 jmp *
data: .byte ${n ? [...bytes].join(",") : "0"}
`;
}

/** Bytes of a byte-ish description: numbers, strings (latin1) and arrays, flattened. Strings are sent as written (ASCII or PETSCII codes). */
export function bytesOf(...parts) {
  const out = [];
  for (const p of parts.flat(Infinity)) {
    if (typeof p === "number") out.push(p & 255);
    else if (typeof p === "string") out.push(...Buffer.from(p, "latin1"));
    else throw new Error(`bad byte part ${p}`);
  }
  return out;
}
/** A BASIC program as a PRG at $0801: lines = [[number, bytes...], ...] (tokens as numbers, text as strings). */
export function basicPrg(lines) {
  const out = [0x01, 0x08];
  let addr = 0x0801;
  for (const [no, ...body] of lines) {
    const b = bytesOf(body);
    const next = addr + 4 + b.length + 1;
    out.push(next & 255, next >> 8, no & 255, no >> 8, ...b, 0);
    addr = next;
  }
  out.push(0, 0);
  return Buffer.from(out);
}
export const TOKEN = Object.freeze({ OPEN: 0x9f, CLOSE: 0xa0, PRINTH: 0x98, PRINT: 0x99, CMD: 0x9d, CHR: 0xc7 });
export const ESC = 27, CR = 13, LF = 10, FF = 12, HT = 9;

const CAT = "Printer Settings";

/**
 * A printer session on one device: the scratch folder, the printer configuration and one `job()` per print run.
 * `ctx.configSet` records every changed item, so the runner puts the configuration back; `close()` removes the files.
 * Output files are `<scratch>/p-NNN.png`, deleted after each job.
 */
export function printerSession(ctx, host, { dir }) {
  const folder = `/Temp/${dir}`;
  const cur = {};
  const set = async (item, value) => {
    if (cur[item] === value) return;
    await ctx.configSet(CAT, item, value);
    cur[item] = value;
  };
  let shortfalls = 0;
  let dirty = true; // the page of the emulation may hold ink of an earlier job; the first job flushes it
  const files = () => String(ftpList(host, `${folder}/`) ?? "").split(/\r?\n/).filter((n) => /^p-\d+\.png$/.test(n)).sort();
  const wipe = () => { for (const n of files()) ftpQuote(host, `DELE ${folder}/${n}`); };
  return {
    folder,
    files,
    wipe,
    /**
     * Writes the page that the emulation holds, then removes the file. A page is written by FF and when the output type
     * changes (the emulation closes its file): a CLOSE does not write it, and the ink and the head position stay on the page
     * across jobs, resets of the C64 and changes of the emulation.
     */
    async flush() {
      await set("Output type", "RAW");
      await set("Output type", "PNG B&W");
      await ctx.sleep(1500);
      for (let i = 0; i < 24 && !files().length; i++) await ctx.sleep(250);
      if (files().length) await ctx.sleep(1500);
      wipe();
      dirty = false;
    },
    async open() {
      await set("Output file", `${folder}/p`);
      await set("Output type", "PNG B&W");
      await set("Bus ID", "4");
      await set("IEC printer", "Enabled");
    },
    /**
     * Sends `bytes` to device 4 (secondary address `sa`) with the given emulation and ink density, waits for `pages` PNG
     * files and returns { pages: [{ name, png, dots }], st, stOpen, leftover }. The emulation is first set to another value
     * so that the interpreter starts from its initial state (a change of the setting calls Init()).
     */
    async job(bytes, { prg = null, leave = false, keepPage = false, emulation = "Commodore MPS", sa = 0, density = "Low", pages = 1, settleMs = 1500, timeoutMs = 40000, top = 5, keepState = false } = {}) {
      wipe();
      if (dirty && !keepPage) await this.flush();
      if (!keepState) await set("Emulation", emulation === "IBM Proprinter" ? "Commodore MPS" : "IBM Proprinter");
      await set("Emulation", emulation);
      await set("Ink density", density);
      await ctx.runPrg(prg ?? senderSource(bytes, { sa }));
      const end = Date.now() + timeoutMs;
      let names = [];
      while (Date.now() < end) {
        names = files();
        if (names.length >= pages) break;
        await ctx.sleep(500);
      }
      // The C64 has finished (the pages are written after CLOSE); wait for pages that must not appear, then read the status.
      await ctx.sleep(settleMs);
      names = files();
      const out = [];
      for (const name of names) {
        let png, err;
        for (let i = 0; i < 20 && !png; i++) {
          try { png = decodePng(ftpGet(host, `${folder}/${name}`)); } catch (e) { err = e; await ctx.sleep(500); }
        }
        if (!png) throw new Error(`${name}: ${err?.message}`);
        out.push({ name, png, dots: inkDots(png, top) });
      }
      const m = prg ? [0, 0, 0, 0] : await ctx.readmem(0xc0fc, 4);
      const [stAll, stOpen, done] = [m[0], m[1], m[3]];
      if (out.length < pages) {
        // A job that writes fewer pages than expected: record what the C64 and the device show (the job has ended or timed out).
        const screen = prg ? await ctx.readmem(0x0400, 240).then((b) => Buffer.from(b).toString("latin1").replace(/[^\x20-\x7e]/g, " ").replace(/ +/g, " ")).catch((e) => String(e)) : null;
        ctx.observe(`job ${++shortfalls} wrote ${out.length} of ${pages} pages`, { readst: stAll, readstAfterChkout: stOpen, endFlag: done, files: String(ftpList(host, `${folder}/`) ?? null), screen, program: !!prg });
      }
      wipe();
      dirty = leave;
      return { pages: out, st: stAll, stOpen, done, leftover: files() };
    },
    async close() {
      wipe();
    },
  };
}

/**
 * Left edges of the glyphs of one text line: the ink columns of the band [y0, y0 + height) are split wherever two
 * neighbouring ink columns are `gap` or more pixels apart. Draft glyphs have ink columns at most 4 pixels apart inside a
 * glyph at 10 cpi (fewer at the narrower pitches), and at least 5 pixels between two glyphs.
 */
export function glyphLefts(dots, { gap = 5, y0 = 0, height = PAGE.lineHeight } = {}) {
  const cols = inkColumns(dots.filter(([, y]) => y >= y0 && y < y0 + height));
  const lefts = [];
  cols.forEach((x, i) => { if (i === 0 || x - cols[i - 1] >= gap) lefts.push(x); });
  return lefts;
}

/** Top edges of the text lines of a page: ink rows split wherever two ink rows are `gap` or more pixels apart. */
export function lineTops(dots, gap = 6) {
  const rows = inkRows(dots);
  const tops = [];
  rows.forEach((y, i) => { if (i === 0 || y - rows[i - 1] >= gap) tops.push(y); });
  return tops;
}

/** The dots of `a` that are not in `b` (by position). */
export function without(a, b) {
  const keys = new Set(b.map(([x, y]) => `${x},${y}`));
  return a.filter(([x, y]) => !keys.has(`${x},${y}`));
}

/** True when two dot lists cover the same positions. */
export const sameDots = (a, b) => a.length === b.length && shape(a) === shape(b) && bounds(a)?.x0 === bounds(b)?.x0 && bounds(a)?.y0 === bounds(b)?.y0;

/**
 * Runs `fn(sess)` with a printer session on the device: scratch folder on /Temp, output PNG B&W, bus ID 4, IEC printer
 * enabled. First a probe job: a device that does not answer at device 4 (READST bit 7 after CHKOUT) records
 * `ids` as not applicable and `fn` does not run. The machine is reset, the printer disabled and every file removed afterwards;
 * the runner puts the configuration back from `ctx.configSet`.
 */
export async function withPrinter(ctx, host, ids, fn) {
  const leftover = makeScratch(host, "/Temp");
  ctx.check("scratch folder", leftover, "cannot create /Temp scratch folder");
  if (!leftover) return;
  const sess = printerSession(ctx, host, { dir: SCRATCH_DIR });
  try {
    await sess.open();
    const probe = await sess.job([FF], { pages: 0, settleMs: 3000, timeoutMs: 3000 });
    ctx.observe("probe", { stAfterChkout: probe.stOpen, stAll: probe.st, done: probe.done });
    if (probe.done !== 0xa5 || (probe.stOpen & 0x80)) {
      ctx.notApplicable(ids, `device 4 does not answer on this machine with the IEC printer enabled (READST after CHKOUT $${probe.stOpen.toString(16)}, program end flag $${probe.done.toString(16)})`);
      return;
    }
    await fn(sess);
  } finally {
    try { await ctx.reset(); await ctx.sleep(1500); } catch { /* the runner resets again */ }
    try { await ctx.configSet(CAT, "IEC printer", "Disabled"); } catch { /* restored by the runner */ }
    const names = String(ftpList(host, `/Temp/${SCRATCH_DIR}/`) ?? "").split(/\r?\n/).filter(Boolean);
    const left = removeScratch(host, "/Temp", names.filter((n) => !(leftover || []).includes(n)), leftover || []);
    ctx.check("cleanup", left.length === 0, `left in the scratch folder: ${left.join(", ")}`);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Recorded runs: the dots of every job of a case run are stored (gzip JSON) so that a test can run the case's checks
// against a real page sequence, and against altered ones.

/** Wraps a printer session; `calls` collects { bytes, opts, pages: [dots], st, done } of every job in order. */
export function recordingSession(sess) {
  const calls = [];
  return {
    calls,
    open: () => sess.open(),
    close: () => sess.close(),
    flush: () => sess.flush(),
    async job(bytes, opts = {}) {
      const r = await sess.job(bytes, opts);
      const { prg, ...rest } = opts;
      calls.push({ bytes: [...bytes], opts: { ...rest, prg: prg ? [...prg] : undefined }, pages: r.pages.map((p) => p.dots.map(([x, y, v]) => [x, y, v])), st: r.st, stOpen: r.stOpen, done: r.done });
      return r;
    },
  };
}

/** A session that returns the recorded jobs in order and refuses a call whose bytes or options differ from the recorded one. */
export function replaySession(calls) {
  let i = 0;
  return {
    async open() {}, async close() {}, async flush() {},
    async job(bytes, opts = {}) {
      const c = calls[i++];
      if (!c) throw new Error(`job ${i} is not in the recording`);
      const { prg, ...rest } = opts;
      if (JSON.stringify([...bytes]) !== JSON.stringify(c.bytes) || JSON.stringify({ ...rest, prg: prg ? [...prg] : undefined }) !== JSON.stringify(c.opts)) throw new Error(`job ${i} differs from the recording`);
      return { pages: c.pages.map((dots, k) => ({ name: `p-${String(k + 1).padStart(3, "0")}.png`, dots })), st: c.st, stOpen: c.stOpen, done: c.done, leftover: [] };
    },
  };
}

export const gzipJson = (value) => zlib.gzipSync(JSON.stringify(value));
export const gunzipJson = (buf) => JSON.parse(zlib.gunzipSync(buf).toString("utf8"));
