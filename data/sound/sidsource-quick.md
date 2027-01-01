# SIDSource 1.8 quick card

A one-page summary of [sidsource specification](c64://sound/sidsource/spec) for language models. The full specification is the reference; the
schema is [sidsource.schema.json](sidsource.schema.json).

> Compose an original 2-4 minute SID piece as **SIDSource 1.8** YAML. Start the file with `sidsource: 1.8` and quote
> silent layers as `"-"`. Compile it, read `lint`, `arrangement` and `durationSeconds`, and fix every warning.

## Rules

- A beat is a quarter note; `tempo` is beats per minute (30-900). `length` is beats per pattern entry.
- Table steps, vibrato delay, slides, portamento, bends and hard restart count video frames at any `speed`.
- Notes C0-B7; on PAL the highest note is A#7, also after transposition.
- A note lasts at least 3 frames with the default hard restart (2 frames + 1).
- Voices 1-3 are SID 1, 4-6 SID 2. A layer names a pattern of its own voice.
- With `|` bar lines, every group of a pattern must last exactly one bar.

## Patterns

- `groove: "k A1 A1 A2 s A1 | ..."`: notes, `-` rest, `~` tie, `|` bar line, `( )` slur, `D5!` accent,
  `/G2` glide, `C3@inst` instrument, `Am7@arp` chord arpeggio, kit letters from `kit: { k: lib:kick }`.
- Note objects: `{ note: C5, len: 1.5, level: mf, legato: true, portamento: 4, bend: { to: G5, frames: 6 } }`.
- Change a held note: `{ note: "~", set: { cutoff: 900, volume: 10 } }`.
- `motif: "Cm9 0 4 7"` with `root`, `drums: { kit, steps: "k.s." }`, `transpositions: [0, 5]`.

- Rhythm: `C4*3` or `D4*1/2` steps, tuplets `[C4 D4 E4]` and `[C4 D4 E4]*2`, `length: 1/3`; `swing: 0.62` or
  `feel: [0, 2, -1, 1]` on a pattern or voice; staccato `gate_off: 6` on a pattern or instrument.
- Pitch: quarter tones `E4-50c`, `tuning: { cents: { E: -50 } }`, instrument `detune: 5`.
- Ornaments: grace notes `{B4}C5`; `{ note: A4, trill: B4 }`, `{ note: h, roll: 6 }`,
  `{ note: D5, bend: [{ to: E5, beats: 1 }, { to: D5, beats: 1 }] }`, `fermata: 1.5`.
- One channel: chord `C4:m7@pluck`, drum attack and note `k&C2`, one changed note `{ note: C4, with: { adsr: [0, 4, 0, 0] } }`.

## Instruments

- `{ waveform: saw, adsr: [0, 6, 9, 2] }`; waveforms `pulse`, `saw`, `tri`, `noise`, `tri+saw`, `tri+pulse`,
  `saw+pulse`, `tri+saw+pulse`.
- `wavetable: [{ wave: noise, note: C6 }, { wave: pulse, note: "+0", frames: 2 }]`, `loop: 1`.
- `pulsetable: { reset: false, loop: 1, steps: [{ set: 0.25 }, { add: 24, frames: 32 }] }`.
- `filtertable: [{ cutoff: 1.2kHz, resonance: 12, type: lowpass }, { add: -6, frames: 40 }]` (Hz needs a SID `model`).
- `bright: { extends: bass, waveform: pulse }`; ramps `{ to: 2.4kHz, frames: 90, curve: exp }`; slow steps
  `{ add: 1, frames: 120, every: 4 }`; `wavetable: [{ note: chord, frames: 2, order: updown }]` for `C4:m7`.
- Bass and kick: `hard_restart: { test: true }`. Sync or ring lead: `sync: true` with `source_note: "+0"`.
- Fast attack after a slow release: `hard_restart: { frames: 2, attack_start: at_once }`. Register transient at each
  call: `short_step: { cycles: 1970, reg: 18000 }` (or `wave`, `pulse_width`); stock-clock player only.
- Built-ins: `lib:kick`, `lib:snare`, `lib:hat`, `lib:open_hat`, `lib:crash`, `lib:tom`, `lib:clap`, `lib:bass_pluck`,
  `lib:octave_bass`, `lib:filter_bass`, `lib:lead_pwm`, `lib:pad_slow`.

## Form and dynamics

- `sections: { verse: { bars: 8, level: mf, layers: { v1: "a*3 b", v2: "-" } } }`.
- `timeline: [intro, verse, "verse+2", { use: chorus, transpose: 3 }]`, then `loop_to: verse` or
  `end: { hold_beats: 2, release: true }`.
- `level` (pp p mp mf f ff, 1-15, or `{ from, to }`) scales the sustain at each attack; it needs sustain above 0.
- Section `volume: { from: 9, to: 15 }` moves the chip volume; section `filter: { cutoff: { from: 0, to: 300 } }` is an offset.
- `meter: "7/8"` or any n/2, n/4, n/8, n/16; `swing: 0.6`, section `tempo: { from: 110, to: 90 }`.
- Samples: `defs: { loop: { file: loop.wav, slices: 8 } }` gives `sample:loop.1` to `sample:loop.8`; `method: oscillator`
  plays 8 bits on a free voice 3. `chain: { segments: [a, b], loop: true }` joins one-shots, and a trigger may delay
  a one-shot with `offset_ms: 5` (`volume_fast` or `oscillator`).
- Player: `call_rate: 400` (16..800 calls per second) with `player: { fast_irq: true }` (PRG only);
  `player: { steady_writes: true, raster_line: 260 }` starts each call in the PAL border (PRG only, once per frame).
- Filter: `sids: [{ id: sid1, address: "$D400", model: "8580", filter: { owner: v1, route: [1] } }]`. A filter table
  goes on through rests and restarts until another note takes over (with `route`, until another table); with `owner` the
  filter holds its value there.
- Copies: `echo: { voice: 1, delay_beats: 0.75, volume: 0.4 }`, `follow: { voice: 1, transpose: -12 }`.
- Stereo: `sids: { layout: ultisid8, pan: wide }` with `center: true` on the bass (PRG output).

Reuse patterns through sequences and sections, vary them with `transpose` and `level`, and keep the piece original.

## Skeleton

```yaml
sidsource: 1.8
title: Skeleton
tempo: 125.31
sids: [{ id: sid1, address: "$D400", model: "8580", filter: { owner: v1, route: [1] } }]
kit: { k: lib:kick, s: lib:snare }
instruments:
  bass: { waveform: saw, adsr: [0, 6, 9, 2], hard_restart: { test: true }, filtertable: [{ cutoff: 1.2kHz, resonance: 12, type: lowpass }, { add: -6, frames: 40 }] }
  lead: { waveform: pulse, adsr: [1, 5, 11, 5], pulsetable: { reset: false, loop: 1, steps: [{ set: 0.25 }, { add: 24, frames: 32 }, { add: -24, frames: 32 }] } }
voices:
  - { id: 1, role: bass, instrument: bass, patterns: { a: { length: 0.25, groove: "k A1 A1 A2 s A1 A2 A1 k A1 A1 A2 s A1 G1 G2" } } }
  - { id: 3, role: lead, instrument: lead, patterns: { m1: { length: 0.5, groove: "(A4 C5 E5) ~ D5! ~ (C5 B4) | A4 ~ ~ ~ - - E4 G4" } } }
sections:
  intro:  { bars: 4, level: mp, layers: { v1: a } }
  verse:  { bars: 8, level: mf, layers: { v1: "a*3 a", v3: m1 } }
  chorus: { bars: 8, level: ff, filter: { cutoff: { from: 0, to: 300 } }, layers: { v1: a, v3: "m1+12" } }
timeline: [intro, verse, chorus, "verse+2", { use: chorus, transpose: 2 }, { use: intro, level: { from: mf, to: pp } }]
end: { hold_beats: 2, release: true }
```
