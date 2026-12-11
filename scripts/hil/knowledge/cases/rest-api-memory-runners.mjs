// REST memory access and program runners on every Ultimate product (doc/c64u/c64-rest-api.md, doc/vice/vice-bm-vs-c64u-rest.md):
// writemem limits and bank decoding, reset and reboot, run_prg and load_prg (BASIC pointers, relink), sidplay with songnr.
// machine:poweroff is never called. The machine is reset at the end.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BASIC_STUB, HOSTS } from "../device.mjs";
import { SCRATCH_DIR, ftp, makeScratch, removeScratch } from "../ftp.mjs";
import { errorsOf, json } from "../rest-api-lib.mjs";
import { bankProgram } from "./rest-conformance.mjs";

/** A PSID v2 file with three songs, start song 2; init stores A + $40 at $C000. */
export function psidFile() {
  const h = Buffer.alloc(0x7c);
  h.write("PSID", 0, "latin1");
  h.writeUInt16BE(2, 4); h.writeUInt16BE(0x7c, 6); h.writeUInt16BE(0, 8); h.writeUInt16BE(0x1000, 10); h.writeUInt16BE(0x1007, 12);
  h.writeUInt16BE(3, 14); h.writeUInt16BE(2, 16); h.writeUInt32BE(0, 18);
  h.write("KC3 songnr", 22, "latin1"); h.write("c64bridge", 54, "latin1"); h.write("2026", 86, "latin1");
  // load address $1000 (little endian), init: CLC ADC #$40 STA $C000 RTS; play: RTS
  return Buffer.concat([h, Buffer.from([0x00, 0x10, 0x18, 0x69, 0x40, 0x8d, 0x00, 0xc0, 0x60, 0x60])]);
}

/** Counter program: increments the 16-bit value at `at` for ever. A link pointer of $FFFF in the BASIC line is wrong; the relink at $A533 (LNKPRG) replaces it by the address of the next line, but only for a link whose high byte is not zero. */
export const counterProgram = (at, { badLink = false } = {}) => `${badLink ? BASIC_STUB.replace(".word $080b, 10", ".word $ffff, 10") : BASIC_STUB}
start: sei
loop: inc $${at.toString(16)}
 bne loop
 inc $${(at + 1).toString(16)}
 jmp loop
`;

const READY = [0x12, 0x05, 0x01, 0x04, 0x19, 0x2e];
/** Whether the screen RAM holds the text READY. (screen codes). */
export const hasReady = (screen) => Buffer.from(screen).indexOf(Buffer.from(READY)) >= 0;

