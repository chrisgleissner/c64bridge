#!/usr/bin/env node
// Generates opcodes-vice-3.10.json, the independent oracle for the opcode table in data/assembly/assembly-spec.md.
//   mnemonic, addressing mode and length per opcode: parsed from VICE 3.10 src/monitor/asm6502.c (opcode_list);
//   cycles: measured on x64sc (VICE 3.10) through the binary monitor. Each opcode runs once per variant (no page
//   cross, page cross, branch not taken / taken / taken with page cross); the cycles are the difference of the
//   clocks of the CPU-history entries of the instruction and its successor, with the display off ($D011 DEN=0)
//   so that no bad-line DMA steals cycles, and with the I flag set.
// Usage: node generate-opcodes.mjs [--vice-src /path/to/vice-3.10] [--tarball /path/to/vice-3.10.tar.gz]
// Run it under `flock /tmp/c64bridge-knowledge-vice.lock` when other VICE instances may run.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const viceSrc = arg("--vice-src", "/home/chris/dev/c64/vice-src/vice-3.10");
const tarball = arg("--tarball", path.join(path.dirname(viceSrc), "vice-3.10.tar.gz"));
const PORT = Number(arg("--port", "6513"));

class BM {
  constructor(sock){this.s=sock;this.buf=Buffer.alloc(0);this.id=1;this.pending=new Map();
    sock.on("data",d=>{this.buf=Buffer.concat([this.buf,d]);this.pump();});}
  static connect(port){return new Promise((res,rej)=>{const s=net.connect(port,"127.0.0.1");s.once("connect",()=>res(new BM(s)));s.once("error",rej);});}
  pump(){for(;;){if(this.buf.length<12)return;const len=this.buf.readUInt32LE(2);if(this.buf.length<12+len)return;
    const type=this.buf[6],err=this.buf[7],id=this.buf.readUInt32LE(8),body=this.buf.subarray(12,12+len);this.buf=this.buf.subarray(12+len);
    const p=this.pending.get(id);if(p&&type!==0x62&&type!==0x61&&type!==0x63){this.pending.delete(id);p({type,err,body});}}}
  cmd(c,body=Buffer.alloc(0)){const id=this.id++;const h=Buffer.alloc(11);h[0]=2;h[1]=2;h.writeUInt32LE(body.length,2);h.writeUInt32LE(id,6);h[10]=c;
    return new Promise((res,rej)=>{const t=setTimeout(()=>rej(new Error("timeout cmd "+c)),20000);this.pending.set(id,r=>{clearTimeout(t);res(r);});this.s.write(Buffer.concat([h,body]));});}
  async poke(addr,bytes){const b=Buffer.alloc(8+bytes.length);b[0]=1;b.writeUInt16LE(addr,1);b.writeUInt16LE(addr+bytes.length-1,3);b[5]=0;b.writeUInt16LE(0,6);Buffer.from(bytes).copy(b,8);const r=await this.cmd(0x02,b);if(r.err)throw new Error("poke err "+r.err);}
  async peek(addr,n){const b=Buffer.alloc(8);b[0]=1;b.writeUInt16LE(addr,1);b.writeUInt16LE(addr+n-1,3);const r=await this.cmd(0x01,b);if(r.err)throw new Error("peek err");return [...r.body.subarray(2,2+n)];}
  async regsAvail(){const r=await this.cmd(0x83,Buffer.from([0]));const n=r.body.readUInt16LE(0);let o=2;const m={};for(let i=0;i<n;i++){const sz=r.body[o];const id=r.body[o+1];const rs=r.body[o+2];const nl=r.body[o+3];m[r.body.subarray(o+4,o+4+nl).toString()]=id;o+=1+sz;}return m;}
  async setRegs(list){const b=Buffer.alloc(3+list.length*4);b[0]=0;b.writeUInt16LE(list.length,1);list.forEach(([id,v],i)=>{b[3+i*4]=3;b[4+i*4]=id;b.writeUInt16LE(v,5+i*4);});const r=await this.cmd(0x32,b);if(r.err)throw new Error("setregs err "+r.err);}
  async getRegs(){const r=await this.cmd(0x31,Buffer.from([0]));const n=r.body.readUInt16LE(0);let o=2;const m={};for(let i=0;i<n;i++){const sz=r.body[o];m[r.body[o+1]]=r.body.readUInt16LE(o+2);o+=1+sz;}return m;}
  async step(n=1){const r=await this.cmd(0x71,Buffer.from([0,n&255,n>>8]));return r;}
  async history(count){const b=Buffer.alloc(5);b[0]=0;b.writeUInt32LE(count,1);const r=await this.cmd(0x86,b);const n=r.body.readUInt32LE(0);let o=4;const items=[];for(let i=0;i<n;i++){const sz=r.body[o];const it=r.body.subarray(o+1,o+1+sz);const rc=it.readUInt16LE(0);const clk=Number(it.readBigUInt64LE(2+rc*4));const len=it[2+rc*4+8];const regs={};for(let j=0;j<rc;j++){regs[it[2+j*4+1]]=it.readUInt16LE(2+j*4+2);}items.push({clk,len,bytes:[...it.subarray(2+rc*4+9)],regs});o+=1+sz;}return items;}
  close(){this.s.destroy();}
}

