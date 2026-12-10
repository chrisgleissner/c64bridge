// BASIC V2 loop speed (data/sound/sid-programming-best-practices.md "Timing is Everything", SID-109/110/111) on the Ultimate
// 64 at 1 MHz. One BASIC program times FOR I=1 TO n:NEXT I with the KERNAL jiffy clock (TI) for n = 3000, 500 and 250 and
// FOR I=1 TO 3000:NEXT (no variable name), seven repetitions of the four loops, results in $C000-$C037. The same program
// runs CIA 2 timers A and B chained from the start of the first loop to the end of the last one, so that the length of a
// jiffy (CIA 2 counts phi2 whatever the CPU speed) comes from a clock independent of the KERNAL's own timer. The video
// standard is read from the KERNAL flag $02A6 and from the "System Mode" item.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { REPO } from "../../session.mjs";

const U64 = "U64 Specific Settings";
const DOC = path.join(REPO, "data/sound/sid-programming-best-practices.md");
export const REPS = 7;
export const LOOPS = [{ key: "n3000", n: 3000 }, { key: "n500", n: 500 }, { key: "n250", n: 250 }, { key: "next3000", n: 3000 }];
export const PHI2 = { PAL: 985248, NTSC: 1022727 };

/** The BASIC program (source text; the server's tokenizer makes the PRG). I is the first variable of the table. */
export const basicSource = () => [
  "10 I=0:POKE 49407,0",
  "20 POKE 56591,0:POKE 56590,0:POKE 56580,255:POKE 56581,255:POKE 56582,255:POKE 56583,255",
  "30 POKE 56591,81:POKE 56590,17:TI$=\"000000\"",
  `40 FOR R=0 TO ${REPS - 1}:B=49152+R*8`,
  "50 A=TI:FOR I=1 TO 3000:NEXT I:T=TI-A:POKE B,T AND 255:POKE B+1,INT(T/256)",
  "60 A=TI:FOR I=1 TO 500:NEXT I:T=TI-A:POKE B+2,T AND 255:POKE B+3,INT(T/256)",
  "70 A=TI:FOR I=1 TO 250:NEXT I:T=TI-A:POKE B+4,T AND 255:POKE B+5,INT(T/256)",
  "80 A=TI:FOR I=1 TO 3000:NEXT:T=TI-A:POKE B+6,T AND 255:POKE B+7,INT(T/256)",
  "90 NEXT R",
  "100 POKE 56590,0:T=TI:POKE 49280,T AND 255:POKE 49281,INT(T/256)",
  "110 FOR K=0 TO 3:POKE 49282+K,PEEK(56583-K):NEXT K",
  "120 POKE 49407,165",
].join("\n");

/** Decode $C000 (results, 8 bytes per repetition), $C080 (jiffies, CIA 2 timer B high..A low) and $C0FF. */
export function decodeBasicTiming(m) {
  const reps = [];
  for (let r = 0; r < REPS; r++) {
    const o = r * 8;
    reps.push(Object.fromEntries(LOOPS.map((l, k) => [l.key, m[o + 2 * k] + 256 * m[o + 2 * k + 1]])));
  }
  const jiffies = m[0x80] + 256 * m[0x81];
  const ticks = ((0xffff - (m[0x82] * 256 + m[0x83])) * 65536) + (0xffff - (m[0x84] * 256 + m[0x85]));
  return { reps, jiffies, ticks, done: m[0xff] === 0xa5 };
}

export const median = (a) => [...a].sort((x, y) => x - y)[(a.length - 1) >> 1];
export const range = (a) => [Math.min(...a), Math.max(...a)];

