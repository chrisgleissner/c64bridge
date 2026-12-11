// VICE 3.10 command-line behaviour that the served documents tell agents to use: recording audio (the sid-music skill), the
// resources behind -sidextra and -sid2address to -sid8address (data/sound/sidwave.md), and -warp, -pal and -ntsc
// (data/gamedev/toolchain.md). Each check starts x64sc, through the server's own launcher (src/vice/process.ts, which
// passes -sounddev dummy first) or directly, and looks at the files it writes, its resources or the machine it emulates.
// Nothing here uses a device.
import fs from "node:fs";
import path from "node:path";
import { delay, runVice, startSession } from "../vice.mjs";

const PAL_HZ = 985248; // CPU cycles per second of a PAL C64

// Highest raster line over 33 frames: $C202 holds the highest low byte among the lines 256 and above, $C203 is 1 when there were any.
const RASTER = `* = $c000
 sei
 lda #$00
 sta $c202
 sta $c203
 sta $fb
 tax
loop: lda $d011
 asl
 lda $d012
 bcc next
 ldy #$01
 sty $c203
 cmp $c202
 bcc next
 sta $c202
next: inx
 bne loop
 inc $fb
 lda $fb
 cmp #$80
 bne loop
 lda #$a5
 sta $c2ff
done: jmp done
`;

/** Fields of a RIFF/WAVE file as written by VICE, or an error text. */
function wav(file) {
  if (!fs.existsSync(file)) return { error: "missing" };
  const b = fs.readFileSync(file);
  if (b.length < 44) return { error: `${b.length} bytes` };
  const info = { size: b.length, riff: b.toString("latin1", 0, 4), wave: b.toString("latin1", 8, 12), riffSize: b.readUInt32LE(4), channels: b.readUInt16LE(22), rate: b.readUInt32LE(24), bits: b.readUInt16LE(34), data: b.toString("latin1", 36, 40), dataSize: b.readUInt32LE(40) };
  info.seconds = info.dataSize / (info.rate * info.channels * (info.bits / 8));
  return info;
}

