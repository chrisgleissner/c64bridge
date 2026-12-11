// Turbo configuration items and the rule for a `.cfg` file (data/ultimate/hardware.md "Turbo (CPU speed)"): the items of store
// `U64 Specific Settings` and their defaults over REST, REST value matching (leading space), the store names that REST accepts,
// and what UCI LOAD_CONFIG and the sidecar `.cfg` of run_prg do with valid, invalid, unknown and misplaced lines.
// Method: every `.cfg` is written to /Temp/_kc-scratch over FTP and loaded by a C64 program with UCI LOAD_CONFIG (04 50), or by
// REST run_prg file= (sidecar). After each load the items are read back over REST. One more program times the CPU speed in
// Manual mode around a LOAD_CONFIG with an invalid line (the file also sets a new CPU Speed) and a following valid LOAD_CONFIG
// of another store: the speed must change only after the second one. The runner restores every item set through ctx.configSet.
import fs from "node:fs";
import path from "node:path";
import { BASIC_STUB, HOSTS } from "../device.mjs";
import { readItem } from "../config-item.mjs";
import { ascii, parseSlot, uciProgram } from "../uci-asm.mjs";
import { SCRATCH_DIR, ftp, makeScratch, removeScratch } from "../ftp.mjs";
import { LOOP_CYCLES, MEASURE, PHI2 } from "./turbo-registers.mjs";

const STORE = "U64 Specific Settings";
const NO_ITEM = "No Such Item";
const RUN = Date.now().toString(36).slice(-4);
export const BASELINE = { "Turbo Control": "Off", "CPU Speed": " 1", "Badline Timing": "Enabled", "SuperCPU Detect (D0BC)": "Disabled" };
const OK = "00,OK", ERRORS = "89,CONFIG FILE HAD ERRORS";

/** The labels that depend on the model: the registers mode of this model, the other model's label, a CPU Speed value outside the list. */
export const modelLabels = (target) => (target === "c64u"
  ? { regs: "C64U Turbo Registers", other: "U64 Turbo Registers", outside: "5", top: "64" }
  : { regs: "U64 Turbo Registers", other: "C64U Turbo Registers", outside: "64", top: "48" });

/** IDs that each variant verifies. */
export const VARIANT_IDS = {
  pair: ["ULT-036", "ULT-022"], spaced: ["ULT-037"], tabs: ["ULT-037"], mhz: ["ULT-037", "ULT-201"], outside: ["ULT-038", "ULT-201"],
  otherLabel: ["ULT-038", "ULT-201"], unknownItem: ["ULT-042"], unknownStore: ["ULT-042"], noStore: ["ULT-042"], longLog: ["ULT-201"],
};

/**
 * The log of S_read_from_file is a StreamTextLog of 512 bytes with 508 usable: after 508 characters the next one is written at the
 * start again (software/io/stream/stream_textlog.h), and the UCI reply data is the buffer up to the write position, at most 511 bytes.
 * `lines` are the invalid CPU Speed lines of a file whose store header is line 1.
 */
export function logLengthAfterWrap(lines, size = 508) {
  const written = lines.map((v, i) => `Line ${i + 2}: Value '${v}' is not a valid choice for item CPU Speed\n`).join("").length;
  return written === 0 ? 0 : ((written - 1) % size) + 1;
}
const LONG_VALUES = Array.from({ length: 30 }, (_, i) => `bogus${i}`);

const section = (lines, store = STORE) => `[${store}]\n${lines.join("\n")}\n`;

/**
 * The `.cfg` variants. `status` is the UCI status, `after` the items that must read this value over REST afterwards (every other
 * item of BASELINE must keep its baseline value), `log` is a text the reply data must contain, `logLength` the exact reply length.
 */
