/** Set-up of the CIA, the SID and the sprite pointers, checked against how the program uses them. */
import { hex2, hex4, type Flow } from "./flow.js";
import { at, isSystemCode, type Finding, type Symbols } from "./findings.js";
import type { ProgramCode } from "./code.js";

/** `io` is the I/O area at $D000 as the chips hold it; VICE gives the SID's write-only registers as they were written. */
export function findSetupFaults(io: Uint8Array, flow: Flow, code: ProgramCode, symbols: Symbols, complete: boolean): Finding[] {
  const steps = [...code.main.values(), ...code.handlers.values()];
  const stores = (from: number, to = from) => steps.filter((step) => step.access !== undefined && step.access !== "load" && step.operand >= from && step.operand <= to && step.size === 3);
  const loads = (from: number, to = from) => steps.filter((step) => step.access === "load" && step.operand >= from && step.operand <= to && step.size === 3);
  const findings: Finding[] = [];

  const [rows, columns] = [io[0xc02]!, io[0xc03]!];
  const scan = loads(0xdc01).find((step) => flow.steps.some((entry) => entry.pc === step.pc));
  if (scan && stores(0xdc00).length && (rows === 0 || columns !== 0)) {
    findings.push({
      kind: "keyboard_ports",
      text: `${at(scan, symbols)} cannot see a key: ${rows === 0 ? "$DC02=$00 makes port A an input, so the row that the program writes to $DC00 is not driven; it must be $FF" : `$DC03=$${hex2(columns)} makes port B an output; it must be $00`}.`,
    });
  }

  const sid = io.subarray(0x400, 0x419);
  const random = loads(0xd41b, 0xd41c).length > 0;
  const voices = [0, 1, 2].filter((voice) => sid[voice * 7 + 4]! & 1 && !(voice === 2 && random));
  const volumeSet = flow.steps.some((step) => step.ea === 0xd418 && step.access !== "load" && ((step.value ?? 1) & 15) !== 0);
  if (voices.length && !(sid[0x18]! & 15) && !volumeSet) {
    findings.push({ kind: "sid_volume", text: `Voice ${voices.map((voice) => voice + 1).join(", ")} plays, but the volume in $D418 is 0${stores(0xd418).length ? "" : " and the program never sets it"}: the SID is silent.` });
  }
  for (const voice of voices) {
    const base = voice * 7;
    const register = (offset: number) => `$${hex4(0xd400 + base + offset)}`;
    const control = sid[base + 4]!;
    // Players set the test bit for a frame before a note (hard restart); while they store there, it is one step of many.
    if (control & 8 && flow.steps.some((step) => step.ea === 0xd404 + base && step.access !== "load")) continue;
    // Pulse with the test bit holds a constant level, which sample players use to make $D418 louder on an 8580.
    if ((control & 0x48) === 0x48 && sid[base + 6]! & 0xf0) continue;
    const problem = !(control & 0xf0) ? `no waveform is selected (${register(4)}=$${hex2(control)})`
      : control & 8 ? `its test bit is set (${register(4)}=$${hex2(control)}), which stops the oscillator`
        : !(sid[base]! | sid[base + 1]!) ? `its frequency is 0 (${register(0)}/${register(1)})`
          : !sid[base + 5] && !(sid[base + 6]! & 0xf0) ? `attack, decay and sustain are 0 (${register(5)}=$00, ${register(6)}=$${hex2(sid[base + 6]!)}), so the note ends at once` : undefined;
    if (problem) findings.push({ kind: "sid_voice", text: `The gate of voice ${voice + 1} is on, but ${problem}.` });
  }
  if (complete) {
    for (const voice of [0, 1, 2]) {
      const address = 0xd404 + voice * 7;
      const writes = flow.steps.filter((step) => step.ea === address && step.access !== "load" && !isSystemCode(step.pc, step.port ?? flow.port));
      const waveform = writes.find((step) => (step.value ?? 0) & 0xf0);
      if (waveform && !(voice === 2 && random) && writes.every((step) => step.value !== undefined && !(step.value & 1))) {
        findings.push({ kind: "sid_gate", text: `Voice ${voice + 1} never starts: ${at(waveform, symbols)} selects a waveform, but no value with the gate bit (bit 0) reaches $${hex4(address)}.` });
      }
    }
  }

  // Sprite pointers follow the screen: the last 8 of its 1024 bytes.
  if (io[0x015]) {
    const screen = (3 - (io[0xd00]! & 3)) * 0x4000 + (io[0x018]! >> 4) * 0x400;
    const wrong = stores(0x0200, 0xcfff).filter((step) => (step.operand & 0x3ff) >= 0x3f8 && !symbols.has(step.operand));
    if (wrong.length && !wrong.some((step) => (step.operand & 0xfc00) === screen) && wrong.some((step) => step.operand >= 0x07f8 && step.operand <= 0x07ff)) {
      findings.push({ kind: "sprite_pointer_place", text: `${at(wrong[0]!, symbols)} writes a sprite pointer for a screen at $0400, but the screen is at $${hex4(screen)} ($D018=$${hex2(io[0x018]!)}): the VIC reads the pointers from $${hex4(screen + 0x3f8)}.` });
    }
  }
  return findings;
}
