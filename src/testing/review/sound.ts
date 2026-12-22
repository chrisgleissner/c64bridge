/** Sound, from what the program writes to the SID: which voices play, notes beside the scale, gates, silence. */
import { START } from "./pace.js";
import type { Replay } from "./replay.js";
import { at, median, percentile, RANK, times, type Finding, type Judgement, type Symbols } from "./verdict.js";
import { hex2, hex4 } from "../../debugger/flow.js";

/** A frequency that a voice held with its gate open. */
interface Note { readonly voice: number; readonly frequency: number; readonly from: number; readonly frames: number; readonly pc: number; readonly wave: number }

interface Voice { frequency: number; control: number; attack: number; sustain: number; pulse: number; since: number; pc: number; onsets: number; audible: boolean; heard: boolean; last: number; }

/** The CPU clock drives the SID. */
const CLOCK = { pal: 985_248, ntsc: 1_022_727 };
const NAMES = ["C-", "C#", "D-", "D#", "E-", "F-", "F#", "G-", "G#", "A-", "A#", "B-"];
/** An arpeggio or a slide holds a frequency for less. */
const HELD = 4;
/** Cents beside the scale of the tune at which a held note sounds wrong; a second voice for a fuller sound is detuned less. */
const WRONG = 35;

/** Semitones above C-0 of equal temperament with A-4 at 440 Hz. */
const pitch = (frequency: number, clock: number) => 57 + 12 * Math.log2((frequency * clock) / 0x1000000 / 440);

function follow(replay: Replay): { notes: Note[]; voices: Voice[]; volume: number } {
  const { sid, io, frameCycles } = replay;
  const notes: Note[] = [];
  const voices = [0, 1, 2].map((): Voice => ({ frequency: 0, control: 0, attack: 0, sustain: 0, pulse: 0, since: 0, pc: 0, onsets: 0, audible: false, heard: false, last: 0 }));
  let volume = 0;
  const close = (index: number, cycle: number) => {
    const voice = voices[index]!;
    const frames = (cycle - voice.since) / frameCycles;
    const wave = voice.control >> 4;
    if ((voice.control & 9) === 1 && voice.frequency > 0 && wave > 0 && wave < 8 && frames >= HELD) notes.push({ voice: index, frequency: voice.frequency, from: voice.since, frames, pc: voice.pc, wave });
  };
  for (let entry = 0; entry < sid.count; entry += 1) {
    const register = sid.register[entry]!;
    const value = sid.value[entry]!;
    const cycle = sid.cycle[entry]!;
    if (register === 0x18) { volume = Math.max(volume, value & 15); continue; }
    if (register >= 21) continue;
    const index = Math.floor(register / 7);
    const voice = voices[index]!;
    voice.last = cycle;
    switch (register % 7) {
      case 0: case 1: {
        const next = register % 7 === 0 ? (voice.frequency & 0xff00) | value : (voice.frequency & 0xff) | (value << 8);
        if (next === voice.frequency) break;
        close(index, cycle);
        voice.frequency = next; voice.since = cycle; voice.pc = sid.pc[entry]!;
        break;
      }
      case 2: voice.pulse = (voice.pulse & 0xf00) | value; break;
      case 3: voice.pulse = (voice.pulse & 0xff) | ((value & 15) << 8); break;
      case 4: {
        if (value === voice.control) break;
        if (((value ^ voice.control) & 0xf9) !== 0) { close(index, cycle); voice.since = cycle; }
        if (value & 1 && !(voice.control & 1)) voice.onsets += 1;
        voice.control = value;
        break;
      }
      case 5: voice.attack = value; break;
      default: voice.sustain = value;
    }
    // The order of the writes differs from player to player: a voice is heard when wave and envelope fit at some moment.
    if (voice.control & 1) {
      const wave = voice.control >> 4;
      if (wave !== 0 && !(wave === 4 && voice.pulse === 0)) voice.audible = true;
      if (voice.attack !== 0 || voice.sustain !== 0) voice.heard = true;
    }
  }
  voices.forEach((_, index) => close(index, replay.last));
  return { notes, voices, volume: Math.max(volume, sid.count === 0 ? io[0x418]! & 15 : 0) };
}

/** Notes beside the scale that all other notes agree on, whatever the pitch of the whole tune is. */
function wrongNotes(notes: readonly Note[], clock: number): Array<{ note: Note; cents: number; count: number }> {
  if (notes.length < 8) return [];
  const beside = notes.map((note) => (pitch(note.frequency, clock) * 100) % 100);
  const angle = beside.map((cents) => (cents / 100) * 2 * Math.PI);
  // A few wrong notes must not move the scale: the direction with most notes within a sixth of a semitone.
  const near = (left: number, right: number) => Math.abs((((left - right + 50) % 100) + 100) % 100 - 50);
  const tuning = beside.map((cents) => ({ cents, agree: beside.filter((other) => near(other, cents) <= 15).length })).sort((left, right) => right.agree - left.agree)[0]!;
  if (angle.length === 0 || tuning.agree < notes.length * 0.75 || new Set(notes.map(({ frequency }) => frequency)).size < 4) return [];
  const centre = median(beside.filter((cents) => near(cents, tuning.cents) <= 15).map((cents) => tuning.cents + ((((cents - tuning.cents + 50) % 100) + 100) % 100) - 50));
  const wrong = new Map<number, { note: Note; cents: number; count: number }>();
  notes.forEach((note, index) => {
    const cents = (((beside[index]! - centre + 50) % 100) + 100) % 100 - 50;
    if (Math.abs(cents) < WRONG) return;
    const known = wrong.get(note.frequency);
    if (known) known.count += 1; else wrong.set(note.frequency, { note, cents, count: 1 });
  });
  return [...wrong.values()].filter(({ note, count }) => count > 1 || note.frames >= 8);
}