export function variants(target) {
  const m = modelLabels(target);
  return [
    { name: "pair", text: section(["Turbo Control=Manual", "CPU Speed=4"]), status: OK, after: { "Turbo Control": "Manual", "CPU Speed": " 4" }, logLength: 0 },
    { name: "spaced", text: section(["Turbo Control=  manual ", "CPU Speed= 6"]), status: OK, after: { "Turbo Control": "Manual", "CPU Speed": " 6" }, logLength: 0 },
    { name: "tabs", text: section(["CPU Speed=\t10\t"]), status: OK, after: { "CPU Speed": "10" }, logLength: 0 },
    { name: "mhz", text: section(["CPU Speed=4 MHz", "Badline Timing=Disabled"]), status: ERRORS, after: { "Badline Timing": "Disabled" }, log: "Line 2: Value '4 MHz' is not a valid choice for item CPU Speed" },
    { name: "outside", text: section([`CPU Speed=${m.outside}`, "Badline Timing=Disabled"]), status: ERRORS, after: { "Badline Timing": "Disabled" }, log: `Value '${m.outside}' is not a valid choice for item CPU Speed` },
    { name: "otherLabel", text: section([`Turbo Control=${m.other}`, "Badline Timing=Disabled"]), status: ERRORS, after: { "Badline Timing": "Disabled" }, log: `Value '${m.other}' is not a valid choice` },
    { name: "unknownItem", text: section([`${NO_ITEM}=1`, "Badline Timing=Disabled"]), status: OK, after: { "Badline Timing": "Disabled" }, log: `Line 2: Item '${NO_ITEM}' not found` },
    { name: "unknownStore", text: `[No Such Store]\nFoo=1\n${section(["Badline Timing=Disabled"])}`, status: OK, after: { "Badline Timing": "Disabled" }, log: "Line 1: Store name 'No Such Store' not found" },
    { name: "noStore", text: "Badline Timing=Disabled\n", status: ERRORS, after: {}, log: "Line 1: Not inside valid store." },
    { name: "longLog", text: section(LONG_VALUES.map((v) => `CPU Speed=${v}`)), status: ERRORS, after: {}, logLength: logLengthAfterWrap(LONG_VALUES) },
  ];
}

/** Failures of one variant: `got` = { status, log, logLength, items } where items holds the four turbo items read over REST. */
export function variantFailures(v, got) {
  const f = [];
  if (got.status !== v.status) f.push(`${v.name}: status ${got.status}, expected ${v.status}`);
  if (v.log && !String(got.log).includes(v.log)) f.push(`${v.name}: reply data "${got.log}" lacks "${v.log}"`);
  if (v.logLength !== undefined && got.logLength !== v.logLength) f.push(`${v.name}: reply data ${got.logLength} bytes, expected ${v.logLength}`);
  for (const [item, base] of Object.entries(BASELINE)) {
    const want = v.after[item] ?? base;
    if (got.items[item] !== want) f.push(`${v.name}: ${item} reads "${got.items[item]}", expected "${want}"`);
  }
  return f;
}

/**
 * The CPU speed (cycles per phi2) around the two loads of the effect program; `ratios` = [before, after the load with an invalid
 * line, after the following valid load]. Speeds are the ones of Manual mode: `from` before and after the invalid load (not applied
 * to the hardware), `to` after the valid load. near() is 3 percent, far below the factor of 4 between the two speeds.
 */
export function effectFailures({ ratios, items }, from, to) {
  const near = (a, b) => Math.abs(a / b - 1) < 0.03;
  const f = [];
  if (!near(ratios[0], from)) f.push(`before: ${ratios[0]}x, expected ${from}x`);
  if (!near(ratios[1], from)) f.push(`after the load with an invalid line: ${ratios[1]}x, expected ${from}x (not applied)`);
  if (items.afterInvalid !== to.item) f.push(`CPU Speed over REST after the invalid load: "${items.afterInvalid}", expected "${to.item}" (stored in RAM)`);
  if (!near(ratios[2], to.ratio)) f.push(`after the following valid load: ${ratios[2]}x, expected ${to.ratio}x (applied)`);
  return f;
}

const ratioAt = (m, o) => LOOP_CYCLES / ((0xffff - m.readUInt16BE(o)) * 65536 + (0xffff - m.readUInt16BE(o + 2)));


/** $D031 and $D030 as the CPU reads them, stored at $C100/$C101; $C1FF = $A5 when done. `write` first writes $0F to $D031. */
export const d031Program = (write, poll = false) => `${BASIC_STUB}
start: sei
${write ? " lda #$0f\n sta $d031\n" : ""} lda $d031
 sta $c100
 lda $d030
 sta $c101
 lda #$a5
 sta $c1ff
${poll ? "hang: lda $d031\n sta $c102\n jmp hang" : "hang: jmp hang"}
`;

