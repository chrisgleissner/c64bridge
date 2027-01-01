/**
 * What models write beside the SIDSource format and what can mean one thing only. The score is rewritten into the format before it is
 * parsed, and the caller is told where the sound depends on it. Everything else stays as it is, for the parser to judge.
 */
import { isMap, isScalar, isSeq, parseDocument, type Document, type YAMLMap } from "yaml";
import { SIDSOURCE_CHORD_QUALITIES } from "sidsource";

const maps = (value: unknown): Array<[string, YAMLMap]> =>
  isMap(value) ? value.items.flatMap((pair) => (isMap(pair.value) ? [[String(pair.key), pair.value] as [string, YAMLMap]] : [])) : [];

/** `NOTE[!][@instrument]`, without a slide or a bracket. */
const TOKEN = /^(\/?)([^!@\s]+)(!?)(@[^@!\s]+)?$/;
const CHORD = /^([A-G][#b]?)(\D.*|\d+.*)?$/;
const REST = /^(?:-|~|\.|r|R|\||\(|\))$/;
const chordOf = (word: string): { root: string; quality: string } | undefined => {
  const [, root, quality = ""] = CHORD.exec(word) ?? [];
  return root !== undefined && Object.prototype.hasOwnProperty.call(SIDSOURCE_CHORD_QUALITIES, quality) ? { root, quality } : undefined;
};

/** Rewrites each token of a groove; spaces, bars and brackets stay. */
const eachToken = (groove: string, change: (token: string) => string): string => groove.replace(/[^\s,()|]+/g, change);

/**
 * `Am C E7` are chords: `E7` is the note only where no other word of the groove is a chord without an octave. `Am@arp`, with the fixed
 * word arp, plays one with any instrument; an instrument that plays chords itself takes `A3:m`.
 */
function chordsIn(groove: string, instrument: string | undefined, playsChords: (name: string) => boolean): string {
  const words = [...groove.matchAll(/[^\s,()|]+/g)].map(([token]) => TOKEN.exec(token));
  // "Bm3:m" names the chord twice.
  groove = groove.replace(/(?<![\w#])([A-G][#b]?)(?:m|M|maj|min)(\d:)/g, "$1$2");
  const bare = (word: RegExpExecArray | null): boolean => word !== null && word[4] !== "@arp" && chordOf(word[2]!) !== undefined && !/^[A-G][#b]?\d$/.test(word[2]!);
  if (!words.some(bare)) return groove;
  return eachToken(groove, (token) => {
    const [, slash = "", word = "", accent = "", at] = TOKEN.exec(token) ?? [];
    const chord = chordOf(word), name = at?.slice(1) ?? instrument;
    if (!chord || at === "@arp") return token;
    return name === undefined || (name === instrument && !playsChords(name)) ? `${slash}${word}${accent}@arp` : `${slash}${chord.root}3:${chord.quality || "M"}${accent}${at ?? ""}`;
  });
}

function patternsOf(document: Document): Array<{ pattern: YAMLMap; voice: YAMLMap }> {
  const voices = document.get("voices");
  return isSeq(voices) ? voices.items.flatMap((voice) => (isMap(voice) ? maps(voice.get("patterns")).map(([, pattern]) => ({ pattern, voice })) : [])) : [];
}

const grooveOf = (pattern: YAMLMap): string | undefined => { const groove = pattern.get("groove"); return typeof groove === "string" ? groove : undefined; };

/** The score in the format, and what the caller should know. The text is returned unchanged when nothing had to be read differently. */
export function readLoosely(text: string): { text: string; notes: string[] } {
  const document = parseDocument(text);
  if (document.errors.length || !isMap(document.contents)) return { text, notes: [] };
  const notes: string[] = [];
  let changed = false;
  const set = (map: YAMLMap, name: string, value: unknown): void => { map.set(name, value); changed = true; };
  const drop = (map: YAMLMap, name: string): void => { map.delete(name); changed = true; };

  if (document.has("key")) { drop(document.contents, "key"); notes.push("key is ignored: the notes give it"); }

  const sids = document.get("sids");
  if (isSeq(sids)) sids.items.forEach((sid, index) => {
    if (!isMap(sid)) return;
    if (typeof sid.get("model") === "number") set(sid, "model", String(sid.get("model")));
    if (!sid.has("id")) set(sid, "id", index + 1);
    if (!sid.has("address") && index === 0) set(sid, "address", "$D400");
  });

  const instruments = document.get("instruments");
  for (const [, instrument] of maps(instruments)) {
    const width = instrument.get("pulse");
    if (typeof width !== "number" || instrument.has("pulse_width")) continue;
    drop(instrument, "pulse");
    set(instrument, "pulse_width", width > 1 && width <= 100 ? width / 100 : width > 100 ? Math.min(1, width / 4096) : width);
  }

  const kit = document.get("kit");
  const patterns = patternsOf(document);
  if (isMap(kit)) {
    for (const pair of [...kit.items]) {
      const letter = String(pair.key);
      if (isMap(pair.value) && isMap(instruments)) {
        const name = ["", 1, 2, 3].map((suffix) => `drum_${letter}${suffix}`).find((candidate) => !instruments.has(candidate))!;
        instruments.set(name, pair.value);
        set(kit, letter, name);
      }
      // c for a clap is the letter of a note too; the parser refuses it.
      if (!/^[a-g]$/.test(letter)) continue;
      const free = [..."xzpqwyuvnol"].find((other) => !kit.has(other) && patterns.every(({ pattern }) => !new RegExp(`(?:^|[\\s|(])${other}(?:$|[\\s|)!@])`).test(grooveOf(pattern) ?? "")));
      if (!free) continue;
      const drum = kit.get(letter);
      drop(kit, letter);
      set(kit, free, drum);
      for (const { pattern } of patterns) {
        const groove = grooveOf(pattern);
        if (groove !== undefined) set(pattern, "groove", eachToken(groove, (token) => token.replace(new RegExp(`^${letter}(?=[!@]|$)`), free)));
      }
    }
  }

  const arps = new Set(maps(instruments).filter(([, instrument]) => JSON.stringify(instrument.toJSON()).includes('"note":"chord"')).map(([name]) => name));
  for (const { pattern, voice } of patterns) {
    const groove = grooveOf(pattern);
    const own = pattern.get("instrument");
    if (groove === undefined) continue;
    const voiceInstrument = voice.get("instrument");
    const plays = (name: string): boolean => arps.has(name);
    const drums = new Set(isMap(kit) ? kit.items.map((pair) => String(pair.key)) : []);
    let read = groove;
    if (typeof own === "string") {
      drop(pattern, "instrument");
      if (own !== voiceInstrument) read = eachToken(read, (token) => {
        const word = TOKEN.exec(token);
        return !word || word[4] || REST.test(token) || drums.has(word[2]!) ? token : `${token}@${own}`;
      });
    }
    read = chordsIn(read, typeof voiceInstrument === "string" ? voiceInstrument : undefined, plays);
    if (read === groove) continue;
    set(pattern, "groove", read);
    for (const [, name] of read.matchAll(/:[^\s@]*@([^\s|)]+)/g)) {
      if (!plays(name!)) notes.push(`${name} plays only the root of a chord; for the chord give it wavetable: [{ note: chord, frames: 2 }]`);
    }
  }
  // Strings keep their quotes where the writer had them; comments stay.
  return changed ? { text: document.toString({ lineWidth: 0 }), notes: [...new Set(notes)] } : { text, notes: [] };
}

/** What a bar holds, for the message that a group of a pattern has a wrong length. */
export function barHint(text: string, message: string): string | undefined {
  const [, name, group, beats, needed] = /pattern ([^:]+): group (\d+) lasts ([\d.]+) beats;.*needs ([\d.]+) beats per bar/.exec(message) ?? [];
  if (name === undefined) return undefined;
  const document = parseDocument(text);
  for (const { pattern } of patternsOf(document).filter(({ pattern: candidate }) => grooveOf(candidate) !== undefined)) {
    const length = pattern.get("length"), bar = grooveOf(pattern)!.split("|")[Number(group) - 1];
    if (typeof length !== "number" || bar === undefined) continue;
    const entries = [...bar.matchAll(/[^\s,()|]+/g)].length;
    if (Math.abs(entries * length - Number(beats)) > 1e-6) continue;
    return `Each word between two | lasts ${length} beats, k, s, h, - and ~ included: this bar has ${entries} words and needs ${Number(needed) / length}.`;
  }
  return undefined;
}
