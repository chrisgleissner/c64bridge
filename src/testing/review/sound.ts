/** Sound, from what the program writes to the SID: which voices can be heard, notes beside the scale of the others, tempo. */
import { START } from "./pace.js";
import type { Replay } from "./replay.js";
import { at, median, percentile, ranges, times, type Measurement, type Observation, type Symbols } from "./measurement.js";
import { hex2, hex4 } from "../../debugger/flow.js";
import { musicOf, musicText } from "./music.js";

/** A frequency that a voice held with its gate open. */
interface Note { readonly voice: number; readonly frequency: number; readonly from: number; readonly frames: number; readonly pc: number; readonly wave: number; readonly envelope: number }

interface Voice { frequency: number; control: number; attack: number; sustain: number; pulse: number; since: number; pc: number; onsets: number; audible: boolean; heard: boolean; /** It goes past the filter, or through one with a mode, and is not switched off. */ through: boolean; last: number; }

/** Notes whose frequencies one piece of a player writes, low and high byte, are this close to each other. */
const SAME_PLAYER = 16;

/** The CPU clock drives the SID. */
const CLOCK = { pal: 985_248, ntsc: 1_022_727 };
const NAMES = ["C-", "C#", "D-", "D#", "E-", "F-", "F#", "G-", "G#", "A-", "A#", "B-"];
/** An arpeggio or a slide holds a frequency for less. */
const HELD = 4;
/** Cents beside the scale of the tune from which on a held note is named; a second voice for a fuller sound is detuned less. */
const WRONG = 35;

/** Semitones above C-0 of equal temperament with A-4 at 440 Hz. */
const pitch = (frequency: number, clock: number) => 57 + 12 * Math.log2((frequency * clock) / 0x1000000 / 440);

/** A time with the volume at 0, and the cycles at which notes are started in it. */
interface Mute { readonly since: number; readonly pc: number; readonly starts: number[] }
const MUTED = 3;

function follow(replay: Replay): { notes: Note[]; voices: Voice[]; volume: number; muted?: { since: number; pc: number; notes: number } } {
  const { sid, io, frameCycles } = replay;
  const notes: Note[] = [];
  const voices = [0, 1, 2].map((): Voice => ({ frequency: 0, control: 0, attack: 0, sustain: 0, pulse: 0, since: 0, pc: 0, onsets: 0, audible: false, heard: false, through: false, last: 0 }));
  let volume = 0;
  let mute: Mute | undefined;
  let muted: { since: number; pc: number; notes: number } | undefined;
  // Many players set the volume after the gates of the same call: such a note loses nothing, so only a frame of silence counts.
  const unmute = (cycle: number) => {
    const notes = mute?.starts.filter((start) => cycle - start >= frameCycles).length ?? 0;
    if (mute && notes > (muted?.notes ?? MUTED - 1)) muted = { since: mute.since, pc: mute.pc, notes };
    mute = undefined;
  };
  let [routed, modes] = [io[0x417]!, io[0x418]!];
  const through = (index: number) => ((routed >> index) & 1) !== 0 ? (modes & 0x70) !== 0 : index < 2 || (modes & 0x80) === 0;
  const close = (index: number, cycle: number) => {
    const voice = voices[index]!;
    const frames = (cycle - voice.since) / frameCycles;
    const wave = voice.control >> 4;
    if ((voice.control & 9) === 1 && voice.frequency > 0 && wave > 0 && wave < 8 && frames >= HELD) notes.push({ voice: index, frequency: voice.frequency, from: voice.since, frames, pc: voice.pc, wave, envelope: voice.attack << 8 | voice.sustain });
  };
  for (let entry = 0; entry < sid.count; entry += 1) {
    const register = sid.register[entry]!;
    const value = sid.value[entry]!;
    const cycle = sid.cycle[entry]!;
    if (register === 0x18) { volume = Math.max(volume, value & 15); modes = value; if (value & 15) unmute(cycle); else mute ??= { since: cycle, pc: sid.pc[entry]!, starts: [] }; }
    if (register === 0x17) routed = value;
    if (register >= 0x17) voices.forEach((voice, index) => { if (voice.control & 1 && through(index)) voice.through = true; });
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
        if (value & 1 && !(voice.control & 1)) {
          voice.onsets += 1;
          mute?.starts.push(cycle);
        }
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
      if (through(index)) voice.through = true;
    }
  }
  const end = sid.full ? sid.cycle[sid.count - 1]! : replay.last;
  voices.forEach((_, index) => close(index, end));
  unmute(end);
  return { notes, voices, volume: Math.max(volume, sid.count === 0 ? io[0x418]! & 15 : 0), ...(muted ? { muted } : {}) };
}