/** Interrupts, by their handler, and -1 for the main program, that write to the SID in most frames: they play the music. */
export function players(replay: Replay): Set<number> {
  const { sid, handlers, frames } = replay;
  const starts = new Map<number, number>();
  for (const handler of handlers.values()) for (const start of handler.starts) starts.set(start, handler.pc);
  const seen = new Map<number, Set<number>>();
  for (let index = 0; index < sid.count; index += 1) {
    const player = sid.interrupt[index]! < 0 ? -1 : starts.get(sid.interrupt[index]!) ?? -1;
    const frame = replay.frameOf(sid.cycle[index]!);
    const known = seen.get(player);
    if (known) known.add(frame); else seen.set(player, new Set([frame]));
  }
  return new Set([...seen].filter(([, on]) => on.size > Math.max(40, frames.length * 0.3)).map(([player]) => player));
}

/** A player that is called from a loop without a clock: its calls come at uneven intervals. */
function unevenCalls(replay: Replay): { first: number; from: number; to: number } | undefined {
  const { sid, frameCycles } = replay;
  const calls: number[] = [];
  let last = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < sid.count; index += 1) {
    if (sid.interrupt[index]! >= 0) continue;
    const cycle = sid.cycle[index]!;
    if (cycle - last > frameCycles * 0.2 && replay.frameOf(cycle) >= START) calls.push(cycle);
    last = cycle;
  }
  const intervals = calls.slice(1).map((cycle, index) => (cycle - calls[index]!) / frameCycles);
  if (intervals.length < 60) return undefined;
  const [from, to] = [percentile(intervals, 0.1), percentile(intervals, 0.9)];
  // A player writes in every call; a program that writes only at a new note has long and whole intervals.
  return to < 3 && median(intervals) > 0.3 && to - from > 0.3 && intervals.filter((interval) => Math.abs(interval - Math.round(interval)) > 0.12).length > intervals.length * 0.3 ? { first: calls[0]!, from, to } : undefined;
}

export function judgeSound(replay: Replay, symbols: Symbols): Judgement {
  const faults: Finding[] = [];
  const notes: Finding[] = [];
  const fault = (text: string) => faults.push({ rank: RANK.sound, text });
  const clock = replay.timing.lines < 300 ? CLOCK.ntsc : CLOCK.pal;
  const { notes: played, voices, volume } = follow(replay);
  const sounding = voices.flatMap((voice, index) => (voice.onsets > 0 ? [{ voice, index }] : []));
  if (sounding.length === 0) return { faults, notes, measured: replay.sid.count === 0 ? "no sound" : "no voice was started" };
  if (volume === 0) fault(`No sound: the program opens the gate of voice ${sounding.map(({ index }) => index + 1).join(", ")}, but the volume in $D418 stays 0.`);
  for (const { voice, index } of volume === 0 ? [] : sounding) {
    const own = played.filter((note) => note.voice === index);
    const name = `Voice ${index + 1}`;
    if (!voice.audible) fault(`${name} is silent: its gate opens ${times(voice.onsets, "time")}, but ${voice.control >> 4 === 4 || voice.pulse === 0 && voice.control >> 4 !== 0 ? "the pulse width in $D4" + hex2(index * 7 + 2) + "/" + hex2(index * 7 + 3) + " is 0" : "no waveform is chosen in $D4" + hex2(index * 7 + 4)}.`);
    else if (!voice.heard) fault(`${name} is only a click: attack, decay, sustain and release are all 0 ($D4${hex2(index * 7 + 5)}/$D4${hex2(index * 7 + 6)}).`);
    else if (voice.onsets === 1 && own.length >= 8) {
      const text = `${name} plays ${own.length} notes, but its gate (bit 0 of $D4${hex2(index * 7 + 4)}) is opened once and never closed, so the envelope starts only with the first one.`;
      if (voice.sustain >> 4 === 0) fault(`${text} With sustain 0 the others are silent.`); else notes.push({ rank: RANK.sound, text });
    }
    const quiet = (replay.last - voice.last) / replay.frameCycles;
    if (voice.control & 1 && voice.sustain >> 4 > 0 && voice.audible && quiet > 200) {
      notes.push({ rank: RANK.sound, text: `${name} sounds without a change since frame ${replay.frameOf(voice.last)}: its gate is still open.` });
    }
  }
  for (const { note, cents, count } of wrongNotes(played, clock).slice(0, 2)) {
    const nearest = Math.round(pitch(note.frequency, clock) - cents / 100);
    fault(`Voice ${note.voice + 1} is out of tune: frequency $${hex4(note.frequency)} is ${Math.abs(Math.round(cents))} cents ${cents > 0 ? "above" : "below"} ${NAMES[((nearest % 12) + 12) % 12]}${Math.floor(nearest / 12)}, ${times(count, "time")}, first in frame ${replay.frameOf(note.from)} (written at ${at(note.pc, symbols)}). The other notes agree with each other.`);
  }
  const uneven = unevenCalls(replay);
  if (uneven) fault(`The tempo varies: the main program writes to the SID at intervals from ${uneven.from.toFixed(1)} to ${uneven.to.toFixed(1)} frames. Call the player once per frame, from a raster interrupt or behind a wait for one line.`);
  return { faults, notes, measured: `sound on voice ${sounding.map(({ index }) => index + 1).join(", ")} (${times(played.length, "held note")})` };
}
