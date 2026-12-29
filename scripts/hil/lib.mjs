// Shared helpers for HIL cases: assertions, PNG parsing, assembling, polling.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { pathToFileURL } from "node:url";
import { REPO } from "./session.mjs";

export { assert };

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function pngInfo(buf) {
  assert.ok(buf.length > 33 && buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])), "not a PNG");
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

export function gifInfo(buf) {
  const sig = buf.subarray(0, 6).toString("latin1");
  assert.ok(sig === "GIF89a" || sig === "GIF87a", "not a GIF");
  return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
}

export function parseHex(text) {
  return Buffer.from(String(text).replace(/[^0-9a-fA-F]/g, ""), "hex");
}

let assemblerModule;
/** Assemble source with the server's own assembler (from dist/). Returns { prg, symbols, prgPath, symbolsFile }. */
export async function assemble(src, { dir, name = "prog", fileName } = {}) {
  assemblerModule ??= await import(pathToFileURL(path.join(REPO, "dist/tools/translation/assembler.js")).href);
  const result = assemblerModule.assemblyToPrgDetailed(src, {
    fileName: fileName ?? `${name}.asm`,
    resolveInclude: (requested, from) => {
      const target = path.resolve(path.dirname(from), requested);
      return { contents: fs.readFileSync(target, "utf8"), fileName: target };
    },
  });
  const out = { prg: result.prg, symbols: result.symbols };
  if (dir) {
    fs.mkdirSync(dir, { recursive: true });
    out.prgPath = path.join(dir, `${name}.prg`);
    out.symbolsFile = path.join(dir, `${name}.lbl`);
    fs.writeFileSync(out.prgPath, result.prg);
    fs.writeFileSync(out.symbolsFile, [...result.symbols].map(([n, a]) => `al C:${a.toString(16).padStart(4, "0")} .${n}`).join("\n"));
  }
  return out;
}

export function repoFile(...p) { return path.join(REPO, ...p); }

/** Minimal valid PNG writer (RGB), for conversion inputs. pixel(x,y) -> [r,g,b]. */
export function makePng(w, h, pixel) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const [r, g, b] = pixel(x, y);
      const o = y * (w * 3 + 1) + 1 + x * 3;
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b;
    }
  }
  const crcTable = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
  const crc = (buf) => { let c = -1; for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/** A small valid SIDSource score (YAML) with a tiny melody. */
export const SCORE = `sidsource: 1.7
title: HIL test
tempo: 120
voices:
  - id: 1
    waveform: pulse
    pulse_width: 2048
    adsr: [0, 9, 8, 4]
    patterns: { A: { groove: [C4, E4, G4, C5] } }
timeline:
  - { bars: 1, layers: { v1: A } }
`;

/** Find a file by name below a repository folder (the example folders move between releases). */
export function findRepoFile(dir, name) {
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) { if (e.name === "node_modules" || e.name.startsWith(".")) continue; const r = walk(path.join(d, e.name)); if (r) return r; }
      else if (e.name === name) return path.join(d, e.name);
    }
    return undefined;
  };
  const found = walk(path.join(REPO, dir));
  if (!found) throw new Error(`${name} not found below ${dir}`);
  return found;
}