/** What the served text states (SID-109/110/111): milliseconds per iteration, jiffy ranges, ratios, percentage, standard. */
export function parseBasicTimingText(text) {
  const lines = (id) => text.split("\n").filter((s) => s.includes(`A:${id} `) || s.includes(`A:${id}>`));
  const one = (id) => { const l = lines(id)[0]; if (!l) throw new Error(`${id} not found in the served text`); return l; };
  const num = (re, s, what) => { const m = re.exec(s); if (!m) throw new Error(`${what} missing from the served text`); return m.slice(1); };
  const rng = ([lo, hi]) => [Number(lo), Number(hi ?? lo)];
  const l109 = one("SID-109"), l110 = one("SID-110"), l111 = one("SID-111");
  const ms = lines("SID-109").map((l) => Number(num(/takes (\d\.\d+) ms/, l, "SID-109 ms per iteration")[0]));
  const [a, b, c, d, e, f] = num(/(\d+) to (\d+) jiffies for 3000 iterations, (\d+) to (\d+) for 500, (\d+)(?: to (\d+))? for 250/, l110, "SID-110 jiffies");
  const ratios = num(/T1\/T2 = (\d\.\d), T1\/T3 = (\d+\.\d)/, l110, "SID-110 ratios").map(Number);
  const [predicted, lessLo, lessHi] = num(/predicts about (\d+) jiffies for 250 iterations, (\d+) to (\d+) jiffies less than measured/, l109, "SID-109 prediction").map(Number);
  const [pct] = num(/takes (\d+) % less time/, l111, "SID-111 percent");
  const [nlo, nhi, msNext] = num(/\((\d+)(?: to (\d+))? jiffies for 3000 iterations, (\d\.\d+) ms per iteration/, l111, "SID-111 jiffies");
  const standard = /Measured on[^:]*?\b(PAL|NTSC)\b/.exec(l109)?.[1];
  return { ms, n3000: rng([a, b]), n500: rng([c, d]), n250: rng([e, f]), ratios, predicted, less: [lessLo, lessHi], pct: Number(pct), next3000: rng([nlo, nhi]), msNext: Number(msNext), standard };
}

let basicModule;
async function tokenizer() {
  if (basicModule) return basicModule;
  const url = pathToFileURL(path.join(REPO, "src/tools/translation/basicTokenizer.ts")).href;
  if (globalThis.Bun) basicModule = await import(url);
  else { const { tsImport } = await import("tsx/esm/api"); basicModule = await tsImport(url, import.meta.url); }
  return basicModule;
}

const within = (v, [lo, hi]) => v >= lo && v <= hi;
// Both ends of a timed loop are read from a clock that advances every 16.67 ms, so a loop of D jiffies reads floor(D) or
// floor(D)+1 jiffies: a repetition may lie one jiffy outside a served range that came from other repetitions.
const widen = ([lo, hi], by = 1) => [lo - by, hi + by];

export default {
  assertions: ["A:SID-109", "A:SID-110", "A:SID-111"],
  targets: ["u64"],
  description: "BASIC V2 FOR/NEXT loop times at 1 MHz in jiffies, with the jiffy length from CIA 2",
  timeoutMs: 180_000,
  async run(ctx) {
    const doc = parseBasicTimingText(fs.readFileSync(DOC, "utf8"));
    await ctx.configSet(U64, "Turbo Control", "Off");
    const systemMode = await ctx.configGet(U64, "System Mode");
    const { basicToPrg } = await tokenizer();
    await ctx.writemem(0xc0ff, [0]);
    await ctx.runPrg(basicToPrg(basicSource()));
    // No reads while the program runs: a REST read stops the CPU, which would lengthen the loop being timed.
    await ctx.sleep(66_000);
    let m = await ctx.readmem(0xc000, 0x100);
    for (let tries = 0; m[0xff] !== 0xa5 && tries < 6; tries++) { await ctx.sleep(10_000); m = await ctx.readmem(0xc000, 0x100); }
    const d = decodeBasicTiming(m);
    ctx.check("the program finished", d.done, "flag at $C0FF not set");
    const [palFlag] = await ctx.readmem(0x02a6, 1);
    const standard = palFlag === 1 ? "PAL" : "NTSC";
    // Screen state: BASIC leaves $D011 bit 4 set (display enabled).
    const [d011] = await ctx.readmem(0xd011, 1);
    const phi2 = PHI2[standard];
    const ticksPerJiffy = d.ticks / d.jiffies;
    const perJiffyMs = (ticksPerJiffy / phi2) * 1000;
    const col = (key) => d.reps.map((r) => r[key]);
    const med = Object.fromEntries(LOOPS.map((l) => [l.key, median(col(l.key))]));
    const msPerIteration = Object.fromEntries(LOOPS.map((l) => [l.key, range(col(l.key)).map((j) => +((j * perJiffyMs) / l.n).toFixed(3))]));
    ctx.artifact("basic-timing.json", { standard, systemMode, jiffies: d.jiffies, ticks: d.ticks, perJiffyMs, reps: d.reps, med, msPerIteration });
    ctx.observe("basicTiming", { standard, systemMode, kernalPalFlag: palFlag, d011: d011.toString(16), jiffies: d.jiffies, ticks: d.ticks, ticksPerJiffy: +ticksPerJiffy.toFixed(2), msPerJiffy: +perJiffyMs.toFixed(4), reps: d.reps, median: med, msPerIteration });
    ctx.check("video standard: KERNAL flag and System Mode agree, display enabled", systemMode === standard && (d011 & 0x10) !== 0, `System Mode ${systemMode}, $02A6 ${palFlag}, $D011 ${d011.toString(16)}`);
    // The jiffy is 1/60 s to within 0.1 percent (16.667 ms; the whole run lasts 3,470 jiffies, so the one-jiffy
    // resolution of both ends is 0.03 percent).
    ctx.check("a jiffy lasts 1/60 s (CIA 2)", Math.abs(perJiffyMs - 1000 / 60) < 0.017, `${perJiffyMs.toFixed(4)} ms`);
    // SID-109: the served milliseconds per iteration against the median of the 3000-iteration loop. One jiffy is 0.0056 ms
    // per iteration, and the text gives two decimals (0.005): 0.011.
    const msMedian = (med.n3000 * perJiffyMs) / 3000;
    for (const served of doc.ms) ctx.check("SID-109 ms per iteration of FOR I=1 TO 3000:NEXT I", Math.abs(msMedian - served) <= 0.011, `measured ${msMedian.toFixed(4)}, served ${served}`, "SID-109");
    ctx.check("SID-109 the video standard of the text is the measured one", doc.standard === standard, `served ${doc.standard}, measured ${standard}`, "SID-109");
    // Linearity: the line through the means of the 3000 and 500 loops predicts the 250 figure. A mean of seven readings of
    // whole jiffies has an error of about 0.3 jiffy, and the line amplifies the 500 term by 1.1: the tolerance is one jiffy.
    const mean = (key) => col(key).reduce((a, b) => a + b, 0) / REPS;
    const predicted = mean("n500") - ((mean("n3000") - mean("n500")) / 2500) * 250;
    const over = mean("n250") - predicted;
    ctx.check("SID-109 linear growth: the line through 3000 and 500 gives the served prediction for 250 iterations", Math.abs(predicted - doc.predicted) <= 1 && within(over, widen(doc.less)), `predicted ${predicted.toFixed(1)}, measured ${med.n250}, served ${doc.predicted} and ${doc.less.join(" to ")} less`, "SID-109");
    for (const [key, id] of [["n3000", "SID-110"], ["n500", "SID-110"], ["n250", "SID-110"], ["next3000", "SID-111"]]) {
      const r = range(col(key)), w = widen(doc[key]);
      ctx.check(`${id} ${key}: every repetition within one jiffy of the served range`, within(r[0], w) && within(r[1], w), `measured ${r.join(" to ")}, served ${doc[key].join(" to ")}`, id);
    }
    // A median of whole jiffies of the 250 loop (22) is uncertain by 0.5 jiffy, 2.3 percent of the ratio 10.8: 0.3.
    ctx.check("SID-110 ratios of the medians", Math.abs(med.n3000 / med.n500 - doc.ratios[0]) <= 0.3 && Math.abs(med.n3000 / med.n250 - doc.ratios[1]) <= 0.3, `${(med.n3000 / med.n500).toFixed(2)}, ${(med.n3000 / med.n250).toFixed(2)}, served ${doc.ratios.join(", ")}`, "SID-110");
    const less = (100 * (med.n3000 - med.next3000)) / med.n3000;
    ctx.check("SID-111 NEXT without the variable takes the served percentage less time", Math.abs(less - doc.pct) <= 1, `measured ${less.toFixed(1)} %, served ${doc.pct} %`, "SID-111");
    const msNext = (med.next3000 * perJiffyMs) / 3000;
    ctx.check("SID-111 ms per iteration of NEXT without the variable", Math.abs(msNext - doc.msNext) <= 0.011, `measured ${msNext.toFixed(4)}, served ${doc.msNext}`, "SID-111");
  },
};