interface Tuning {
  /** Notes beside the scale that all other notes agree on, whatever the pitch of the whole tune is. */
  readonly wrong: Array<{ note: Note; cents: number; count: number; voices: ReadonlySet<number> }>;
  /** Voices, from 0, with held notes that were not compared with a scale. */
  readonly open: readonly number[];
}

/**
 * The scale comes from the different notes and not from how often each is played, so one wrong entry of a table is found
 * also when the tune uses it all the time. A note counts as wrong only among right ones of the same instrument in its
 * voice, written at the same place: a sound effect has a pitch of its own.
 */
function tuning(notes: readonly Note[], clock: number): Tuning {
  const voices = [...new Set(notes.map(({ voice }) => voice))].sort();
  const pitches = [...new Set(notes.map(({ frequency }) => frequency))];
  const beside = new Map(pitches.map((frequency) => [frequency, (pitch(frequency, clock) * 100) % 100]));
  // A few wrong notes must not move the scale: the direction with most notes within a sixth of a semitone.
  const apart = (left: number, right: number) => (((left - right + 50) % 100) + 100) % 100 - 50;
  const near = (cents: number) => [...beside.values()].filter((other) => Math.abs(apart(other, cents)) <= 15);
  const agreed = [...beside.values()].map(near).reduce((left, right) => (right.length > left.length ? right : left), []);
  if (notes.length < 8 || agreed.length < 4 || agreed.length < pitches.length * 0.75) return { wrong: [], open: voices };
  const centre = agreed[0]! + median(agreed.map((cents) => apart(cents, agreed[0]!)));
  const right = notes.filter(({ frequency }) => Math.abs(apart(beside.get(frequency)!, centre)) < WRONG);
  const wrong = new Map<number, { note: Note; cents: number; count: number; voices: Set<number> }>();
  const open = new Set<number>();
  for (const note of notes) {
    const cents = apart(beside.get(note.frequency)!, centre);
    if (Math.abs(cents) < WRONG) continue;
    const alike = right.filter((other) => other.voice === note.voice && other.wave === note.wave && other.envelope === note.envelope && Math.abs(other.pc - note.pc) <= SAME_PLAYER);
    if (new Set(alike.map(({ frequency }) => frequency)).size < 3) { open.add(note.voice); continue; }
    const known = wrong.get(note.frequency);
    if (known) { known.count += 1; known.voices.add(note.voice); } else wrong.set(note.frequency, { note, cents, count: 1, voices: new Set([note.voice]) });
  }
  return { wrong: [...wrong.values()].filter(({ note, count }) => count > 1 || note.frames >= 8), open: [...open].sort() };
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

/**
 * Notes that a main program without any clock starts at intervals which differ although one instruction starts them. That
 * can be a tune with an uneven tempo, or effects that come when something happens.
 */
function unclocked(replay: Replay): { pc: number; notes: number; from: number; to: number } | undefined {
  const { sid, frameCycles, waits, handlers } = replay;
  if (replay.clockReads > 10 || [...waits.values()].some(({ left }) => left.length > 2) || [...handlers.values()].some(({ system }) => !system)) return undefined;
  const starts = new Map<number, number[]>();
  for (let index = 0; index < sid.count; index += 1) {
    if (sid.register[index]! % 7 !== 4 || sid.register[index]! > 18 || (sid.value[index]! & 1) === 0 || (sid.old[index]! & 1) !== 0) continue;
    const pc = sid.pc[index]!;
    if (sid.interrupt[index]! < 0 && !sid.system[index]) starts.set(pc, [...starts.get(pc) ?? [], sid.cycle[index]!]);
  }
  for (const [pc, cycles] of starts) {
    const intervals = cycles.slice(1).map((cycle, index) => (cycle - cycles[index]!) / frameCycles);
    if (intervals.length < 16) continue;
    const [from, to] = [percentile(intervals, 0.1), percentile(intervals, 0.9)];
    // Longer notes are a whole number of shorter ones; without a clock the lengths lie anywhere between.
    const other = intervals.filter((interval) => { const units = interval / from; return Math.abs(units - Math.round(units)) > 0.06; });
    if (to - from > 0.3 && other.length > intervals.length * 0.4) return { pc, notes: cycles.length, from, to };
  }
  return undefined;
}

export function lookAtSound(replay: Replay, symbols: Symbols): Measurement {
  const seen: Observation[] = [];
  const see = (weight: number, text: string) => seen.push({ weight, text });
  const clock = replay.timing.lines < 300 ? CLOCK.ntsc : CLOCK.pal;
  const { notes, voices, volume, muted } = follow(replay);
  const sounding = voices.flatMap((voice, index) => (voice.onsets > 0 && !(index === 2 && replay.readsVoice3) ? [{ voice, index }] : []));
  if (sounding.length === 0) return { seen, looked: [], values: [] };
  const register = (index: number, offset: number) => `$D4${hex2(index * 7 + offset)}`;
  if (volume === 0) see(60, `Voice ${ranges(sounding.map(({ index }) => index + 1))} is started, but the volume in $D418 stays 0: nothing is heard.`);
  else if (muted) see(56, `${times(muted.notes, "note")} ${muted.notes === 1 ? "is" : "are"} started while the volume is 0, since ${at(muted.pc, symbols)} set $D418 in frame ${replay.frameOf(muted.since)}.`);
  for (const { voice, index } of volume === 0 ? [] : sounding) {
    const own = notes.filter((note) => note.voice === index);
    const name = `Voice ${index + 1}`;
    const silent = !voice.audible ? voice.control >> 4 !== 0 && voice.pulse === 0 ? `the pulse width in ${register(index, 2)}/${register(index, 3)} is 0` : `no waveform is chosen in ${register(index, 4)}`
      : !voice.heard ? `attack, decay, sustain and release are all 0 (${register(index, 5)}/${register(index, 6)})`
        : !voice.through ? index === 2 && (replay.io[0x417]! & 4) === 0 ? "bit 7 of $D418 switches it off" : "$D417 sends it through the filter, and $D418 chooses no filter mode (bits 4 to 6)" : undefined;
    if (silent) see(58, `${name} is started ${times(voice.onsets, "time")}, but ${voice.audible && !voice.heard ? "fades within 8 ms" : "cannot be heard"}: ${silent}.`);
    else if (voice.onsets === 1 && own.length >= 8) {
      see(voice.sustain >> 4 === 0 ? 56 : 12, `${name} plays ${own.length} notes, but its gate (bit 0 of ${register(index, 4)}) is opened once and never closed, so only the first one has an envelope${voice.sustain >> 4 === 0 ? ", and with sustain 0 the others are silent" : ""}.`);
    }
    const quiet = (replay.last - voice.last) / replay.frameCycles;
    if (!replay.sid.full && voice.control & 1 && voice.sustain >> 4 > 0 && !silent && quiet > 200) see(14, `${name} sounds without a change since frame ${replay.frameOf(voice.last)}: its gate is still open.`);
  }
  const { wrong, open } = tuning(notes, clock);
  for (const { note, cents, count, voices: on } of wrong) {
    const nearest = Math.round(pitch(note.frequency, clock) - cents / 100);
    see(57, `Voice ${ranges([...on].map((voice) => voice + 1))}: frequency $${hex4(note.frequency)} ${times(count, "time")}, first in frame ${replay.frameOf(note.from)} (written at ${at(note.pc, symbols)}). That is ${Math.abs(Math.round(cents))} cents ${cents > 0 ? "above" : "below"} ${NAMES[((nearest % 12) + 12) % 12]}${Math.floor(nearest / 12)} of the scale that the other notes have.`);
  }
  const uneven = unevenCalls(replay);
  const tempo = uneven ? undefined : unclocked(replay);
  if (uneven) see(54, `The main program writes to the SID at intervals from ${uneven.from.toFixed(1)} to ${uneven.to.toFixed(1)} frames.`);
  if (tempo) see(54, `The main program starts notes ${tempo.from.toFixed(1)} to ${tempo.to.toFixed(1)} frames apart (${times(tempo.notes, "note")}, at ${at(tempo.pc, symbols)}) and looks at no raster line, interrupt or timer.`);
  const music = volume === 0 ? undefined : musicOf(replay, clock);
  const compared = [...new Set(notes.map(({ voice }) => voice))].filter((voice) => !open.includes(voice));
  return {
    seen, looked: ["voices", ...(compared.length > 0 ? [`tuning of voice ${ranges(compared.map((voice) => voice + 1))}`] : [])],
    values: [`sound on voice ${ranges(sounding.map(({ index }) => index + 1))}${notes.length > 0 ? ` (${times(notes.length, "held note")})` : ""}`],
    ...(music ? { more: musicText(music) } : {}),
  };
}