// ---------- static part: VICE asm6502.c ----------
const asmText = fs.readFileSync(path.join(viceSrc, "src/monitor/asm6502.c"), "utf8");
const table = [...asmText.matchAll(/\/\*\s*([0-9a-f]{2})\s*\*\/\s*\{\s*"([A-Z0-9]+)",\s*ASM_ADDR_MODE_([A-Z_]+)\s*\}/g)];
if (table.length !== 256) throw new Error(`expected 256 opcode_list entries in asm6502.c, found ${table.length}`);
const sizes = { IMPLIED: 1, ACCUMULATOR: 1, IMMEDIATE: 2, ZERO_PAGE: 2, ZERO_PAGE_X: 2, ZERO_PAGE_Y: 2, ABSOLUTE: 3, ABSOLUTE_X: 3, ABSOLUTE_Y: 3, ABS_INDIRECT: 3, INDIRECT_X: 2, INDIRECT_Y: 2, RELATIVE: 2 };
const entries = table.map((m) => ({ opcode: parseInt(m[1], 16), mnemonic: m[2], mode: m[3], length: sizes[m[3]] }));
entries.forEach((e, i) => { if (e.opcode !== i) throw new Error("opcode_list out of order at " + i); });

// ---------- dynamic part: cycles on x64sc ----------
const sha256 = (b) => crypto.createHash("sha256").update(b).digest("hex");
const child = spawn("xvfb-run", ["-a", "x64sc", "-binarymonitor", "-binarymonitoraddress", `ip4://127.0.0.1:${PORT}`, "-warp", "-sounddev", "dummy", "+confirmonexit"], { stdio: "ignore", detached: false });
let bm;
try {
  for (let i = 0; i < 60 && !bm; i++) { try { bm = await BM.connect(PORT); } catch { await new Promise((r) => setTimeout(r, 500)); } }
  if (!bm) throw new Error("no connection to x64sc");
  await new Promise((r) => setTimeout(r, 3000));
  const R = await bm.regsAvail();
  await bm.poke(0xd011, [0x0b]); // display off: no bad lines
  await bm.poke(0xc000, new Array(0x800).fill(0xea));
  const FLAGS = { BPL: [0x24, 0xa4], BMI: [0xa4, 0x24], BVC: [0x24, 0x64], BVS: [0x64, 0x24], BCC: [0x24, 0x25], BCS: [0x25, 0x24], BNE: [0x24, 0x26], BEQ: [0x26, 0x24] }; // [taken, not taken]

  async function measure({ code, pc = 0xc000, x = 0, y = 0, flags = 0x24, setup = [] }) {
    await bm.poke(0xc000, new Array(0x800).fill(0xea));
    for (const [a, b] of setup) await bm.poke(a, b);
    await bm.poke(pc, code);
    await bm.setRegs([[R.PC, pc], [R.A, 0x55], [R.X, x], [R.Y, y], [R.SP, 0xf0], [R.FL, flags]]);
    await bm.step(2);
    const h = await bm.history(2);
    if (h.length !== 2 || h[0].regs[R.PC] !== pc) throw new Error(`history mismatch for ${code.map((b) => b.toString(16))} pc=${pc.toString(16)}: ${JSON.stringify(h)}`);
    return h[1].clk - h[0].clk;
  }


  // ---------- behaviour observations ----------
  const behaviour = {};
  async function run(code, { pc = 0xc000, a = 0x55, x = 0, y = 0, sp = 0xf0, flags = 0x24, setup = [], steps = 1 }) {
    await bm.poke(0xc000, new Array(0x800).fill(0xea));
    for (const [addr, bytes] of setup) await bm.poke(addr, bytes);
    await bm.poke(pc, code);
    await bm.setRegs([[R.PC, pc], [R.A, a], [R.X, x], [R.Y, y], [R.SP, sp], [R.FL, flags]]);
    await bm.step(steps);
    return bm.getRegs();
  }
  const hex = (n) => "$" + n.toString(16).toUpperCase().padStart(2, "0");
  {
    const r = await run([0x6c, 0xff, 0xc6], { setup: [[0xc6ff, [0x34]], [0xc600, [0xc7]], [0xc700, [0xc9]]] });
    behaviour.jmpIndirectPointerAtC6FF = { loAt: "$C6FF=$34", hiAtSamePageStart: "$C600=$C7", hiAtNextPage: "$C700=$C9", pcAfter: "$" + r[R.PC].toString(16).toUpperCase() };
  }
  {
    const r = await run([0x00, 0xea], { flags: 0x2c, setup: [] });
    const stack = await bm.peek(0x01ee, 3);
    behaviour.brk = { flagsBefore: "$2C (D set)", pushedP: hex(stack[0]), pushedPCL: hex(stack[1]), pushedPCH: hex(stack[2]), spAfter: hex(r[R.SP]), flagsAfter: hex(r[R.FL]), vector: "$" + ((await bm.peek(0xfffe, 2)).reduce((v, b, i) => v | (b << (8 * i)), 0)).toString(16).toUpperCase(), pcAfter: "$" + r[R.PC].toString(16).toUpperCase() };
  }
  {
    const r = await run([0x08], { flags: 0x24 });
    const stack = await bm.peek(0x01f0, 1);
    behaviour.php = { flagsBefore: "$24", pushedP: hex(stack[0]), spAfter: hex(r[R.SP]) };
  }
  {
    const r = await run([0x48], { a: 0x55 });
    const stack = await bm.peek(0x01f0, 1);
    behaviour.pha = { pushedAt: "$01F0 (SP was $F0)", value: hex(stack[0]), spAfter: hex(r[R.SP]) };
  }
  {
    const r = await run([0x20, 0x00, 0xc7], {});
    const stack = await bm.peek(0x01ef, 2);
    behaviour.jsr = { pushedLowAt01EF: hex(stack[0]), pushedHighAt01F0: hex(stack[1]), spAfter: hex(r[R.SP]), pcAfter: "$" + r[R.PC].toString(16).toUpperCase(), note: "JSR at $C000 pushes $C002, the address of its last byte" };
  }
  {
    const r = await run([0x60], { setup: [[0x01f1, [0xff, 0xc6]]] });
    behaviour.rts = { stackBytes: "$01F1=$FF, $01F2=$C6", spAfter: hex(r[R.SP]), pcAfter: "$" + r[R.PC].toString(16).toUpperCase(), note: "RTS returns to the stacked address plus 1" };
  }
  {
    const r = await run([0x40], { setup: [[0x01f1, [0x24, 0x00, 0xc7]]] });
    behaviour.rti = { stackBytes: "$01F1=P $24, $01F2=$00, $01F3=$C7", spAfter: hex(r[R.SP]), pcAfter: "$" + r[R.PC].toString(16).toUpperCase(), note: "RTI returns to the stacked address without adding 1" };
  }
  const dec = async (code, a, flags) => { const r = await run(code, { a, flags }); return { a: hex(r[R.A]), flags: hex(r[R.FL]) }; };
  behaviour.decimal = {
    "ADC #$01 with A=$09, D=1, C=0": await dec([0x69, 0x01], 0x09, 0x2c),
    "ADC #$01 with A=$79, D=1, C=0": await dec([0x69, 0x01], 0x79, 0x2c), // N and V differ between the binary sum and the BCD intermediate
    "ADC #$01 with A=$99, D=1, C=0": await dec([0x69, 0x01], 0x99, 0x2c),
    "ADC #$01 with A=$99, D=0, C=0": await dec([0x69, 0x01], 0x99, 0x24),
    "SBC #$01 with A=$10, D=1, C=1": await dec([0xe9, 0x01], 0x10, 0x2d),
    "SBC #$01 with A=$00, D=1, C=1": await dec([0xe9, 0x01], 0x00, 0x2d),
  };
  globalThis.__behaviour = behaviour;

  const KIL = new Set(["JAM"]);
  for (const e of entries) {
    const op = e.opcode;
    if (KIL.has(e.mnemonic)) { e.cycles = null; continue; }
    const stack = [[0x01f1, [0xff, 0xc6]]]; // RTS returns to $C700; RTI pops P, $C700
    const rti = [[0x01f1, [0x24, 0x00, 0xc7]]];
    const base = { setup: e.mnemonic === "RTI" ? rti : stack };
    const c = {};
    switch (e.mode) {
      case "IMPLIED": case "ACCUMULATOR": c.base = await measure({ ...base, code: [op] }); break;
      case "IMMEDIATE": c.base = await measure({ ...base, code: [op, 0x01] }); break;
      case "ZERO_PAGE": c.base = await measure({ ...base, code: [op, 0xfb] }); break;
      case "ZERO_PAGE_X": c.base = await measure({ ...base, code: [op, 0xf0], x: 1 }); break;
      case "ZERO_PAGE_Y": c.base = await measure({ ...base, code: [op, 0xf0], y: 1 }); break;
      case "ABSOLUTE": c.base = await measure({ ...base, code: [op, 0x00, e.mnemonic === "JSR" || e.mnemonic === "JMP" ? 0xc7 : 0xc5] }); break;
      case "ABSOLUTE_X": c.base = await measure({ code: [op, 0x00, 0xc5], x: 1 }); c.pageCross = (await measure({ code: [op, 0xff, 0xc5], x: 1 })) - c.base; break;
      case "ABSOLUTE_Y": c.base = await measure({ code: [op, 0x00, 0xc5], y: 1 }); c.pageCross = (await measure({ code: [op, 0xff, 0xc5], y: 1 })) - c.base; break;
      case "ABS_INDIRECT": c.base = await measure({ code: [op, 0x00, 0xc6], setup: [[0xc600, [0x00, 0xc7]]] }); break;
      case "INDIRECT_X": c.base = await measure({ code: [op, 0xf0], x: 2, setup: [[0xf2, [0x00, 0xc5]]] }); break;
      case "INDIRECT_Y":
        c.base = await measure({ code: [op, 0xf0], y: 1, setup: [[0xf0, [0x00, 0xc5]]] });
        c.pageCross = (await measure({ code: [op, 0xf0], y: 1, setup: [[0xf0, [0xff, 0xc5]]] })) - c.base;
        break;
      case "RELATIVE": {
        const [taken, not] = FLAGS[e.mnemonic];
        c.base = await measure({ code: [op, 0x02], flags: not });
        c.taken = (await measure({ code: [op, 0x02], flags: taken })) - c.base;
        c.takenPageCross = (await measure({ code: [op, 0x10], pc: 0xc0fd, flags: taken })) - c.base;
        break;
      }
      default: throw new Error("mode " + e.mode);
    }
    e.cycles = c;
  }
  // ---------- flags: which of N V D I Z C an opcode changes, over a grid of inputs ----------
  const FLAGBITS = [["N", 0x80], ["V", 0x40], ["D", 0x08], ["I", 0x04], ["Z", 0x02], ["C", 0x01]];
  const SKIP_FLAGS = new Set(["JAM", "PLP", "RTI", "BRK"]);
  async function flagsChanged(e) {
    const op = e.opcode;
    const code = { IMPLIED: [op], ACCUMULATOR: [op], IMMEDIATE: [op, 0], ZERO_PAGE: [op, 0xfb], ZERO_PAGE_X: [op, 0xf0], ZERO_PAGE_Y: [op, 0xf0], ABSOLUTE: [op, 0x00, e.mnemonic === "JMP" || e.mnemonic === "JSR" ? 0xc7 : 0xc5], ABSOLUTE_X: [op, 0x00, 0xc5], ABSOLUTE_Y: [op, 0x00, 0xc5], ABS_INDIRECT: [op, 0x00, 0xc6], INDIRECT_X: [op, 0xf0], INDIRECT_Y: [op, 0xf0], RELATIVE: [op, 0x02] }[e.mode];
    const changed = new Set();
    for (const m of [0x00, 0x01, 0x80, 0xff]) {
      for (const a of [0x00, 0x01, 0x7f, 0x80, 0xff]) {
        for (const p of e.mnemonic === "SEI" ? [0x20] : [0x24, 0xe5, 0x25, 0x64, 0xa4, 0x26, 0x2c, 0x2d, 0xec]) { // I stays set except for SEI: with I clear VICE takes the pending IRQ
          const c = [...code];
          if (e.mode === "IMMEDIATE") c[1] = m;
          await bm.poke(0xc000, new Array(0x800).fill(0xea));
          for (const addr of [0xfb, 0xf1, 0xc500, 0xc501]) await bm.poke(addr, [m]);
          await bm.poke(0xf0, [0x00, 0xc5]); await bm.poke(0xf2, [0x00, 0xc5]);
          await bm.poke(0xc600, [0x00, 0xc7]); await bm.poke(0x01f1, [0xff, 0xc6]);
          await bm.poke(0xc000, c);
          await bm.setRegs([[R.PC, 0xc000], [R.A, a], [R.X, 1], [R.Y, 1], [R.SP, 0xf0], [R.FL, p]]);
          await bm.step(1);
          const after = (await bm.getRegs())[R.FL];
          for (const [name, bit] of FLAGBITS) if ((after ^ p) & bit) changed.add(name);
        }
      }
    }
    return FLAGBITS.map(([n]) => n).filter((n) => changed.has(n)).join("");
  }
  for (const e of entries) {
    if (SKIP_FLAGS.has(e.mnemonic) || e.mnemonic === "JAM") { e.flagsChanged = null; continue; }
    e.flagsChanged = await flagsChanged(e);
  }

} finally {
  try { bm?.close(); } catch {}
  child.kill();
}

