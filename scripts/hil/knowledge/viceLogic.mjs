// Pure decision logic of the VICE knowledge cases (vice-monitor-protocol, vice-runtime), kept apart from the emulator
// control so that test/knowledgeViceLogic.test.mjs can call it with recorded and made-up data.

/** WAV files that VICE 3.10 writes: 16-bit mono PCM with a 44-byte header (src/arch/shared/sounddrv/soundwav.c). */
export function parseWav(b) {
  if (!b) return { error: "missing" };
  if (b.length < 44) return { error: `${b.length} bytes` };
  const info = { size: b.length, riff: b.toString("latin1", 0, 4), wave: b.toString("latin1", 8, 12), riffSize: b.readUInt32LE(4), channels: b.readUInt16LE(22), rate: b.readUInt32LE(24), bits: b.readUInt16LE(34), data: b.toString("latin1", 36, 40), dataSize: b.readUInt32LE(40) };
  info.seconds = info.channels > 0 && info.bits > 0 ? info.dataSize / (info.rate * info.channels * (info.bits / 8)) : null;
  return info;
}

/** True when the RIFF and data sizes in the header equal the file size (VICE rewrites them when it closes the file). */
export const wavWellFormed = (w) => !w.error && w.riff === "RIFF" && w.wave === "WAVE" && w.data === "data" && w.riffSize === w.size - 8 && w.dataSize === w.size - 44;

/** A file that holds only the header: the recorder was opened and wrote no sample. */
export const wavHeaderOnly = (w) => !w.error && w.size === 44 && w.dataSize === 0;

// The audio length of a run of N cycles is N / 985,248 s (PAL) to within what the sound code can leave out at the end:
// it writes whole fragments (sound.c, "fragment size 2.67ms") from a buffer of 32 ms (the log line "buffer size 32.00ms"),
// and -limitcycles stops the CPU somewhere inside a frame of 19,656 cycles = 19.95 ms.
export const PAL_HZ = 985248;
export const WAV_TOLERANCE_S = 0.032 + 19656 / PAL_HZ;

/** A complete file whose audio is `seconds` long within WAV_TOLERANCE_S. */
export const wavNear = (w, seconds, tolerance = WAV_TOLERANCE_S) => wavWellFormed(w) && w.seconds !== null && Math.abs(w.seconds - seconds) <= tolerance;

// The monitor stops the CPU at the end of the instruction that is running when the frame boundary is reached. The longest
// 6510 instruction takes 7 cycles; the stop is read after that, so the cycle counter of the line is at most 7 + 1.
export const MAX_STOP_CYCLE = 7 + 1;

/** Every stop of a list [{ line, cycle }] is on raster line 0 within MAX_STOP_CYCLE. */
export const stopsAtFrameStart = (stops) => stops.length > 0 && stops.every((x) => x.line === 0 && x.cycle <= MAX_STOP_CYCLE);

/** Highest raster line from the program of vice-runtime: bytes [?, ?, low byte of the highest line >= 256, 1 when any line >= 256]. */
export const highestRasterLine = (r) => (r[3] === 1 ? 256 + r[2] : r[2]);

/** CIA 1 port values for the joyport lines driven by device 37: control port 1 is $DC01 bits 0-4, control port 2 is $DC00 bits 0-4. */
export const joyportDriven = (v) => ({ port1: v.dc01 & 0x1f, port2: v.dc00 & 0x1f });
/** Devices 0 (none) and 1 (joystick) leave every line high, and Joyport Set changes nothing. */
export const joyportIdle = (a, b) => a.dc00 === b.dc00 && a.dc01 === b.dc01 && a.dc00 === 0xff && a.dc01 === 0xff;

/**
 * Checks of the CPU History command. Only a build without the feature (VICE configured with --disable-cpuhistory) can show
 * "answers every CPU History command with 0x8f", so only its check carries MON-141; the build with the feature is recorded
 * under its own key without the ID. `noHistory` is null when that build was not available.
 */
export function cpuHistoryChecks({ withHistory, noHistory }) {
  const checks = [{ key: "cpuHistoryBuild: the x64sc used here answers CPU History Get for one item with a CPU History response", ids: [], ok: withHistory.type === 0x86 && withHistory.err === 0, detail: `type ${withHistory.type.toString(16)} err ${withHistory.err.toString(16)}` }];
  if (noHistory) {
    checks.push({ key: "MON-141: a VICE 3.10 built without CPU history support answers every CPU History command with 0x8f (valid body, count 0, short body), and other commands work", ids: ["MON-141"], ok: noHistory.first === 0x8f && noHistory.second === 0x8f && noHistory.shortBody === 0x8f && noHistory.ping === 0, detail: JSON.stringify(noHistory) });
  }
  return checks;
}

// MON-028: text fed after a power cycle is moved into the KERNAL buffer at the first frame after kernal_init_cycles
// (src/kbdbuf.c:370-400; kbdbuf_init is called with one second of cycles for a C64) and is then typed by the next keyboard
// scan. The KERNAL jiffy clock ($A0-$A2) counts 60 Hz interrupts from the start of the KERNAL. After 180 jiffies (3 s)
// that start-up time and several frames have passed.
export const KBD_SETTLE_JIFFIES = 180;
/** Low 16 bits of the jiffy clock from the bytes at $A0-$A2 (the high byte does not count within 18 minutes). */
export const jiffies = (b) => (b[1] << 8) | b[2];

/** Screen codes of a 1000 byte screen as text, 40 columns per row; letters only, other codes as '.'. */
export function screenText(screen) {
  const rows = [];
  for (let r = 0; r < screen.length; r += 40) rows.push([...screen.subarray(r, r + 40)].map((c) => ((c & 0x7f) >= 1 && (c & 0x7f) <= 26 ? String.fromCharCode(64 + (c & 0x7f)) : c === 0x20 ? " " : c === 0x2e ? "." : ".")).join("").trimEnd());
  return rows.filter((x) => x.length).join("\n");
}

/**
 * Runs the emulator in steps until the jiffy clock reaches `target`. `step()` runs it for a moment and stops it; `read()`
 * returns the three bytes at $A0. Returns { reached, jiffies, rounds }.
 */
export async function runUntilJiffies({ step, read, target = KBD_SETTLE_JIFFIES, maxRounds = 200 }) {
  let j = jiffies(await read()), rounds = 0;
  while (j < target && rounds < maxRounds) { await step(); j = jiffies(await read()); rounds++; }
  return { reached: j >= target, jiffies: j, rounds };
}