export default {
  assertions: ["A:REST-040", "A:VICE-025", "A:VICE-018", "A:VICE-016", "A:VICE-017", "A:REST-130", "A:REST-131", "A:REST-077", "A:REST-086", "A:VICE-010", "A:VICE-009", "A:REST-079"],
  targets: ["u64", "c64u", "u2"],
  description: "writemem limits and bank decoding, reset, reboot, run_prg and load_prg, BASIC pointers and relink, sidplay songnr over REST",
  timeoutMs: 420_000,
  async run(ctx) {
    const host = HOSTS[ctx.target];
    const rest = ctx.rest;
    const read = async (a, n) => Buffer.from(await ctx.readmem(a, n));
    const word = async (a) => (await read(a, 2)).readUInt16LE(0);
    const advancing = async (a) => { const x = await word(a); await ctx.sleep(300); const y = await word(a); return y !== x; };
    const post = (p, body) => rest("POST", p, { body, headers: { "Content-Type": "application/octet-stream" }, timeoutMs: 30000 });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kc3-"));
    const leftover = makeScratch(host, "/Temp");
    try {
      // ---- readmem: VICE-009, REST-079
      const rm = async (q) => rest("GET", `/v1/machine:readmem?${q}`);
      const [d, full, zero, over, past] = [await rm("address=0400"), await rm("address=0000&length=65536"), await rm("address=0400&length=0"), await rm("address=0000&length=65537"), await rm("address=FFFF&length=2")];
      ctx.check("VICE-009 readmem returns binary data, default length 256, 1 to 65536 bytes, 400 outside and past $FFFF", d.status === 200 && d.bytes.length === 256 && full.status === 200 && full.bytes.length === 65536 && [zero, over, past].every((r) => r.status === 400),
        `default ${d.status}/${d.bytes.length}; 64K ${full.status}/${full.bytes.length}; 0 ${zero.status}; 65537 ${over.status}; past ${past.status}`, "VICE-009");
      ctx.check("REST-079 readmem length 1 to 65536 (default 256), may not pass $FFFF", d.bytes.length === 256 && full.bytes.length === 65536 && [zero, over, past].every((r) => r.status === 400), `${zero.status} ${over.status} ${past.status}`, "REST-079");
      // ---- writemem limits: REST-077, VICE-010
      await ctx.writemem(0xc200, new Array(140).fill(0xee));
      const w128 = await rest("PUT", `/v1/machine:writemem?address=c200&data=${"22".repeat(128)}`);
      const r128 = (await read(0xc200, 140)).toString("hex");
      await ctx.writemem(0xc200, new Array(140).fill(0xee));
      const w129 = await rest("PUT", `/v1/machine:writemem?address=c200&data=${"33".repeat(129)}`);
      const r129 = (await read(0xc200, 140)).toString("hex");
      const wFF = await rest("PUT", "/v1/machine:writemem?address=FFFF&data=0000");
      ctx.check("REST-077 PUT writemem takes up to 128 bytes (129 answers 400 and writes nothing) and may not pass $FFFF", w128.status === 200 && r128 === "22".repeat(128) + "ee".repeat(12) && w129.status === 400 && errorsOf(w129).some((e) => /Maximum length of 128 bytes/.test(e)) && r129 === "ee".repeat(140) && wFF.status === 400,
        `128 ${w128.status}; 129 ${w129.status} ${JSON.stringify(errorsOf(w129))} unchanged ${r129 === "ee".repeat(140)}; past ${wFF.status}`, "REST-077");
      const body = Buffer.alloc(65536);
      const big = await post("/v1/machine:writemem?address=0000", body);
      const wrap = await post("/v1/machine:writemem?address=0001", Buffer.alloc(65536));
      await ctx.reset();
      await ctx.sleep(2500);
      ctx.check("VICE-010 PUT writes up to 128 bytes, POST up to 65536 (200 for 65536 bytes from $0000, 400 when the body would pass $FFFF)", w128.status === 200 && w129.status === 400 && big.status === 200 && json(big).address === "0000-FFFF" && wrap.status === 400,
        `PUT 128 ${w128.status}, 129 ${w129.status}; POST 65536 ${big.status} ${json(big).address}; from 0001 ${wrap.status} ${JSON.stringify(errorsOf(wrap))}`, "VICE-010");

      // ---- bank decoding: REST-086 (the 6510 side as in rest-conformance ULT-086/ULT-088)
      await ctx.writemem(0xc0f0, [0, 0]);
      await ctx.runPrg(bankProgram);
      const wait = (n) => ctx.waitByte(0xc0f0, (b) => b === n, { firstDelayMs: n === 1 ? 1500 : 100, timeoutMs: 15000 });
      await wait(1);
      await ctx.writemem(0xc0f1, [1]);
      await wait(2);
      await ctx.writemem(0xd020, [0x5a]);
      await ctx.writemem(0xc0f1, [2]);
      await wait(3);
      await ctx.writemem(0xd020, [0x02]);
      await ctx.writemem(0xc0f1, [3]);
      await wait(4);
      const c = await read(0xc100, 0x11);
      ctx.check("REST-086 writemem is decoded through the bank configuration: with I/O banked out $D020 is RAM (the VIC keeps its colour), with I/O mapped in it reaches the VIC register", c[0x0e] === 0x5a && (c[0x0f] & 15) === 6 && (c[0x10] & 15) === 2, `RAM ${c[0x0e].toString(16)}, VIC kept ${c[0x0f]}, VIC written ${c[0x10]}`, "REST-086");

      // ---- reset and reboot: VICE-017, VICE-016 (poweroff is not called)
      const stops = async (verb) => {
        await ctx.writemem(0xc100, [0, 0]);
        await ctx.runPrg(counterProgram(0xc100));
        await ctx.sleep(1500);
        const running = await advancing(0xc100);
        const r = await rest("PUT", `/v1/machine:${verb}`);
        await ctx.sleep(4000);
        const screen = await read(0x0400, 1000);
        const stopped = !(await advancing(0xc100));
        return { running, status: r.status, stopped, ready: hasReady(screen) };
      };
      const rs = await stops("reset");
      const rb = await stops("reboot");
      ctx.observe("resetReboot", { rs, rb });
      ctx.check("VICE-017 PUT machine:reset stops the running program and shows the READY prompt", rs.running && rs.status === 200 && rs.stopped && rs.ready, JSON.stringify(rs), "VICE-017");
      ctx.check("VICE-016 PUT machine:reboot restarts the C64: the running program stops and READY is shown (machine:poweroff not called)", rb.running && rb.status === 200 && rb.stopped && rb.ready, JSON.stringify(rb), "VICE-016");

      // ---- run_prg takes the machine over; load_prg loads only: VICE-018, REST-130, REST-131
      await ctx.writemem(0xc100, [0, 0, 0, 0]);
      await ctx.runPrg(counterProgram(0xc100));
      await ctx.sleep(1200);
      const aRuns = await advancing(0xc100);
      await ctx.runPrg(counterProgram(0xc200));
      await ctx.sleep(1200);
      const aStopped = !(await advancing(0xc100));
      const bRuns = await advancing(0xc200);
      const prgA = (await ctx.assemble(counterProgram(0xc300))).prg;
      const load = await post("/v1/runners:load_prg", prgA);
      await ctx.sleep(1500);
      const loaded = await read(0x0801, 12);
      const notRunning = !(await advancing(0xc300));
      const ptr = await read(0x2d, 6);
      const ae = await read(0xae, 2);
      const x90 = (await read(0x90, 1))[0];
      const fretop = await read(0x35, 2);
      const end = 0x0801 + prgA.length - 2;
      ctx.check("VICE-018 run_prg takes the machine over (the program running before stops, the new one runs); load_prg loads and does not run", aRuns && aStopped && bRuns && load.status === 200 && loaded.equals(Buffer.from(prgA.subarray(2, 14))) && notRunning,
        `A ran ${aRuns}, stopped ${aStopped}; B ran ${bRuns}; load_prg ${load.status}; loaded ${loaded.equals(Buffer.from(prgA.subarray(2, 14)))}; not running ${notRunning}`, "VICE-018");
      ctx.check("REST-130 after load_prg $2D-$32 and $AE/$AF hold the end address, $90 is $40 and $35/$36 are $00/$A0", ptr.readUInt16LE(0) === end && ptr.readUInt16LE(2) === end && ptr.readUInt16LE(4) === end && ae.readUInt16LE(0) === end && x90 === 0x40 && fretop.readUInt16LE(0) === 0xa000,
        `end ${end.toString(16)}; $2D ${ptr.toString("hex")}; $AE ${ae.toString("hex")}; $90 ${x90.toString(16)}; $35 ${fretop.toString("hex")}`, "REST-130");
      // REST-131: LNKPRG ($A533) rewrites the link of every line whose link high byte is not zero; the stub is written with the link $FFFF
      const badLink = (await ctx.assemble(counterProgram(0xc400, { badLink: true }))).prg;
      await post("/v1/runners:load_prg", badLink);
      await ctx.sleep(1500);
      const linkAfterLoad = await word(0x0801);
      await post("/v1/runners:run_prg", badLink);
      await ctx.sleep(2500);
      const linkAfterRun = await word(0x0801);
      const runsAfterRun = await advancing(0xc400);
      ctx.check("REST-131 the boot-cart runner relinks the BASIC program: the link $FFFF written by the program file is the address of the next line ($080B) after load_prg and after run_prg", linkAfterLoad === 0x080b && linkAfterRun === 0x080b && runsAfterRun, `link after load_prg ${linkAfterLoad.toString(16)}; after run_prg ${linkAfterRun.toString(16)}; running ${runsAfterRun}`, "REST-131");

      // ---- sidplay: REST-040, VICE-025
      const sid = psidFile();
      const sidFile = path.join(tmp, "kc.sid");
      fs.writeFileSync(sidFile, sid);
      const stored = leftover ? ftp(host, ["-T", sidFile, `ftp://${host}/Temp/${SCRATCH_DIR}/kc.sid`], { allowFail: true }) !== null : false;
      ctx.check("scratch file stored for sidplay (precondition)", stored, "FTP upload of the test SID failed");
      const play = async (verb, q) => {
        await ctx.writemem(0xc000, [0xee]);
        const r = verb === "PUT" ? await rest("PUT", `/v1/runners:sidplay?file=${encodeURIComponent(`/Temp/${SCRATCH_DIR}/kc.sid`)}${q}`) : await post(`/v1/runners:sidplay${q ? `?${q.slice(1)}` : ""}`, sid);
        await ctx.sleep(2500);
        return { status: r.status, errors: errorsOf(r), a: (await read(0xc000, 1))[0] };
      };
      const runs = { omitted: await play("PUT", ""), zero: await play("PUT", "&songnr=0"), one: await play("PUT", "&songnr=1"), three: await play("PUT", "&songnr=3"), postDefault: await play("POST", ""), postTwo: await play("POST", "&songnr=2") };
      ctx.observe("sidplay", runs);
      // init receives the song number minus one in A: start song 2 -> $41, song 1 -> $40, song 3 -> $42
      const a = (k) => runs[k].a;
      ctx.check("REST-040 songnr counts from 1; omitted or 0 plays the start song named by the file (init gets A = song - 1: $41 for the start song 2, $40 for 1, $42 for 3)", [a("omitted"), a("zero"), a("one"), a("three"), a("postDefault"), a("postTwo")].join() === [0x41, 0x41, 0x40, 0x42, 0x41, 0x41].join() && Object.values(runs).every((r) => r.status === 200),
        JSON.stringify(Object.fromEntries(Object.entries(runs).map(([k, r]) => [k, `${r.status}/${r.a?.toString(16)}`]))), "REST-040");
      ctx.check("VICE-025 PUT and POST runners:sidplay start the player: the SID's init routine ran in both forms", runs.omitted.status === 200 && runs.postDefault.status === 200 && runs.omitted.a === 0x41 && runs.postDefault.a === 0x41, `${runs.omitted.status}/${runs.omitted.a}; ${runs.postDefault.status}/${runs.postDefault.a}`, "VICE-025");
    } finally {
      try { await ctx.reset(); } catch { /* reported by the next check */ }
      const left = removeScratch(host, "/Temp", ["kc.sid"], leftover || []);
      ctx.check("scratch cleanup", left.length === 0, `left: ${left.join(", ")}`);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
};