export default {
  assertions: ["A:SWV-036", "A:SWV-274", "A:TCH-032"],
  targets: ["vice"],
  description: "x64sc 3.10: audio recording with -sounddev and -soundrecdev, the resources of -sidextra and -sid2address to -sid8address, -warp, -pal and -ntsc",
  timeoutMs: 600000,
  async run(ctx) {
    const chk = (ids, key, ok, detail) => ctx.check(key, ok, detail, ids);
    const section = async (label, fn) => { try { await fn(); } catch (e) { ctx.check(`${label}: ran to the end`, false, String(e?.message ?? e)); } };
    const CYCLES = 5_000_000;
    const expected = CYCLES / PAL_HZ;
    const wellFormed = (w) => !w.error && w.riff === "RIFF" && w.wave === "WAVE" && w.data === "data" && w.riffSize === w.size - 8 && w.dataSize === w.size - 44;
    const closeTo = (w, seconds = expected) => !w.error && w.riff === "RIFF" && w.wave === "WAVE" && w.data === "data" && w.riffSize === w.size - 8 && w.dataSize === w.size - 44 && Math.abs(w.seconds - seconds) <= seconds * 0.03;

    await section("recording", async () => {
      // 10 POKE54296,15:POKE54276,65 sets the SID volume to 15 and gates voice 1 on. -autostart turns warp mode on while the program loads.
      const tune = Buffer.from([0x01, 0x08, 0x1a, 0x08, 0x0a, 0x00, 0x97, 0x35, 0x34, 0x32, 0x39, 0x36, 0x2c, 0x31, 0x35, 0x3a, 0x97, 0x35, 0x34, 0x32, 0x37, 0x36, 0x2c, 0x36, 0x35, 0x00, 0x00, 0x00]);
      const files = { "tune.prg": tune };
      const idle = ["-limitcycles", String(CYCLES)];
      const play = ["-drive8type", "1541", "-autostart", "tune.prg", "-limitcycles", String(CYCLES + 4_000_000)];
      // (a) -sounddev wav records by itself, at normal speed.
      const a = await runVice(["-sounddev", "wav", "-soundarg", "a.wav", ...idle]);
      // (b) -sounddev dump with -soundrecdev wav: register writes and audio, the load by -autostart runs in warp mode, after it the program runs at normal speed.
      const b = await runVice(["-sounddev", "dump", "-soundarg", "b.dump", "-soundrecdev", "wav", "-soundrecarg", "b.wav", ...play], { files });
      // (c) the server's default -sounddev dummy with -soundrecdev wav only.
      const c = await runVice(["-sounddev", "dummy", "-soundrecdev", "wav", "-soundrecarg", "c.wav", ...idle]);
      // (d) -sounddev dump without -soundarg.
      const d = await runVice(["-sounddev", "dump", ...play], { files });
      try {
        const wa = wav(path.join(a.dir, "a.wav")), wb = wav(path.join(b.dir, "b.wav")), wc = wav(path.join(c.dir, "c.wav"));
        const dump = fs.existsSync(path.join(b.dir, "b.dump")) ? fs.readFileSync(path.join(b.dir, "b.dump"), "utf8").split("\n").filter(Boolean) : [];
        const dumpOk = dump.length > 0 && dump.every((l) => /^\d+ \d+ \d+$/.test(l));
        const dumpHasProgram = dump.some((l) => l.split(" ")[1] === "24" && l.split(" ")[2] === "15") && dump.some((l) => l.split(" ")[1] === "4" && l.split(" ")[2] === "65");
        const defaultDump = path.join(d.dir, "vicesnd.sid");
        ctx.observe("recording", { a: wa, b: wb, c: wc, dumpLines: dump.length, dumpHead: dump.slice(0, 3), dumpHasProgram, defaultDump: fs.existsSync(defaultDump), exit: [a.code, b.code, c.code, d.code], expectedSeconds: expected });
        chk("SWV-036", `-sounddev wav -soundarg a.wav -limitcycles ${CYCLES} writes a complete RIFF/WAVE file (RIFF and data sizes match the file size) of ${expected.toFixed(2)} s (3%) of audio`, closeTo(wa), JSON.stringify(wa));
        chk("SWV-036", "-sounddev dump -soundarg b.dump -soundrecdev wav -soundrecarg b.wav writes a complete WAVE file of more than 1 s (the -autostart run: warp mode is on while the program loads, so the file is shorter than the run) and a dump of lines \"<cycles> <register> <value>\" that holds the program's SID writes ($D418 = 15, $D404 = 65)", wellFormed(wb) && wb.seconds > 1 && dumpOk && dumpHasProgram, JSON.stringify({ wb, dump: dump.length, dumpOk, dumpHasProgram }));
        chk("SWV-036", "-soundrecdev wav with -sounddev dummy (the server's default) leaves a WAVE file with a header and no audio (data size 0, 44 bytes)", !wc.error && wc.size === 44 && wc.dataSize === 0, JSON.stringify(wc));
        chk("SWV-036", "-sounddev dump without -soundarg writes vicesnd.sid in the working directory", fs.existsSync(defaultDump) && fs.statSync(defaultDump).size > 0, String(fs.existsSync(defaultDump)));
      } finally { a.cleanup(); b.cleanup(); c.cleanup(); d.cleanup(); }
      // The same through the server's launcher (src/vice/process.ts): -sounddev dummy first, the arguments after it; warp mode on unless stated.
      const dir = fs.mkdtempSync(path.join(ctx.workDir, "rec-"));
      try {
        const variants = {
          dummyRec: { warp: false, extra: ["-soundrecdev", "wav", "-soundrecarg", "dummyRec.wav"] },
          dumpRec: { warp: false, extra: ["-sounddev", "dump", "-soundarg", "dumpRec.dump", "-soundrecdev", "wav", "-soundrecarg", "dumpRec.wav"] },
          dumpRecWarp: { warp: true, extra: ["-sounddev", "dump", "-soundarg", "dumpRecWarp.dump", "-soundrecdev", "wav", "-soundrecarg", "dumpRecWarp.wav"] },
          wavPlay: { warp: false, extra: ["-sounddev", "wav", "-soundarg", "wavPlay.wav"] },
          wavPlayWarp: { warp: true, extra: ["-sounddev", "wav", "-soundarg", "wavPlayWarp.wav"] },
        };
        const got = {};
        for (const [key, v] of Object.entries(variants)) {
          const extra = v.extra.map((x) => (x.endsWith(".wav") || x.endsWith(".dump") ? path.join(dir, x) : x));
          const s = await startSession({ warp: v.warp, extraArgs: [...extra, "-limitcycles", String(CYCLES)] });
          await delay((v.warp ? 0 : CYCLES / PAL_HZ * 1000) + 4000);
          await s.close();
          got[key] = wav(path.join(dir, `${key}.wav`));
        }
        ctx.observe("recordingThroughLauncher", got);
        chk("SWV-036", "started like the server starts it (-sounddev dummy before the other arguments), -soundrecdev wav alone records no audio (44 bytes)", !got.dummyRec.error && got.dummyRec.size === 44, JSON.stringify(got.dummyRec));
        chk("SWV-036", "with -sounddev dump added, -soundrecdev wav records the full audio of the run when warp mode is off", closeTo(got.dumpRec), JSON.stringify(got.dumpRec));
        chk("SWV-036", "-sounddev wav -soundarg records the full audio of the run when warp mode is off", closeTo(got.wavPlay), JSON.stringify(got.wavPlay));
        chk("SWV-036", "with warp mode on (-warp), neither recording variant records any audio: the files hold only the 44-byte header (VICE does not write samples while warp mode is on, src/sound.c:1572)", [got.dumpRecWarp, got.wavPlayWarp].every((w) => !w.error && w.size === 44 && w.dataSize === 0), JSON.stringify({ dumpRecWarp: got.dumpRecWarp, wavPlayWarp: got.wavPlayWarp }));
      } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    });

    await section("SID options", async () => {
      const s = await startSession({ extraArgs: ["-sidextra", "7", "-sid2address", "0xd420", "-sid3address", "0xd440", "-sid4address", "0xd460", "-sid5address", "0xd480", "-sid6address", "0xd4a0", "-sid7address", "0xd4c0", "-sid8address", "0xd4e0"] });
      try {
        const values = { SidStereo: await s.resource("SidStereo") };
        for (let i = 2; i <= 8; i++) values[`Sid${i}AddressStart`] = await s.resource(`Sid${i}AddressStart`);
        ctx.observe("sidOptions", values);
        chk("SWV-274", "-sidextra 7 sets the resource SidStereo to 7 and -sid2address to -sid8address 0xd420 ... 0xd4e0 set Sid2AddressStart to Sid8AddressStart to those values", values.SidStereo === 7 && [2, 3, 4, 5, 6, 7, 8].every((i) => values[`Sid${i}AddressStart`] === 0xd400 + 0x20 * (i - 1)), JSON.stringify(values));
        // The options are the only way these resources change: without them SidStereo is 0.
      } finally { await s.close(); }
      const plain = await startSession();
      try {
        chk("SWV-274", "without the options SidStereo is 0 (the resource value above comes from -sidextra)", (await plain.resource("SidStereo")) === 0, String(await plain.resource("SidStereo")));
      } finally { await plain.close(); }
    });

    await section("video standards and warp", async () => {
      const lines = {};
      for (const std of ["-pal", "-ntsc"]) {
        const s = await startSession({ extraArgs: [std] });
        try {
          await s.waitReady();
          const { prg: raster } = await ctx.assemble(RASTER);
          const r = await s.runProgram(raster, { entry: 0xc000, at: 0xc200, length: 0x10, timeoutMs: 60000 });
          lines[std] = r[3] === 1 ? 256 + r[2] : r[2];
        } finally { await s.close(); }
      }
      ctx.observe("highestRasterLine", lines);
      chk("TCH-032", "x64sc -pal reaches raster line 311 and x64sc -ntsc raster line 262 (PAL and NTSC are both available)", lines["-pal"] === 311 && lines["-ntsc"] === 262, JSON.stringify(lines));
      // Warp: no speed limit. A run of 20,000,000 cycles is 20.3 s of C64 time; without -warp x64sc takes that long.
      const cycles = 5_000_000, c64Seconds = cycles / PAL_HZ;
      const slow = await runVice(["-sounddev", "dummy", "-limitcycles", String(cycles)]);
      const fast = await runVice(["-sounddev", "dummy", "-warp", "-limitcycles", String(cycles)]);
      const start = await runVice(["-sounddev", "dummy", "-warp", "-limitcycles", "1000"]);
      try {
        ctx.observe("warp", { c64Seconds, normalWallMs: slow.ms, warpWallMs: fast.ms, startOnlyMs: start.ms });
        chk("TCH-032", `5,000,000 cycles (${c64Seconds.toFixed(2)} s of C64 time) take at least that long without -warp and, after the start-up time (a 1000-cycle run), less than half of it with -warp`, slow.ms / 1000 >= c64Seconds && (fast.ms - start.ms) / 1000 < c64Seconds / 2, JSON.stringify({ slow: slow.ms, fast: fast.ms, start: start.ms }));
      } finally { slow.cleanup(); fast.cleanup(); start.cleanup(); }
    });
  },
};