/** Failures of ULT-200 (value cleared by a reset in Manual mode): `got` holds $D031 as read after each sequence. */
export function retainedFailures({ written, unchanged, afterSwitchOnly, afterRegsReset, afterManualReset }) {
  const f = [];
  // Control: while Turbo Control stays unchanged the value stays, so a clear after the switch is caused by the switch.
  if (unchanged !== 0x0f) f.push(`with Turbo Control unchanged and no reset $D031 reads $${unchanged?.toString(16)}, expected $0F (the value stays)`);
  if (afterSwitchOnly !== 0x00) f.push(`after switching to Manual and back without a reset $D031 reads $${afterSwitchOnly?.toString(16)}, expected $00 (the switch clears it)`);
  if (written !== 0x0f) f.push(`$D031 reads $${written?.toString(16)} after writing $0F in the registers mode`);
  if (afterRegsReset !== 0x00) f.push(`after a reset in the registers mode $D031 reads $${afterRegsReset?.toString(16)}, expected $00`);
  if (afterManualReset !== 0x00) f.push(`after a reset in Manual mode and the switch back $D031 reads $${afterManualReset?.toString(16)}, expected $00 (cleared)`);
  return f;
}

/** One LOAD_CONFIG after the 1 MHz hold, the speed timed before, after the first and after the second load. */
export function effectProgram(first, second) {
  const measure = MEASURE.replace("lda #$c0\n sta $fc", "lda #$c3\n sta $fc");
  if (measure === MEASURE) throw new Error("MEASURE no longer stores through $C0xx");
  const wait = ` lda #$7f
 sta $dd0d
 lda #0
 sta $dd0e
 sta $dd0f
 lda #$ff
 sta $dd04
 sta $dd05
 sta $dd06
 sta $dd07
 lda #$51
 sta $dd0f
 lda #$11
 sta $dd0e
wt: lda $dd06
 cmp #$ab
 bcs wt
 lda $d011
 and #$ef
 sta $d011
 ldx #$00
 jsr measure`;
  const cmd = (name, i) => ({ bytes: [0x04, 0x50, ...ascii(name), 0], after: ` ldx #$${(4 * (i + 1)).toString(16).padStart(2, "0")}\n jsr measure\n` });
  return uciProgram([cmd(first, 0), cmd(second, 1)], { stub: BASIC_STUB, pre: ` jmp pgo\n${measure}pgo:\n${wait}` });
}