const out = {
  schema: 1,
  generator: "test/fixtures/knowledge/cpu-mem/generate-opcodes.mjs",
  source: {
    code: "VICE",
    version: "3.10",
    tarballSha256: fs.existsSync(tarball) ? sha256(fs.readFileSync(tarball)) : null,
    mnemonicModeLength: { file: "src/monitor/asm6502.c", sha256: sha256(fs.readFileSync(path.join(viceSrc, "src/monitor/asm6502.c"))) },
    cycles: "measured on x64sc 3.10 through the binary monitor (CPU-history clock differences), display off, I flag set",
    flagsChanged: "union over 4 operand values x 5 accumulator values x 9 input flag bytes (I set, D set and clear; SEI with I clear) of the flags among N V D I Z C that differ after one execution; null for JAM, PLP, RTI and BRK",
  },
  notes: "mnemonic names are VICE's (JAM, NOOP, ASR, ANE, LXA, SHA, SHS, SBX, USBC); cycles.pageCross is the extra cycle when the indexed address crosses a page; for branches taken and takenPageCross are the extra cycles over the not-taken base",
  opcodes: entries,
  behaviour: globalThis.__behaviour,
};
fs.writeFileSync(path.join(here, "opcodes-vice-3.10.json"), JSON.stringify(out, null, 1) + "\n");
console.log("wrote", entries.length, "opcodes");
process.exit(0);