export default {
  assertions: ["A:ULT-021", "A:ULT-022", "A:ULT-025", "A:ULT-026", "A:ULT-200", "A:ULT-036", "A:ULT-037", "A:ULT-038", "A:ULT-201", "A:ULT-040", "A:ULT-042", "A:ULT-043", "A:ULT-045"],
  targets: ["u64", "c64u", "u2"],
  description: "Turbo items and defaults over REST, REST value matching and store names, and LOAD_CONFIG and sidecar .cfg files with valid, spaced, invalid, unknown and misplaced lines",
  timeoutMs: 420000,
  async run(ctx) {
    const rest = async (method, p, opts) => ctx.rest(method, p, opts);
    const enc = encodeURIComponent;
    if (ctx.target === "u2") {
      // ULT-043 on the U2 family, which has no turbo: an item whose value has a leading space (Audio Output Settings / Vol Master).
      const CAT = "Audio Output Settings", ITEM = "Vol Master";
      const item = await readItem(ctx, CAT, ITEM);
      ctx.observe("u2Item", { status: item.status, values: item.values });
      const spaced = (item.values ?? []).find((v) => v.startsWith(" "));
      ctx.check("the item has a value with a leading space", Boolean(spaced), JSON.stringify(item.values));
      const bare = spaced.trim(), other = item.values.find((v) => v !== spaced);
      await ctx.configSet(CAT, ITEM, other);
      const put = async (v) => { const r = await rest("PUT", `/v1/configs/${enc(CAT)}/${enc(ITEM)}?value=${enc(v)}`); return { http: r.status, now: await ctx.configGet(CAT, ITEM) }; };
      const without = await put(bare), withSpace = await put(spaced), upper = await put(` ${bare.toUpperCase()}`);
      ctx.observe("u2Put", { without, withSpace, upper });
      ctx.check("REST PUT without the leading space is refused (400) and changes nothing; with it, or in other case, it is accepted", without.http === 400 && without.now === other && withSpace.now === spaced && upper.now === spaced, JSON.stringify({ without, withSpace, upper, other }), "ULT-043");
      return;
    }
    const host = HOSTS[ctx.target];
    const m = modelLabels(ctx.target);
    // First-seen values of the four items are registered before anything changes them, so the runner restores the originals.
    // The value is read and checked first: a failed read must not register undefined as the original.
    for (const k of Object.keys(BASELINE)) {
      const original = await ctx.configGet(STORE, k);
      if (typeof original !== "string" || original === "") throw new Error(`cannot read the original value of ${k}: ${JSON.stringify(original)}`);
      await ctx.configSet(STORE, k, original);
    }
    const items = async () => Object.fromEntries(await Promise.all(Object.keys(BASELINE).map(async (k) => [k, await ctx.configGet(STORE, k)])));
    const baseline = async () => { for (const [k, v] of Object.entries(BASELINE)) await ctx.configSet(STORE, k, v); };

    // ULT-021, ULT-025, ULT-026: the items, their values and defaults over REST.
    const described = {};
    for (const k of Object.keys(BASELINE)) { const r = await readItem(ctx, STORE, k); described[k] = { status: r.status, values: r.values, default: r.item?.default }; }
    ctx.observe("items", described);
    ctx.check("the four turbo items are in store U64 Specific Settings", Object.values(described).every((d) => d.status === 200), JSON.stringify(described), "ULT-021");
    ctx.check("Badline Timing: Disabled, Enabled; default Enabled", JSON.stringify(described["Badline Timing"].values) === JSON.stringify(["Disabled", "Enabled"]) && described["Badline Timing"].default === "Enabled", JSON.stringify(described["Badline Timing"]), "ULT-025");
    ctx.check("SuperCPU Detect (D0BC): Disabled, Enabled; default Disabled", JSON.stringify(described["SuperCPU Detect (D0BC)"].values) === JSON.stringify(["Disabled", "Enabled"]) && described["SuperCPU Detect (D0BC)"].default === "Disabled", JSON.stringify(described["SuperCPU Detect (D0BC)"]), "ULT-026");

    // ULT-043: REST needs the leading space; case does not matter.
    await ctx.configSet(STORE, "CPU Speed", " 2");
    const put = async (v) => { const r = await rest("PUT", `/v1/configs/${enc(STORE)}/${enc("CPU Speed")}?value=${enc(v)}`); return { http: r.status, now: await ctx.configGet(STORE, "CPU Speed") }; };
    const bare = await put("4"), spaced = await put(" 4");
    await ctx.configSet(STORE, "Turbo Control", "Off");
    const lower = await rest("PUT", `/v1/configs/${enc(STORE)}/${enc("Badline Timing")}?value=disabled`);
    await ctx.configSet(STORE, "Badline Timing", "Enabled");
    const lowerNow = await ctx.configGet(STORE, "Badline Timing");
    ctx.observe("restValue", { bare, spaced, lowerHttp: lower.status, lowerNow });
    ctx.check("REST PUT value=4 is refused (400) and changes nothing, value=%204 sets ' 4'", bare.http === 400 && bare.now === " 2" && spaced.http === 200 && spaced.now === " 4", JSON.stringify({ bare, spaced }), "ULT-043");
    ctx.check("REST PUT matches the value apart from case", lower.status === 200 && lowerNow === "Enabled", `HTTP ${lower.status}`, "ULT-043");

    // ULT-045: store names of GET, PUT and POST.
    const flip = (await ctx.configGet(STORE, "Badline Timing")) === "Enabled" ? "Disabled" : "Enabled";
    const getAlias = await rest("GET", `/v1/configs/${enc("C64U Specific Settings")}`);
    const putAlias = await rest("PUT", `/v1/configs/${enc("C64U Specific Settings")}/${enc("Badline Timing")}?value=${flip}`);
    const afterPut = await ctx.configGet(STORE, "Badline Timing");
    const post = await rest("POST", "/v1/configs", { body: JSON.stringify({ "C64U Specific Settings": { "Badline Timing": flip } }), headers: { "Content-Type": "application/json" } });
    const afterPost = await ctx.configGet(STORE, "Badline Timing");
    const postMain = await rest("POST", "/v1/configs", { body: JSON.stringify({ [STORE]: { "Badline Timing": flip === "Enabled" ? "Disabled" : "Enabled" } }), headers: { "Content-Type": "application/json" } });
    ctx.observe("storeNames", { getAlias: getAlias.status, putAlias: putAlias.status, afterPut, post: post.status, afterPost, postMain: postMain.status });
    ctx.check("GET and PUT with the alias C64U Specific Settings answer 404 and change nothing; POST /v1/configs with the alias sets the item", getAlias.status === 404 && putAlias.status === 404 && afterPut === (flip === "Enabled" ? "Disabled" : "Enabled") && post.status === 200 && afterPost === flip, JSON.stringify({ getAlias: getAlias.status, putAlias: putAlias.status, afterPut, post: post.status, afterPost, flip }), "ULT-045");
    await ctx.configSet(STORE, "Badline Timing", "Enabled");

    // The .cfg files.
    await ctx.configSet("C64 and Cartridge Settings", "Command Interface", "Enabled");
    await ctx.configSet("Audio Mixer", "Vol Drive 1", "-13 dB");
    const dir = `/Temp/${SCRATCH_DIR}`;
    const leftover = makeScratch(host, "/Temp");
    ctx.check("scratch folder on /Temp", leftover !== false, "cannot create /Temp scratch folder");
    const files = [];
    const put1 = (name, bytes) => {
      const local = path.join(ctx.workDir, `tc-${name}`);
      fs.writeFileSync(local, bytes);
      try { ftp(host, ["-T", local, `ftp://${host}${dir}/${name}`]); } finally { fs.rmSync(local, { force: true }); }
      files.push(name);
    };
    const results = {};
    ctx.observe("variants", results);
    try {
      const list = variants(ctx.target);
      for (const v of list) put1(`${v.name}${RUN}.cfg`, v.text);
      for (const v of list) {
        await baseline();
        await ctx.runPrg(uciProgram([[0x04, 0x50, ...ascii(`${dir}/${v.name}${RUN}.cfg`), 0]], { stub: BASIC_STUB }));
        await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 30000 });
        const slot = parseSlot(await ctx.readmem(0xc000, 128));
        const got = { status: slot.status, log: slot.resp, logLength: slot.respCount, items: await items() };
        results[v.name] = got;
        const f = variantFailures(v, got);
        ctx.check(`${v.name}: ${v.status === OK ? "status 00,OK" : "status 89"}, items ${JSON.stringify(v.after)}`, f.length === 0, f.join("; "), VARIANT_IDS[v.name]);
      }

      // ULT-040 (sidecar): REST run_prg file= applies the valid lines of a file with an invalid line and skips the invalid one.
      const { prg } = await ctx.assemble("* = $c000\n sei\nloop: jmp loop\n");
      put1(`sc${RUN}.prg`, prg);
      put1(`sc${RUN}.cfg`, section(["CPU Speed=4 MHz", "Turbo Control=Manual", "Badline Timing=Disabled"]));
      await baseline();
      const started = await rest("PUT", `/v1/runners:run_prg?file=${enc(`${dir}/sc${RUN}.prg`)}`);
      await ctx.sleep(3000);
      const sidecar = { http: started.status, items: await items() };
      results.sidecar = sidecar;
      ctx.check("sidecar .cfg of run_prg file=: the invalid CPU Speed line is skipped, the valid lines are applied", started.status < 300 && sidecar.items["CPU Speed"] === " 1" && sidecar.items["Turbo Control"] === "Manual" && sidecar.items["Badline Timing"] === "Disabled", JSON.stringify(sidecar), ["ULT-038", "ULT-040"]);

      // ULT-201: the invalid load stores the valid lines in RAM only; a following valid load of another store applies them.
      put1(`bad${RUN}.cfg`, section(["Turbo Control=Manual", "CPU Speed=8", "Badline Timing=Bogus"]));
      put1(`good${RUN}.cfg`, section(["Vol Drive 1=-6 dB"], "Audio Mixer"));
      await baseline();
      await ctx.configSet(STORE, "Turbo Control", "Manual");
      await ctx.configSet(STORE, "CPU Speed", " 2");
      await ctx.runPrg(effectProgram(`${dir}/bad${RUN}.cfg`, `${dir}/good${RUN}.cfg`));
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 9000, timeoutMs: 60000, intervalMs: 1000 });
      const mem = await ctx.readmem(0xc300, 0x10);
      const slots = [parseSlot(await ctx.readmem(0xc000, 128)), parseSlot(await ctx.readmem(0xc080, 128))];
      const ratios = [0, 4, 8].map((o) => +ratioAt(Buffer.from(mem), o).toFixed(3));
      const effect = { ratios, statuses: slots.map((s) => s.status), phi2: PHI2[1] };
      results.effect = effect;
      effect.items = { afterInvalid: await ctx.configGet(STORE, "CPU Speed") };
      const ef = effectFailures({ ratios, items: effect.items }, 2, { item: " 8", ratio: 8 });
      ctx.check("LOAD_CONFIG with an invalid line: CPU Speed is stored (REST) but the speed stays; the next successful LOAD_CONFIG applies it", ef.length === 0 && slots[0].status === ERRORS && slots[1].status === OK, `${ef.join("; ")} ${JSON.stringify(effect)}`, ["ULT-201"]);

      // ULT-200: a $D031 value written in the registers mode over a reset in Manual mode. Controls: a reset in the registers mode, the switch to Manual and back without a reset, and no change at all.
      const readBack = async (resetMode, withReset = true) => {
        await ctx.configSet(STORE, "Turbo Control", m.regs);
        await ctx.configSet(STORE, "CPU Speed", " 1");
        await ctx.writemem(0xc1ff, [0]);
        await ctx.runPrg(d031Program(true, !withReset));
        await ctx.waitByte(0xc1ff, (b) => b === 0xa5, { firstDelayMs: 3000, timeoutMs: 30000 });
        const written = (await ctx.readmem(0xc100, 1))[0];
        if (resetMode === null) {
          // Control: no reset and no mode change: the program keeps reading $D031 into $C102.
          await ctx.sleep(1500);
          return { written, read: (await ctx.readmem(0xc102, 1))[0] };
        }
        await ctx.configSet(STORE, "Turbo Control", resetMode);
        if (!withReset) {
          // No reset: the program keeps reading $D031 into $C102; read it after switching back to the registers mode.
          await ctx.configSet(STORE, "Turbo Control", m.regs);
          await ctx.sleep(1500);
          return { written, read: (await ctx.readmem(0xc102, 1))[0] };
        }
        if (withReset) {
          await ctx.reset();
          await ctx.sleep(3500);
        }
        await ctx.configSet(STORE, "Turbo Control", m.regs);
        const prg = Buffer.from((await ctx.assemble(d031Program(false))).prg);
        await ctx.writemem(0xc1ff, [0]);
        await ctx.writemem(prg.readUInt16LE(0), prg.subarray(2));
        await ctx.writemem(0x0277, [...Buffer.from("RUN\r")]);
        await ctx.writemem(0x00c6, [4]);
        await ctx.waitByte(0xc1ff, (b) => b === 0xa5, { firstDelayMs: 1000, timeoutMs: 30000 });
        return { written, read: (await ctx.readmem(0xc100, 2))[0] };
      };
      const viaNone = await readBack(null, false), viaSwitch = await readBack("Manual", false), viaRegs = await readBack(m.regs), viaManual = await readBack("Manual");
      const retained = { written: viaManual.written, unchanged: viaNone.read, afterSwitchOnly: viaSwitch.read, afterRegsReset: viaRegs.read, afterManualReset: viaManual.read };
      results.retained = retained;
      const rf = retainedFailures(retained);
      ctx.check("a reset clears a $D031 value written in the registers mode, also when the reset runs in Manual mode; so does switching to Manual and back without a reset, while an unchanged mode keeps it", rf.length === 0, `${rf.join("; ")} ${JSON.stringify(retained)}`, "ULT-200");
      ctx.check("a program's LOAD_CONFIG changed the turbo items (the host or UCI LOAD_CONFIG write them)", results.pair.items["Turbo Control"] === "Manual" && results.pair.items["CPU Speed"] === " 4", JSON.stringify(results.pair), "ULT-022");
    } finally {
      let resetError = "";
      try { await ctx.reset(); } catch (e) { resetError = String(e?.message ?? e); }
      ctx.check("final reset after the case", resetError === "", resetError);
      const left = removeScratch(host, "/Temp", files, leftover || []);
      ctx.check("cleanup /Temp scratch folder", left.length === 0, `left: ${left.join(", ")}`);
    }
  },
};
