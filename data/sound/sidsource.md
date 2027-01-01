# SIDSource language specification

**Using this specification with the c64bridge MCP server.** `c64_sound` with `op: compile_play` compiles a score and plays it, and `op: pipeline` also records and analyzes the output. <!-- A:SWV-250 -->
Statements about the `sidsource` command apply to the command line.
The server offers `c64_sidsource` operations such as `validate`, `lint`, `format`, `compile`, `convert`, `compose`, `complete` and `reconstruct`. <!-- A:SWV-251 -->
Paragraphs introduced by **c64bridge** describe the server.

LLM → SIDSource (YAML) → MCP compiler → PRG or SID → C64 / Ultimate / VICE playback

SIDSource is a declarative YAML (or JSON) language for C64 SID music. A score names voices, their patterns of notes and
the instruments that play them, and arranges the patterns on a timeline. The `sidsource` compiler turns a score into a
C64 program with a built-in player: a PRG, a SID file or a player image for a game.

Pipeline: SIDSource YAML → `sidsource compile` → PRG, PSID or game build → C64, Ultimate hardware, VICE or a SID player.

This document describes SIDSource 1.7 and 1.8. What 1.8 adds is in [Fields since 1.8](#fields-since-18). It is the complete reference: every field, range, default and error that it
names is the behaviour of the compiler in this package. A one-page summary for language models is
[the quick card](c64://sound/sidsource/quick). The JSON Schema is [sidsource.schema.json](sidsource.schema.json).

## How to read this

- A **complete example** starts with `sidsource: 1.7` or `sidsource: 1.8`. It compiles as written; the test suite of the package compiles
  every complete example of this document.
- A **fragment** never contains `sidsource:`. It shows some fields of a score and does not compile on its own.
- Field tables give one row per field: name, type or range, default, meaning. A range `a..b` includes both ends.
- Errors are quoted as the compiler prints them after `Invalid SIDSOURCE at <path>: `.
- Paths such as `data/sound/examples` are relative to the package root.

A small complete score:

```yaml
sidsource: 1.7
title: First steps
tempo: 120                                  # quarter notes per minute
instruments:
  bass: { waveform: saw, adsr: [0, 6, 10, 2] }
  lead: { waveform: pulse, pulse_width: 0.4, adsr: [1, 4, 11, 4] }
voices:
  - id: 1
    instrument: bass
    patterns:
      root: { length: 0.5, groove: "C2 C2 G1 C2 A#1 A#1 G1 G1" }   # 8 entries of an eighth note = one bar
  - id: 2
    instrument: lead
    patterns:
      tune: { length: 1, groove: "E4 G4 C5 ~" }                  # ~ holds the C5 for a second beat
  - id: 3
    instrument: lib:hat                     # a built-in instrument
    patterns:
      tick: { length: 0.5, groove: "C3 - C3 C3 - C3 C3 -" }      # - is a rest
sections:
  verse: { bars: 2, layers: { v1: root, v2: tune, v3: tick } }
timeline:
  - verse
  - "verse+5"                               # the same section, five semitones higher
  - { use: verse, layers: { v2: "-" } }     # the lead rests
```

## Versions and compatibility

- The header `sidsource: <version>` names the language version that a score needs. It is required.
- This release reads `sidsource: 1.7` and `sidsource: 1.8`. Versions 1.0 to 1.6 are retired; to compile a score written for them, use
  the last package that reads them: `npm i sidwave@0.12.1`.
- A 1.2 to 1.6 score compiles to the same PRG, PSID and game bytes after its header is changed to `sidsource: 1.7`.
  There are two exceptions. Where the player of an earlier package did not do what this specification says and the
  defect was corrected, the bytes differ; the changelog says which scores a correction changes. The other exception
  is a 1.2, 1.3 or 1.4 score that those versions rejected because the static cycle estimate exceeded the 1 MHz budget: 1.7 measures the player on the bundled 6502 emulator before it rejects a score (see
  [CPU budget](#cpu-budget)), so such a score can compile under 1.7.
- 1.0 and 1.1 scores used different time units and token rules and are not covered by this rule.
- Each addition is marked "since 1.x" or stands in a section of its version. Version 1.8 only adds to 1.7.
- The language version follows semantic versioning. A minor version only adds fields and values. A change that can
  break a valid score needs a new major version, for example from 1.9 to 2.0. It needs a
  demonstrated benefit, and such changes are collected, so that the major version is raised rarely. A score is never read with a different meaning in silence.
- Retiring a version is a breaking release of the package, and its notes name the last package version that reads the
  retired version.

## Authoring rules

These rules are checked by the compiler. Each names the error it reports.

1. The first line is `sidsource: 1.8`, or `sidsource: 1.7` for a score without the [fields since 1.8](#fields-since-18).
2. Quote a silent layer in a flow map: `{ v2: "-" }`. A bare `-` there is YAML list syntax:
   `YAML/JSON could not be parsed: ... A bare '-' inside a flow map such as '{ v2: - }' is YAML list syntax; quote it as '"-"'.`
3. Every field must be one this document lists for its place: `$.foo: unknown field; expected one of ...`.
4. Notes are written C0 to B7: `note C8 is outside the supported range C0..B7`. On PAL the highest playable note is
   A#7, also after transposition: `note B7 (after transposition +0) is outside the playable range C0..A#7 on PAL`.
   NTSC plays up to B7.
5. A note lasts at least its hard-restart frames plus one frame (3 frames with the default hard restart), counting
   the ties that hold it: `the note needs at least 3 frames including its hard restart`. In 1.8 only the note before
   it has to be that long, because the restart takes place at the end of that note:
   `note on call 6 needs 4 hard restart calls after the preceding note`.
6. A SID has three voices; numeric voice IDs 1-3 are SID 1, 4-6 SID 2 and so on:
   `the SID has 3 voices; 4 were given`.
7. A layer names a pattern of its own voice: `pattern "X" is not defined (known: a)`.
8. When a pattern contains `|`, every bar group lasts one bar of each section that plays it:
   `pattern a: group 1 lasts 3 beats; section "#1" ($.timeline[0]) plays it in 4/4, which needs 4 beats per bar`.
9. The source channel of a `source_note` instrument and the mirror channel of a `center` voice are unscored:
   `the source channel of a source_note instrument must be unscored while the note sounds (bar 1 v2)`,
   `the mirror channel (SID sid5, channel 1) is scored by another voice; centre needs an unscored channel`.
10. The player call fits the 1 MHz budget, or the score declares `cpu: turbo`:
    `the player needs up to 19285 cycles per call at speed 8 (1819 available at 1 MHz PAL); use cpu: turbo for a CPU speed of at least 11 MHz`.
11. The program ends below `$D000`:
    `the compiled voice streams would end past the $D000 limit (about 50 KB); shorten the timeline or use longer note lengths`.
12. The Ultimate Audio sampler needs PRG output. A SID file is refused with
    `the Ultimate Audio sampler needs PRG or game output: ...`.

## Glossary

| Term | Meaning |
| --- | --- |
| frame | One video frame: 50.1245 Hz on PAL, 59.8262 Hz on NTSC. Table steps, vibrato delays, slides, glides, bends, hard restarts and echo `delay` count frames at every `speed`. |
| call | One run of the player. The player runs `speed` times per frame. |
| speed | Player calls per frame, 1 to 8. |
| beat | A quarter note, in every metre. `tempo` is beats per minute. |
| bar | `meter` beats; 4 by default, 3.5 in 7/8. |
| entry | One element of a pattern: a note, chord, rest or tie. It lasts the pattern's `length` beats unless it sets `len`. |
| voice | A scored part with an ID. A SID voice plays on one channel; digi (`d1`) and sampler (`u1`) voices play samples. |
| channel | One of the three oscillators of a SID, 1 to 3. |
| SID | One sound chip of the SID map, at an address from `$D400` to `$D7E0`, or since 1.8 from `$DE00` to `$DFE0`. |
| layer | The pattern reference of one voice in a section, such as `v2: bass+5`. |
| section | A timeline entry: a number of bars and a layer for each voice that plays. |

## Document

A score is a mapping with these fields. A score has either `timeline`, `songs` or `tracks`.

| Field | Type, range | Default | Meaning |
| --- | --- | --- | --- |
| `sidsource` | `1.7`, `1.8` | required | Language version. |
| `title`, `author` | text | `Untitled`, none | Written to the PSID header (Latin-1, 32 characters). |
| `tempo` | 30..900, or a frame grid | 100 | Beats per minute ([frame-grid tempo](#frame-grid-tempo)). |
| `mode` | `PAL`, `NTSC` | `PAL` | Video standard: clock 985248 Hz or 1022727 Hz. |
| `speed` | 1..8 | 1 | Player calls per frame. |
| `meter` | `3`, `4`, a time signature or `{ sig, groups }` | 4 | Song metre ([metre](#tempo-swing-and-metre)). |
| `cpu` | `turbo` | none | Allows a player call above the 1 MHz budget ([CPU budget](#cpu-budget)). |
| `instruments` | map name → instrument | none | [Instruments](#instruments). |
| `tables` | map | none | [Named tables](#named-tables-and-jumps). |
| `kit` | map letter → instrument | none | Default drum kit; its letters are also pattern tokens ([pattern text](#pattern-text)). |
| `voices` | list of 1..30 voices | required | [Voices](#voices). A score of CIA2 digis alone has `voices: []`. |
| `sections` | map name → section | none | [Named sections](#named-sections-and-sequences). |
| `timeline` | list of sections | required without `songs`, `tracks` | [Timeline](#timeline-and-layers). |
| `loop_to` | section name or 1-based index | start | Loop target ([end and loop](#end-and-loop)). |
| `end` | `true` or `{ hold_beats, release }` | none | Play once and end ([end and loop](#end-and-loop)). |
| `length_bars` | 1..4096 | timeline length | Cuts or repeats the timeline. |
| `accent` | 0..8 | 3 | Level added by an accent. |
| `swing`, `swing_unit` | 0.5..0.75; 1/64..1 | none; 0.25 | [Swing](#tempo-swing-and-metre). |
| `global_fx` | `{ filter_env, reverb_sim }` | none | [Filter sweep](#filter) and [reverb](#voices). |
| `sids` | list, or `{ layout, pan, overrides }` | one SID at `$D400` | [Several SIDs](#several-sids). |
| `songs` | list of 1..32 songs | none | [Songs](#songs). |
| `tracks` | map voice → track | none | [Tracks](#tracks). |
| `effects` | map name → effect | none | [Effects](#effects). |
| `player`, `tuning`, `global_table` | mappings | none | [Player options](#player-options). |
| `samples` | mapping | none | [CIA2 digis](#cia2-digis). |
| `sampler` | mapping | none | [Ultimate Audio sampler](#ultimate-audio-sampler). |
| `imports` | list of 0..64 imports | none | [Asset libraries](#asset-libraries). |

`loop_to`, `end` and `length_bars` exclude each other: `loop_to, end and length_bars are mutually exclusive`.

## Voices

| Field | Type, range | Default | Meaning |
| --- | --- | --- | --- |
| `id` | 1..30, `d<n>` or `u<n>` | slot of `sid` and `channel` | SID voice, [digi voice](#cia2-digis) or [sampler voice](#ultimate-audio-sampler). Numeric IDs count three per SID in `sids` order: 1-3 SID 1, 4-6 SID 2. |
| `sid`, `channel` | SID ID; 1..3 | | Places the voice on a named SID and channel instead of the slot of `id`. Both or neither. |
| `name` | text | `Voice<id>` | Label. |
| `instrument` | instrument name or `lib:<name>` | none | Default instrument of the voice's notes. |
| `waveform` | `pulse`, `saw`, `tri`, `noise` | `pulse` | Waveform when no instrument sets one. |
| `pulse_width` | fraction 0 < x ≤ 1, or 1..4094 | 2048 | A fraction is scaled by 4095, rounded and clamped to 1..4094. |
| `adsr` | four values 0..15 | `[2, 2, 10, 3]` | Attack, decay, sustain, release register nibbles. |
| `level` | 1..15 or `pp` `p` `mp` `mf` `f` `ff` | 15 | Scales the sustain written at each attack ([dynamics](#dynamics)). |
| `detune` | -100..100 cents | 0 | Tunes every note of the voice. |
| `role` | `bass`, `lead`, `drums`, `pad`, `arp` | none | Read by the lint only. |
| `center` | `true` or `{ sid, channel, level }` | none | [Centre placement](#centre-placement). |
| `echo`, `unison`, `follow` | mappings | none | [Copies of another voice](#echo-unison-and-follower-voices). A copy has no `patterns`. |
| `patterns` | map name → pattern | none | [Patterns](#patterns). |

An instrument field that the instrument does not set (waveform, pulse width, ADSR) takes the voice's value.

`global_fx.reverb_sim: { depth, delay_frames }` (depth 0 < x ≤ 1, delay 1..50 frames): in a section that leaves a
voice free, the lowest free voice plays the lowest sounding voice `delay_frames` later with its sustain scaled by
`depth`. A section that uses all three voices of the SID has no reverb.

## Patterns

A pattern is a list of entries. Each entry lasts `length` beats. A pattern repeats until its section ends; a note
that would run past the end of the section is cut there. A pattern has exactly one of `groove`, `drums`, `motif` or
`notes`.

| Field | Type, range | Default | Meaning |
| --- | --- | --- | --- |
| `length` | 1/128..64 beats | 1 | Beats per entry. |
| `bars` | 1..4096 | none | Checks that one pass lasts this many bars. |
| `groove` | text or list | | Notes, rests, ties, chords and kit letters ([pattern text](#pattern-text), [note objects](#note-objects)). |
| `drums` | `{ kit, steps }` | | One character per entry: a kit letter plays its instrument, `.` rests. `kit` defaults to the score `kit`. |
| `motif` | text | | As `groove` text, plus semitone numbers above `root` and chord symbols expanded to their tones. |
| `root` | note | `C3` | Reference note of a `motif`. |
| `type`, `notes` | `arpeggio`, list of notes | | An arpeggio pattern (`type` may be omitted). |
| `frame_rate` | 1..50 | none | With it, all `notes` form one entry that cycles through the notes, one every `frame_rate` frames. Without it the notes play one per entry. |
| `transpositions` | list of -48..48 | none | Transposes successive passes of the pattern within a section, cycling; restarts in every section. |
| `fx` | mapping | none | [Pattern effects](#pattern-effects). |

Notes range from C0 to B7. At the PAL clock B7 exceeds the SID's 16-bit frequency register, so the highest PAL note is A#7.
A note that a transposition moves out of the playable range is an error.

### Pattern text

`groove` and `motif` take a string of tokens separated by spaces (a list of strings is read the same way):

```text
token    = note-token | chord-token | kit-letter | "-" | "~" | "|" | "(" | ")"
note-token  = ["/"] NOTE ["!"] ["@" instrument]      e.g. /G2!@bass
chord-token = ["/"] CHORD ["!"] "@arp"               e.g. Cm7@arp
NOTE     = letter [#|b] octave                       C4, Eb3, F#2 (letter A-G, octave 0-7)
```

| Token | Meaning |
| --- | --- |
| `C4`, `Eb3`, `F#2` | A note. |
| `-` | A rest: the gate is released at its start and the note decays with its release rate. |
| `~` | A tie: holds the sounding note one more entry without a new attack, also across a section boundary. After a rest or at the start of the song a tie is a rest, also when the song loops to its start; for a tie at a later loop target see [end and loop](#end-and-loop). |
| `@inst` | Plays the note with that instrument (a name or `lib:<name>`). |
| `!` | Accent: adds the score's `accent` (default 3) to the sustain level of the note. |
| `/` | Glide: a portamento from the previous note, over the instrument's `portamento` frames or 3. |
| `( ... )` | Slur: every note after the first is `legato`. Slurs do not nest and may cross a `|`. |
| `\|` | Bar line; takes no time. With bar lines, every group lasts exactly one bar. |
| `Cm7@arp` | A chord arpeggio on one channel ([chords](#chord-arpeggios)). |
| kit letter | A letter of the score `kit` plays its instrument at C3, exempt from every transposition. |

In a `motif`, a number is a semitone offset above `root`, and a chord symbol such as `Cm7` is expanded to its tones in
the octave of `root`, one per entry. A digit directly after the root letter is an octave number, so `C6` and `C7` are
notes; write a sixth or dominant seventh as offsets (`0 4 7 10`). A word that is none of these is an error:
`unrecognised motif token "pad"; use notes (C4), semitone offsets (0 4 7), chord symbols (Cmin9), '-' or '~'`.

Chord symbols (root letter A-G with `#` or `b`, then the quality):

| Quality | Tones | Quality | Tones |
| --- | --- | --- | --- |
| (none) | 0 4 7 | `7` | 0 4 7 10 |
| `m` | 0 3 7 | `maj7` | 0 4 7 11 |
| `dim` | 0 3 6 | `m7` | 0 3 7 10 |
| `aug` | 0 4 8 | `dim7` | 0 3 6 9 |
| `sus2` | 0 2 7 | `m7b5` | 0 3 6 10 |
| `sus4` | 0 5 7 | `9` | 0 4 7 10 14 |
| `6` | 0 4 7 9 | `maj9` | 0 4 7 11 14 |
| `m6` | 0 3 7 9 | `m9` | 0 3 7 10 14 |
| `add9` | 0 4 7 14 | | |

The qualities `6`, `7` and `9` work in chord arpeggios (`C7@arp`, `{ chord: C7 }`); in a motif, `C7` is a note.

### Note objects

A groove entry can be a mapping, for options that have no token:

| Field | Type, range | Meaning |
| --- | --- | --- |
| `note` | note, or `~` | The pitch; `~` is a tie that carries `set` and nothing else. |
| `len` | 1/128..64 beats | Overrides the pattern `length` for this entry. |
| `inst` | instrument | As `@inst`. |
| `level` | 1..15 or a mark | Level of this note ([dynamics](#dynamics)). |
| `accented`, `glide` | boolean | As `!` and `/`. |
| `legato` | boolean | Changes the pitch without a new attack, keeping the instrument, gate, ADSR and table positions. After a rest, or at the loop start, the note attacks normally. `false` restores the attack when the instrument defaults to legato. |
| `portamento` | 0..255 frames, or `{ add: 1..65535 }` | Glide from the previous note's pitch, also after a rest. `0` disables it. `{ add }` moves the frequency register `add` units per frame and stops on the target; it is an error when that needs more than 255 calls, counted from where the voice sounds behind a slide ([Behind a slide](#when-things-happen)). Where a tie at the loop target carries a slide round the loop, the count is not known and the glide goes on until the note is reached. |
| `slide_from` | note | Starts at that note and glides to `note` over `portamento` frames, else the slide `speed`, else 4 frames. |
| `bend` | `{ to, frames }` | Glides from `note` to `to` (a note, or -48..48 semitones) over `frames` (1..255). Excludes `slide_from` and `portamento`. |
| `gate_off` | 0..255 frames | Releases the gate this many frames before the end of the note. |
| `vibrato` | vibrato fields | Merged over the instrument's or pattern's vibrato for this note. |
| `set` | mapping | Changes a held note ([set](#changes-on-a-held-note-set)). Only on a tie or a `legato` note. |
| `vol`, `pan` | 0..63, 0..15, or `{ from, to }` | Sampler voices only ([sampler](#ultimate-audio-sampler)). |

Bends and scoops move linearly in frequency units and need an instrument wavetable without pitch steps: `bend and
slide_from require a wavetable without pitch steps`. A bend or scoop must reach its target during the note, including
the ties that hold it.

#### Chord arpeggios

`Cm7@arp` or `{ chord: Cm7, arp: "0,3,7,10", speed: 2 }` plays a looping wavetable on one channel. It starts from the
chord root in octave 3 and steps through the chord tones once per frame (or every `speed` frames, 1..255). `arp` lists
1 to 32 semitone offsets (-48..48) that replace the chord's tones. The object also takes `inst`, `len`, `legato`,
`level`, `accented` and `glide`. The loop replaces the instrument's wavetable for that entry; layer transposition
shifts it.

### Pattern effects

`fx` applies to every note of the pattern. An instrument may set `vibrato` and `slide` too.

| Effect | Fields | Behaviour |
| --- | --- | --- |
| `vibrato` | `depth` 0.03..6 semitones or `depth_reg` 1..4095 register units; `rate` 0.2..12 Hz (required); `delay` 0..255 frames; `fade` 1..255 frames | Triangle pitch modulation of ±`depth` around the note, starting `delay` frames after the attack, upwards first. `fade` raises the depth linearly from 0 over that many frames after the delay. `depth_reg` swings by ± that many frequency register units and cannot be combined with `depth` or `fade`. A legato note continues the running vibrato. |
| `pwm_sweep` | `depth` 0 < x ≤ 2047 (a fraction ≤ 1 is scaled by 4095), `speed` 0 < x ≤ 25 cycles per second | Moves the pulse width between `pulse_width - depth` and `pulse_width + depth`, restarting at each note. Pulse waveform only; a pulse table takes priority. |
| `slide` | `depth` -24..24 semitones (not 0) and `speed` 1..255 frames; or `{ add, wrap }` | Each note starts `depth` semitones below its pitch (above when negative) and reaches it after `speed` frames. The start note must itself be playable (C0..A#7 on PAL, C0..B7 on NTSC). `{ add: -32768..32767 (not 0), wrap }` adds `add` to the frequency register every frame for the rest of the note; the result clamps to 0..65535, or wraps with `wrap: true`. |
| `filter_mod` | `sweep: "+500 over 8 beats"` (units `steps`, `beats`, `bars`, `frames`; a step is one entry), or `{ sweep: -2047..2047, beats: 8 }` | Routes the voice through the filter while the pattern plays. At each pass the cutoff offset ramps from 0 to `sweep` over the time given, then holds; the offset ends with the section. |

On PAL a vibrato on A#7 can be at most 0.54 semitones deep, on NTSC on B7 at most 0.19; a deeper vibrato on such a note
is an error.

## Instruments

`instruments` maps a name to an instrument. A voice, a note (`@name`, `inst`) or a kit letter selects it; `lib:<name>`
selects a [built-in instrument](#built-in-instruments).

| Field | Type, range | Default | Meaning |
| --- | --- | --- | --- |
| `waveform` | `pulse`, `saw`, `tri`, `noise`, `tri+saw`, `tri+pulse`, `saw+pulse`, `tri+saw+pulse` | voice waveform | Waveform. Combined waveforms sound quieter and differ between the 6581 and the 8580. |
| `adsr` | four values 0..15 | voice ADSR | Envelope. |
| `pulse_width` | fraction 0 < x ≤ 1, or 1..4094 | voice width | Pulse width. |
| `ring`, `sync` | boolean | false | Ring modulation or hard sync from the [source channel](#several-sids). |
| `source_note` | note, or `+N` / `-N` | none | Drives the source channel to that pitch while the note sounds. |
| `hard_restart` | `{ frames, adsr, test, wave, regate, start_level, late_start, attack_start }` | `{ frames: 2 }` | [Hard restart](#hard-restart). |
| `release_start` | `at_once`, `late` | none | Since 1.8: when the release begins after the gate goes off. [Release start](#release-start). |
| `short_step` | `{ cycles, reg }`, `{ cycles, wave }`, or `{ cycles, pulse_width }` | none | Briefly override a SID register at the start of each call. [Short instrument steps](#short-instrument-steps). |
| `legato`, `portamento` | as in [note objects](#note-objects) | none | Defaults for the instrument's notes; a note's own value wins. |
| `vibrato`, `slide` | as in [pattern effects](#pattern-effects) | none | Modulation of every note. |
| `wavetable` | list of steps, or `{ use, step }` | none | [Wavetable](#wavetable). |
| `pulsetable`, `filtertable` | list, `{ steps, loop, reset, wrap }`, or `{ use, step }` | none | [Pulse and filter tables](#pulse-and-filter-tables). |
| `loop` | zero-based step | none | Loop step of the wavetable and of tables written as lists. |

### Short instrument steps

In SIDSource 1.8 an instrument can set `short_step` to play a register value briefly after the voice's ordinary
writes, then restore the value calculated for that call. The step repeats on every call with the gate on. Specify
`cycles` (32..2500) and exactly one of `reg` (frequency register, 0..65535), `wave` (a wavetable waveform), or
`pulse_width` (pulse-width register, 0..4095). The waveform step keeps the gate, TEST, ring and sync bits.

```yaml
sidsource: "1.8"
title: "Two-millisecond pitch transient"
tempo: 120
instruments:
  ping:
    waveform: pulse
    adsr: [0, 7, 10, 2]
    short_step: {cycles: 1970, reg: 18000}
voices: [{id: 1, instrument: ping, patterns: {p: {length: 1, groove: "C4 - G4 -"}}}]
timeline: [{bars: 1, layers: {v1: p}}]
```

At 1 MHz, 1970 cycles is approximately two milliseconds. Short steps hold the player until a CIA2 timer expires,
so multiple voices' steps add to the call's budget. The player blanks the text display during playback to avoid
badline delays around the transient writes. Short steps reserve CIA2 Timer A and assume the stock VIC-II interrupt
configuration. Use them in a standalone player or SID host that leaves that timer and raster compare to the score.
Short steps need the direct stock-clock player and cannot
be combined with samples, effects, steady writes, mirrored voices or a game image.

### Hard restart

Before each new attack the player clears the gate and loads the restart ADSR for `frames` frames, so that the
envelope starts from zero. [When things happen](#when-things-happen) says what tables, vibrato, slides and the filter do
in these frames.

| Field | Type, range | Default | Meaning |
| --- | --- | --- | --- |
| `frames` | 0..255 | 2 | Frames before the attack. `0` keeps the note's ADSR and only releases the gate (a soft re-gate). |
| `adsr` | four values 0..15 | `[0, 0, 0, 0]` | ADSR during the restart. |
| `test` | boolean | false | Holds the oscillator TEST bit during the restart, so the next attack starts in phase. |
| `wave` | `none`, or a waveform of a wavetable step | the waveform of the note before | `none`: the restart frames hold no waveform bits. Since 1.8 also a waveform, such as `noise+saw`. With `test: true` this changes the noise register, so the noise after the attack sounds different. |
| `regate` | boolean, or cycles 1..2500 | false | Since 1.8, with `frames: 0`: the gate goes off and on again within the call of the attack. The note before sounds until then, and a new attack can start in every call. A number keeps the gate off for that many cycles. With `steady_writes`, the gaps of voices of one SID that start in the same call pass at the same time. |
| `start_level` | 1..200 | none | Since 1.8: the envelope jumps to this level of 255 before the attack begins, so a slow attack is heard at once. |
| `late_start` | boolean | false | Since 1.8: the attack begins about 33 ms after the gate, as it does in many tunes when the envelope counter of the SID misses it. With `frames: 0` or 1 the counter can already be on that way, and the attack then begins 12 to 33 ms after the gate. Cannot be combined with `start_level` or with a number for `regate`. |
| `attack_start` | `at_once` (1.8) | none | Prepares the envelope counter for a fast attack after a slow release. The player holds release rate 0 for at least 34,000 cycles before the gate, writes attack/decay before it, and writes sustain/release afterwards. |

`frames: 0` cannot set `test` or `wave`, and `adsr` only with `regate`, where it applies while the gate is off: `{ frames: 0, regate: 1500, adsr: [0, 0, 0, 0] }` lets the level fall before the next attack. A note lasts at least `frames` + 1 frames; in 1.8 this
is needed of the note before the restart only. A restart shorter than 32768
CPU cycles (about 33 ms) is accepted and reported as `HR-SHORT`.

Use `hard_restart: {frames: 2, attack_start: at_once}` for a fast attack that must start reliably. The compiler
increases the restart to whole player calls when the selected speed needs it. The preceding note's release is cut
short by the rate-0 restart, so the preceding note must have room for those calls. On the attack call the additional
register-order dispatch costs at most 32 CPU cycles per processed voice. This option needs the direct stock-clock
player with regular calls. It excludes a wavetable on the affected instrument, and cannot be used with
`regate`, `start_level`, `late_start`, `steady_writes`, mirrored voices or samples.

```yaml
sidsource: 1.8
title: Restarts within one call
tempo: 150
instruments:
  stab: { waveform: saw, adsr: [0, 6, 4, 2], hard_restart: { frames: 0, regate: 1500, adsr: [0, 0, 0, 0] } }
  swell: { waveform: tri, adsr: [11, 9, 10, 8], hard_restart: { start_level: 60 } }
  behind: { waveform: pulse, adsr: [0, 6, 4, 2], hard_restart: { late_start: true } }
  hat: { waveform: noise, adsr: [0, 4, 0, 2], hard_restart: { frames: 1, test: true, wave: noise+saw } }
voices:
  - { id: 1, instrument: stab, patterns: { a: { length: 0.25, groove: "C3 C3 C4 C3 G3 C3 A#3 C4" } } }
  - { id: 2, instrument: swell, patterns: { a: { length: 2, groove: "G4" } } }
  - { id: 3, instrument: hat, patterns: { a: { length: 0.5, groove: "C6 C6 G5 C6" } } }
timeline: [{ bars: 2, layers: { v1: a, v2: a, v3: a } }]
```

This score uses the prepared attack after the pulse instrument's slow release.

```yaml
sidsource: "1.8"
title: "Prepared envelope"
tempo: 125
instruments:
  pulse: {waveform: pulse, adsr: [1, 6, 10, 13], hard_restart: {frames: 2, attack_start: at_once}}
voices: [{id: 1, instrument: pulse, patterns: {p: {length: 1, groove: "C4 E4 G4 C5"}}}]
timeline: [{bars: 1, layers: {v1: p}}]
```

### Release start

The SID counts cycles up to the period of the present envelope rate. A decay is mostly slower than the release behind it, so when the gate goes off the counter is often already past the period of the release. It then counts to 32768 first, and the note holds its level for 33 ms more. Without `release_start`, equal notes end in either way by chance.

| Value | Meaning |
|---|---|
| `at_once` | The release begins with the gate. 34 ms before, the player sets a decay as fast as the release, which is not heard because the level stays at the sustain. Notes that have not reached their sustain by then, and notes that change their envelope with `set`, end as without the field. |
| `late` | The release begins about 33 ms after the gate goes off, which sounds like a slightly longer note. Needs a release of 0 to 8; notes with a slower release end as without the field. |

Both also apply to a gate that the wavetable switches off with `gate: false`.

```yaml
sidsource: 1.8
title: Dependable note ends
tempo: 125
instruments:
  crisp: { waveform: pulse, adsr: [1, 8, 10, 4], release_start: at_once }
  held: { waveform: saw, adsr: [1, 8, 10, 4], release_start: late }
voices:
  - { id: 1, instrument: crisp, patterns: { a: { length: 0.5, groove: "C4 . E4 . G4 . C5 ." } } }
  - { id: 2, instrument: held, patterns: { a: { length: 0.5, groove: "C3 . G3 . C3 . G3 ." } } }
timeline: [{ bars: 2, layers: { v1: a, v2: a } }]
```

### Wavetable

A wavetable is a list of steps that runs from each attack, one step for `frames` frames (or `calls` player calls).
After the last step the table holds it, or continues at the instrument's `loop` step. A legato note continues the
running table.

| Field | Type, range | Default | Meaning |
| --- | --- | --- | --- |
| `wave` | `tri`, `saw`, `pulse`, `noise`, `tri+pulse`, `saw+pulse`, `tri+saw`, `tri+saw+pulse`, `none`; since 1.8 also `noise+` before a waveform or combination, such as `noise+tri` | instrument waveform | Waveform bits of the step. `none` writes no waveform bits. Noise combined with another waveform is almost silent and stops the noise generator until a step with `test: true`; it ends a noise burst abruptly. |
| `gate`, `test`, `ring`, `sync` | boolean | gate true, others false | Control register bits of the step. |
| `note` | `+N`, `-N`, a note, or `hold` | played note | Relative or absolute pitch. `hold` keeps the frequency register from before the step. |
| `reg` | 0..65535 or `$hhhh` | none | Exact frequency register value; excludes `note` and `slide_to`. |
| `slide_to` | `+N`, `-N` or a note | none | Moves the frequency linearly from the step's pitch and reaches the target on its last call. |
| `frames`, `calls` | 1..255 | `frames: 1` | Duration; give one of them. |
| `jump` | step, or `{ use, step }` | | A [jump step](#named-tables-and-jumps); has no other field. |

Vibrato, slides and arpeggios do not apply while a step sets a pitch.

### Pulse and filter tables

In 1.8, `pulsetable: {alternate: [820, 2137]}` switches between two widths on successive player calls, beginning with
the first width at each note. It stores a single XOR mask rather than two table steps. Widths are distinct register
values (1..4094). Use direct writes for this form.

```yaml
sidsource: "1.8"
title: "Alternating pulse widths"
tempo: 125
call_rate: 200
player: {fast_irq: true}
instruments:
  pulse: {waveform: pulse, pulsetable: {alternate: [820, 2137]}}
voices: [{id: 1, instrument: pulse, patterns: {p: {length: 1, groove: "C4 E4 G4 C5"}}}]
timeline: [{bars: 1, layers: {v1: p}}]
```

Both tables restart at each attack and advance once per player call; what they do after a release is under
[When things happen](#when-things-happen). A table is a list of steps, or a mapping with
`steps` (1..255), its own zero-based `loop`, `reset` and, for pulse tables, `wrap`. Without a loop the last value
holds. `reset: false` keeps the table running across attacks. An `add` is a change per frame.

| Pulse step field | Type, range | Meaning |
| --- | --- | --- |
| `set` | fraction 0 < x ≤ 1, or 0..4094 | Sets the width; one frame unless it gives `frames`. |
| `add` | -2048..2047 | Adds to the width on each frame of the step, clamped to 1..4094, or modulo 4096 with `wrap: true`. Needs `frames` or `calls`. |
| `frames`, `calls` | 1..255 | Duration. |

A pulse table overrides `pwm_sweep`. If its first step is an `add`, it starts from the note's pulse width.

| Filter step field | Type, range | Meaning |
| --- | --- | --- |
| `cutoff` | 0..2047, or `900Hz` / `1.2kHz` | Sets the cutoff. Hz needs a SID `model`. |
| `add` | -2048..2047 | Adds to the cutoff on each frame, clamped to 0..2047. |
| `frames`, `calls` | 1..255 | Duration; default 1 frame. |
| `resonance` | 0..15 | Carries forward. A note starts with resonance 8. |
| `type` | `lowpass`, `bandpass`, `highpass`, `lowpass+bandpass`, `lowpass+highpass`, `bandpass+highpass`, `all` | Carries forward. A note starts with `lowpass`. |
| `route` | list of channels 1..3 | Channels of this SID routed through the filter; carries forward. The start of a filter table clears it. With `route` the table can outlast its note ([When things happen](#when-things-happen)). |
| `voice3_off` | boolean | Sets `$D418` bit 7, which mutes channel 3. It belongs to the SID and keeps its value until a step changes it. |

Who controls the shared filter is described under [Filter](#filter).

### Named tables and jumps

`tables` holds named tables that instruments share:

```yaml
tables:
  wavetable:
    drum_body: { steps: [{ wave: noise, note: C6 }, { wave: pulse, note: C3 }, { jump: { use: tail, step: 0 } }] }
    tail: { loop: 0, steps: [{ note: "+0", frames: 2 }, { note: "+12", frames: 2 }] }
  pulsetable:
    sweep: { steps: [{ set: 0.25 }, { add: 20, frames: 8 }, { add: -20, frames: 8 }, { jump: 1 }] }
instruments:
  kick: { adsr: [0, 9, 0, 0], wavetable: { use: drum_body } }
  lead: { waveform: pulse, pulsetable: { use: sweep, step: 1 } }
```

- Each kind (`wavetable`, `pulsetable`, `filtertable`) maps a name to `{ steps, loop }`, plus `reset` and `wrap` as on
  instrument tables. A table name may not also be an instrument name.
- An instrument table field may be `{ use: <name>, step: 0..254 }`: a table of that kind, or an instrument whose table
  of that kind is used. The instrument's own `loop` does not apply to a reference.
- A step `{ jump: n }` continues at step `n` of the same table; `{ jump: { use, step } }` continues in another table of
  the same kind. A jump takes no time; a loop of jumps needs at least one timed step.
- The compiler copies every reference into each instrument's table. After that, each table kind holds at most 255
  steps in total: `after linearisation the <kind> tables need <n> steps; the player holds 255`.

Errors: `jump to <n>: the table has <m> steps`, `use "<x>": no <kind> named "<x>"`,
`use "<x>": the references form a cycle`, `the name "<x>" is also an instrument; a table reference must name one or the other`.

### Changes on a held note (set)

A groove entry `{ note: "~", set: {...} }` (a tie) or `{ note: G4, legato: true, set: {...} }` changes the sounding
note at the first call of the entry without a new attack. The change lasts until the next attack on the voice.

| `set` field | Shape | Effect |
| --- | --- | --- |
| `adsr` | four values 0..15 | Writes attack/decay and sustain/release. |
| `wave` | wavetable-step waveform | Replaces the waveform bits until a wavetable step sets `wave` or the next attack. |
| `gate`, `ring`, `sync`, `test` | boolean | Control register bits. `gate: false` releases without ending the tables. |
| `pulse_width` | fraction, or 0..4094 | Sets the width; a running pulse table continues from it. |
| `vibrato` | vibrato fields with a depth and `rate`, or `false` | Replaces or stops the vibrato; `delay` counts from this entry. |
| `slide` | `{ add, wrap }` or `false` | Starts or stops a free slide. |
| `portamento` | `{ add }` | Legato notes only. |
| `wavetable`, `pulsetable`, `filtertable` | `{ use, step }` | Moves the running table to that position. |
| `cutoff`, `resonance`, `type`, `route`, `voice3_off` | as in filter steps | Writes the SID filter. A field not given keeps its value while a filter table of the same voice runs; otherwise it has its default ([When things happen](#when-things-happen)). |
| `volume` | 0..15 | Writes the chip volume at once. |

`route` and `voice3_off` cannot be combined with `filtertable` in one `set`: `set.route and set.voice3_off cannot be combined with set.filtertable; put them on the table's step`.

Errors: `set is allowed on a tie ("~") or a legato note; a new note takes these values from its instrument`,
`set needs at least one field`, `set on a tie after a rest: there is no sounding note`,
`set.portamento needs a pitch change; use it on a legato note`.

### Built-in instruments

| Name | Sound |
| --- | --- |
| `lib:kick` | Triangle falling from E3 to G#1 in 5 frames, then gate off; ADSR `[0, 9, 0, 0]`. |
| `lib:snare` | One triangle frame near G3, then noise; ADSR `[0, 8, 0, 0]`. |
| `lib:hat` | A noise tick that drops in pitch; ADSR `[0, 4, 0, 0]`. |
| `lib:open_hat` | Stepped high noise with an open tail. |
| `lib:crash` | A long falling noise decay. |
| `lib:tom` | A noise transient followed by falling triangle pitches. |
| `lib:clap` | Staggered noise bursts with an alternating gate. |
| `lib:bass_pluck` | An octave pulse transient over a decaying triangle bass. |
| `lib:octave_bass` | Saw alternating between the note and its octave. |
| `lib:filter_bass` | Saw with a resonant low-pass falling from 1.2 kHz to 300 Hz at each attack. |
| `lib:lead_pwm` | Pulse lead with a looping pulse-width sweep. |
| `lib:noise_lead_attack` | One frame of noise before a saw lead. |
| `lib:chip_arp_major`, `lib:chip_arp_minor` | Root, third, fifth and octave repeating on one channel. |
| `lib:pluck_arp` | A short pulse and triangle arpeggio. |
| `lib:bell_ring` | Ring-modulated triangle with an octave attack. |
| `lib:sync_lead` | Hard-synced saw with a short octave transient. |
| `lib:pad_slow` | Slow triangle with a low-pass cycling between 400 Hz and 2 kHz; legato, `hard_restart: { frames: 0 }`. |
| `lib:wide_pwm_pad` | Slow attack and a wide looping pulse sweep; legato, `hard_restart: { frames: 0 }`. |

The drums (`kick`, `snare`, `hat`, `open_hat`, `crash`, `tom`, `clap`) end with sustain 0 and use absolute pitches,
so transposition does not move them. The cutoffs of `filter_bass` and `pad_slow` are given in Hz and follow the SID
`model`.

## When things happen

The player works in calls. This section says in which call each change reaches the SID. Call 0 is the first call of an
entry, and one frame is one call, as with the default `speed: 1`. At a higher speed a length of `n` frames lasts
`n × speed` calls, and what moves per frame moves in equal parts in each call; the first call stays the same.

```yaml
sidsource: 1.8
title: One note after the other
tempo: { frames: [8], row: 0.25 }           # each entry lasts 8 calls
instruments:
  lead:
    waveform: pulse
    adsr: [0, 6, 10, 2]                     # hard restart: 2 frames, the default
    pulsetable: [{ set: 512 }, { add: 16, frames: 3 }]
    filtertable: [{ cutoff: 400 }, { add: 8, frames: 200 }]
voices: [{ id: 1, instrument: lead, patterns: { p: { length: 0.25, groove: "C3 E3 - -" } } }]
tracks: { v1: { play: p } }
```

| Call of the C3 | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 0 of the E3 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Gate | on | on | on | on | on | on | off | off | on |
| Pulse width | 512 | 528 | 544 | 560 | 560 | 560 | 560 | 560 | 512 |
| Cutoff | 400 | 408 | 416 | 424 | 432 | 440 | 448 | 456 | 400 |

**Start of a note.** An attack needs one call. Call 0 opens the gate and writes the envelope, the pitch and the first step
of the wavetable, the pulse table and the filter table. A step of `n` frames holds for `n` calls, and the next step
follows without a gap. An `add` step adds in its first call already. A legato note changes only the pitch, in call 0; its
tables, vibrato, `pwm_sweep` and slides go on.

**Behind a slide.** A legato note without a glide keeps the distance that a `slide: { add }` has covered: after 8 calls
of `add: 50` it starts 400 units above its pitch. With a glide on that legato note, `portamento` and `glide` start where
the voice sounds, here 400 units above the pitch of the note before; `slide_from` starts at the pitch that it names and
`bend` at the pitch of its note, and both drop the distance. All of them end on the pitch that they name. A slide that
still runs adds to the pitch from there on. A note that is not legato ends the distance in call 0, and its glide starts
at the pitch of the note before.

**Movement of the pitch.**

| Movement | Call 0 | Afterwards |
| --- | --- | --- |
| `vibrato` | the note | The pitch leaves the note in call `delay` + 1, upwards first. It comes back after half a cycle, swings below the note and starts again. |
| `slide: { add }` | the note | Adds in every call from call 1. |
| `slide: { depth, speed }` | the start note | Reaches the note in call `speed`. |
| `portamento`, `glide` | the pitch it comes from | Reaches the note in the call that the number of frames names. |
| `slide_from` | the note it names | Reaches the note in the call that the number of frames names. |
| `portamento: { add }` | the pitch it comes from | Moves from call 1 and stops on the note. |
| `bend` | the note | Reaches `to` in call `frames`. |

**Changes with `set`** take effect in call 0 of their entry. A `slide` moves from call 1 and a `vibrato` from call
`delay` + 1 of that entry. A table starts with the named step in call 0. `slide: false` leaves the pitch where it is.

**Release.** A rest closes the gate in call 0. `gate_off: n` closes it `n` calls before the note ends. The
wavetable takes the step that is due in that call and holds it; the pulse table stops and leaves the width of the call
before. A pulse table with `reset: false` or `alternate` does not stop. Vibrato, slides, `pwm_sweep` and the filter go on.
`set: { gate: false }` on a tie also closes the gate in call 0, but the note is not released: its tables go on, and the
filter is not handed back.

**Hard restart.** It takes the last `frames` calls before an attack, from the note or the rest that is there. Its first
call closes the gate and writes the restart ADSR; the attack writes the ADSR of the instrument. The waveform stays, unless
`test` or `wave` changes it. Wavetable and pulse table do the same as at a release; vibrato, slides, `pwm_sweep` and the
filter go on. With `frames: 0` it is a release in the last call before the attack. The first note of a voice has no hard
restart, because nothing sounds before it, and neither has a legato note or a tie.

**Filter.** The filter belongs to the SID and not to a note. The filter table that started last drives it, and goes on
through the hard restarts of every voice, after the release of its note, through rests and at the loop of the song, until
something else takes over:

- A note with a filter table starts on any voice of the SID. Of two that start in the same call, the one of the higher
  voice drives the filter.
- The voice that drives the filter is released while the older filter table of another voice still runs. That table takes
  the filter back; it has moved on in the meantime. The table of a released voice does not count.
- That voice is released, and the SID has a `filter_env` or a `filter_mod`, which goes on.
- Its own voice starts a note without a filter table. This ends the table, unless a step or a `set` has named channels in
  `route` since the table started: such a table belongs to these channels and not to its note, and goes on.

When a note ends a table, an older table or `filter_env` takes the filter as at a release. Without them the filter is off:
no voice is routed and no mode is on.

Without `route`, every voice whose filter table runs is filtered, also when the table of another voice drives the filter.

A `set` of `cutoff`, `resonance`, `type`, `route` or `voice3_off` changes these values of the table that runs on its voice,
and the table goes on from them: a step that holds does not write its own values again. The next step writes its values,
and so does the next new attack on the voice, also one whose instrument has no filter table while the voice's table goes
on. A legato note is no attack. Without such a table it counts as the start of one that holds these values. Without
a `type` there and without a `filter_env` no mode is on, and the voice is then not routed unless `route` names it.

With `filter.owner` the table stops at the release and at the hard restart, and the filter holds its last value
([Filter](#filter)).

**Tempo.** A row starts in the call that the tempo gives, so a new tempo moves the starts of the notes, their releases and
the hard restarts before them. Everything inside a note counts frames: a new tempo does not change the speed of tables,
vibrato and slides.

**Order within a call.** First the entries that begin in this call take effect, a release or a restart before a new note.
Then the tables take their step and the pitch is calculated. The SID gets voice 1, 2 and 3 in this order, and last the
filter with the volume. Each voice writes frequency, pulse width, attack/decay, sustain/release and control. `soft_start`,
`steady_writes`, `write_order`, `gate_first` and `gate_last` change the order of the writes
([Player options](#player-options)).

## Form

### Timeline and layers

`timeline` is a list of entries played in order. An entry is an inline section, the name of a named section, or
`{ use: <name>, ...fields }`.

| Section field | Type, range | Default | Meaning |
| --- | --- | --- | --- |
| `section` | text | none | Name shown in reports. |
| `bars` | 1..4096 | longest layer pass | Length in bars of the entry's metre. |
| `layers` | map voice → layer | `{}` | What each voice plays. A voice without a layer is silent. |
| `use` | named section | | Starts from that section; the other fields replace its fields, and `layers` are merged per voice. |
| `transpose` | -96..96 | 0 | Shifts every pitched note of the entry. Kit letters, `drums` and absolute table notes are not moved. |
| `tempo` | 30..900, `{ to }`, or a frame grid | song tempo | Tempo of the entry. `{ to: 72 }` changes the tempo linearly over the entry. |
| `swing` | 0.5..0.75 | song swing | Swing of the entry. |
| `meter` | as the document `meter` | song metre | Metre of the entry. |
| `level`, `levels` | level or ramp; map voice → level or ramp | 15 | [Dynamics](#dynamics). |
| `volume` | 0..15, ramp, or map SID ID → either | SID volume | [Chip volume](#dynamics). |
| `filter` | `{ cutoff, resonance }`, or map SID ID → it | none | [Section filter offset](#filter). |

The fields `tempo`, `swing`, `meter`, `level`, `levels`, `volume` and `filter` apply to their entry only. A ramp is
`{ from, to }` over the entry, or `{ from, to, bars }` over that many bars and then held.

A layer key is the voice ID with or without `v` (`v2`, `2`, `voice2`) or a `d<n>` / `u<n>` ID. A layer value is:

| Value | Meaning |
| --- | --- |
| `"-"`, `"."`, `""`, `rest`, null | Silence. |
| `a` | Pattern `a` of the voice, repeated until the entry ends. |
| `a+5`, `a-3` | Transposed by semitones. |
| `a^`, `a↑`, `a↓` | One octave up or down. |
| `a-` at the end, or `a–` / `a—` | Fades the voice's level linearly to 0 over the entry. When every sounding voice fades, the chip volume fades too and returns when the entry ends. |
| `"a*3 b -"` | A sequence ([below](#named-sections-and-sequences)). |

### Named sections and sequences

`sections` maps names to sections with the fields above. A timeline entry names one with optional modifiers:
`verse`, `"verse+2"` (transposed), `"intro*2"` (played twice), `{ use: chorus, transpose: 3, layers: { v2: "-" } }`.

A layer value with a space, `*` or parentheses is a sequence of items, each played once for its natural length:

- `ref` or `ref*count`, with the transposition modifiers above;
- `-`: one bar of rest in the entry's metre;
- `( items )*count`: a group, one level of nesting.

The sequence repeats until the entry ends. An item cut by the end is reported as `SEQ-CUT`. A fade suffix is not
accepted inside a sequence: `use a section level ramp to fade a sequence`. `transpositions` keep cycling and add to
the item's transposition.

### Tempo, swing and metre

- Onsets come from the absolute beat position, so voices stay aligned over any length. A note starts on the first
  player call at or after its onset; `TEMPO-GRID` reports a tempo at which a sixteenth is not a whole number of calls
  and names the nearest exact tempos.
- `swing: 0.5..0.75` delays every second `swing_unit` (default 0.25 beat) within each entry: with 0.6, the first
  sixteenth of each pair takes 60 % of the pair.
- `meter` is `3`, `4`, or one of `"2/4"`, `"3/4"`, `"4/4"`, `"5/4"`, `"6/8"`, `"7/8"`, `"9/8"`, `"12/8"`. A bar of 7/8
  lasts 3.5 beats, 6/8 lasts 3, 9/8 4.5 and 12/8 6.
- `meter: { sig: "7/8", groups: [2, 2, 3] }` sets the grouping in units of the denominator; the groups add up to the
  numerator. Defaults: 5/4 is 3+2, 6/8 3+3, 7/8 2+2+3, 9/8 3+3+3, 12/8 3+3+3+3. Groups appear in reports and do not
  change playback.
- Bar numbers in errors, lint findings and reports follow the metre of each entry.

### Frame-grid tempo

`tempo: { frames: [6, 5], row: 0.25 }` places row `k` at the sum of `frames[i mod n]` for `i < k` frames from the
start of the entry, as trackers do. `frames` holds 1 to 16 values of 1..255; `row` is in beats (1/128..64, default
0.25). The equivalent BPM, `60 × frame rate × row / mean(frames)`, must lie in 30..900. A grid is accepted at the top
level and in sections, songs and tracks. It costs no player bytes.

- Every entry with its own grid starts at row 0, and so does the loop target. An entry without a tempo plays on the
  grid of the song; an entry with a number tempo or a ramp leaves the grid.
- `row` must divide every pattern length played under the grid:
  `tempo.row <r> does not divide the pattern length <l> of <path>`.
- A grid excludes swing and a ramp: `tempo.frames and swing exclude each other`,
  `choose a tempo ramp { to } or a frame grid { frames, row }`.

### End and loop

A song without `end` loops to its start, or to `loop_to` (a section name or a 1-based entry number). The loop target
restores the levels, volume and filter offset of its entry.

A tie at the very start of a song that loops to its start (without `loop_to`, or with the first entry as the target) is
a rest in every round. A tie at a loop target behind the start is a tie like any other. In the first round it holds what sounds before the target, and after a
rest it is a rest. In every later round it does the same with the end of the round: it holds the last note, which then
ends with the tie and releases with its own `gate_off`, or it is a rest.

`LOOP-TIE` reports such a tie when the note that it holds in the first round has another pitch or instrument than the
last note of the round. It also reports the loops that the player cannot play as written, because one stream of events
serves every round:

- The note before the target and the last note release at different places of the tie, such as with another `gate_off`.
  The later rounds release where the first round does.
- The note before the target and the last note write different early releases for `release_start: at_once`, or only
  one of them writes one. Every round has that of the note before the target.
- A legato note follows the tie, and only the first round has a rest there. The note attacks in every round.
- A legato note follows the tie, and only the later rounds have a rest there. The note stays silent in these rounds.
- A legato note without an instrument of its own follows the tie, and the instruments of the note before the target and
  of the last note differ in `gate_off`, vibrato or a table. Every round plays it with the former.
- A glide on the first note behind the tie, where the note before it in the first round has another pitch, cents
  included, than the last note of the round, whether the tie holds that note or a rest stands there. Every round glides as
  the first one does.

`end: { hold_beats: 0..64, release: true }` plays the timeline once (`end: true` is `{ hold_beats: 0, release: true }`).
Notes sounding at the last bar line are held for `hold_beats`, then released. With `release: true` the player keeps
running for the longest release time of those instruments, capped at 4 s; tables, vibrato and echo copies run during
the hold. After that the player writes nothing more. The player never changes `$D418` at the end.

`length_bars: N` plays N bars: the timeline is cut, or repeated from the start until N bars are reached; the song then
loops.

### Tracks

`tracks` gives each voice its own order list, instead of `timeline` and `sections`:

| Track field | Type | Default | Meaning |
| --- | --- | --- | --- |
| `play` | sequence text | required | Items as in [sequences](#named-sections-and-sequences); each plays its pattern once, for any length. |
| `loop_to` | 1-based item, or a pattern name in `play` | 1 | Where the voice continues after its last item. |
| `loop` | boolean | true | `false` plays the list once and then silences the voice. |
| `tempo` | number or frame grid | song tempo | Tempo of this voice. |

- `tracks` excludes `timeline`, `sections`, `songs`, `loop_to`, `end` and `length_bars`:
  `tracks and timeline exclude each other`. A song may have `tracks` instead of `timeline`.
- Section levels, volume and filter offsets do not exist in tracks: use note levels, `set.volume` and `set` filter
  fields. A fade suffix is an error: `a fade is not available in tracks; use note levels or set.volume`.
- Echo, unison, follower and centred voices, `source_note` instruments, digi voices and sampler voices are not
  available with tracks.
- The song length is the first pass of the longest track. `TRACK-DRIFT` reports loop lengths that line up again only
  after ten minutes or more.

## Dynamics

The SID has no per-voice volume. SIDSource keeps three controls apart:

| Control | Fields | Mechanism |
| --- | --- | --- |
| Envelope | instrument `adsr` | Timbre. |
| Level | voice `level`, section `level` / `levels`, note `level`, accent `!` | Scales the sustain nibble written at each attack. |
| Chip volume | `sids[].volume`, section `volume`, `set.volume` | The `$D418` volume nibble of one SID. |

Levels are 1..15 or the marks `pp` 4, `p` 6, `mp` 8, `mf` 10, `f` 12, `ff` 15. The sustain written at an attack is
`clamp(max(1, round(S × voice/15 × section/15)) + accent, 1, 15)`, where `S` is the instrument sustain. An instrument
with sustain 0 keeps 0, and a level or accent on it is reported as `LEVEL-NOOP`. A level is applied at the attack and
never raised while the gate is on, because the SID envelope would decay to zero instead.

Chip volume: `volume: 12`, `volume: { from: 9, to: 15 }`, `volume: { sid2: 10 }`. Each volume step clicks, so the
player moves the volume one step at a time, at most one step every two frames, with ramp steps on beat boundaries;
`VOL-STEP` reports a ramp with more steps than beats. At start-up the player raises each SID's volume from 0 one step
per frame (see `player.soft_start`). A volume change on a SID that plays CIA2 digis is an error.

## Filter

Each SID has one filter that all its channels share. These fields drive it:

| Source | Fields | Behaviour |
| --- | --- | --- |
| `global_fx.filter_env` (first SID) or `sids[].filter` | `cutoff_base` 0..2047 or Hz, `sweep` -2047..2047, `speed` 0 < x ≤ 1024 beats, `resonance` 0..15 (default 8), `type` `lowpass` (default), `bandpass`, `highpass`, `lowpass+bandpass`, `voices` channels 1..3 (default all) | Routes the listed channels through the filter. The cutoff moves between `cutoff_base` and `cutoff_base + sweep`, each direction taking `speed` beats; it restarts at every loop. |
| pattern `fx.filter_mod` | as in [pattern effects](#pattern-effects) | An offset ramp while the pattern plays. Without a `filter_env` the base is cutoff 1024, resonance 8, low-pass. |
| instrument `filtertable` | [filter steps](#pulse-and-filter-tables) | Runs from each attack of the note. |
| section `filter` | `cutoff` offset -2047..2047 or ramp, `resonance` 0..15 | Added for one entry; the resonance replaces the table's. |
| `set` | `cutoff`, `resonance`, `type`, `route`, `voice3_off` | Changes a held note's filter. |

The cutoff written is `clamp(table value + filter_mod offset + section offset, 0, 2047)`.

**Ownership.** Without an owner, the filter table that started last drives the filter
([When things happen](#when-things-happen)); several voices with filter tables
sounding together give `FILTER-SHARED`. `sids[].filter: { owner: v1, route: [1, 3] }` gives one voice of that SID the
filter: only its tables run (`FILTER-IGNORED` reports the others), `route` lists the channels routed through the filter
(default: the owner's), and the routing is written once. While the owner is silent the filter holds its last value.
`sids[].filter` also accepts `filter_env` and `filter_mod` (`{ sweep, beats }`, restarted at each pass), or a
`filter_env` shorthand mapping with `cutoff_base`.

**Cutoff in Hz.** `cutoff_base` and table `cutoff` accept `900Hz` or `1.2kHz` when the SID declares `model: "6581"` or
`"8580"`; offsets (`add`, `sweep`, section offsets) stay in register units. Hz without a model is an error, and a filter
without a model gives `FILTER-MODEL`. The conversion uses the nominal `f0_points_6581` and `f0_points_8580` curves of
reSID 0.16; real 6581 chips vary. On an Ultimate, set the UltiSID filter curve to match `model`.

## Several SIDs

`sids` lists the SID chips in voice order: voices 1-3 play on the first, 4-6 on the second, up to 10 SIDs and 30
voices.

| SID field | Type, range | Default | Meaning |
| --- | --- | --- | --- |
| `id` | text | required | Name used by voice `sid`, `center`, layouts and section maps. |
| `address` | `"$D400"` to `"$D7E0"`, and since 1.8 `"$DE00"` to `"$DFE0"`, in steps of `$20` | required | Base address. |
| `model` | `"6581"`, `"8580"` | none | Chip model; needed for cutoffs in Hz; written to the PSID header, see [SID files with many SIDs](#sid-files-with-many-sids). |
| `volume` | 0..15 | 15 | Chip volume. |
| `pan` | `Center`, `Left 1`..`Left 5`, `Right 1`..`Right 5` | none | Ultimate mixer pan; the parts of one UltiSID must agree. |
| `filter` | mapping | none | [Filter](#filter) of this SID. |

A layout replaces the list: `sids: { layout, pan, overrides }`.

| Layout | SID bases in voice order (IDs `sid1`, `sid2`, ...) |
| --- | --- |
| `ultisid8` | `$D400 $D480 $D500 $D580 $D420 $D4A0 $D520 $D5A0` |
| `ultisid8+socket1` | the eight bases, then `$D440` |
| `ultisid8+sockets` | the eight bases, then `$D440 $D460` |

`pan: wide` puts UltiSID 1 (`sid1`-`sid4`) at `Left 5` and UltiSID 2 (`sid5`-`sid8`) at `Right 5`; `narrow` uses
`Left 3` / `Right 3`. Socket SIDs are `Center`. `overrides: { sid1: { model, volume, pan, filter } }` changes single
chips. The layouts expect the Ultimate configured with mirroring off, both UltiSIDs split `1/4 (A7,A8)` at `$D400` and
`$D420`, and the sockets at `$D440` and `$D460`. `sidsource play` does not change the device configuration.

Ring and sync on a channel use the preceding channel of the same chip as their source (channel 3 for channel 1).

### Centre placement

`center: true` mirrors a voice onto the same channel of the paired SID (`sidN` and `sidN+4` in a layout);
`center: { sid, channel, level }` names the mirror explicitly. The mirror channel must be unscored. Both copies restart
with TEST and are written one after the other, so they start in phase. Both are scaled by the level 0.75 unless
`level` (1..15) is given. `ONE-SIDE` reports a hard-panned bass, lead or drum voice without a mirror or unison copy.

### Echo, unison and follower voices

A voice with `echo`, `unison` or `follow` copies the notes of another voice (its source) onto its own channel. It has
no `patterns`, and the timeline names only the source.

| Field | Range | Default | Meaning |
| --- | --- | --- | --- |
| `echo.voice` | voice ID | required | Source voice. |
| `echo.delay`, `echo.delay_beats` | 1..65535 frames; 1/64..64 beats | one is required | Delay of the copy. `delay_beats` follows tempo and swing. |
| `echo.volume` | 0..1 | required | Scales the copy's sustain. |
| `echo.adsr`, `echo.detune` | ADSR; -100..100 cents | source ADSR; 0 | Envelope and tuning of the copy. |
| `unison.voice`, `unison.detune` | voice ID; -100..100 | required; 5 | A copy that starts on the same call, detuned. |
| `follow.voice` | voice ID | required | Source voice; a follower may follow a copy; cycles are errors. |
| `follow.delay`, `follow.delay_beats` | 0..65535 frames; 0..64 beats | 0 | Delay. |
| `follow.transpose` | -48..48 | 0 | Semitones. |
| `follow.instrument`, `follow.level` | instrument; level | source note's instrument; source voice's level | Own sound of the follower. |
| `follow.detune` | -100..100 cents | 0 | Added to the source voice's detune. |

- A follower does not copy kit letters, drum steps, built-in drums, notes of a `role: drums` voice or the hidden notes
  of a `source_note`. It takes timing, ties, legato, glides and chord arpeggios from the source.
- A copy that a delay moves past the end of the song is cut, except at the end of a score with
  `end: { release: true }`, whose tail waits for it.
- Zero-detune unison with a TEST hard restart on another SID mirrors a voice without a reserved channel (see the
  [explicit SID list example](#example-explicit-sid-list)).

### CPU budget

The player must finish each call within one call period: a video frame divided by `speed`, less the time the
program itself needs. The compiler computes a static upper bound per call; when that exceeds the budget it runs the player on its 6502
emulator over the whole song and one loop and accepts the score if the worst call plus 50 cycles fits (scores with
several songs, effects, samples or tracks use the bound only). Otherwise the score needs `cpu: turbo`, which makes the
PRG request a faster CPU on Ultimate hardware (`U64 Turbo Registers` / `C64U Turbo Registers`) and wait until it
measures more than about 1.5 MHz. Without turbo hardware such a PRG returns to BASIC without playing. The compile
result reports `worstCaseCyclesPerCall`.

## Songs

`songs` holds 1 to 32 songs that share the instruments, voices, patterns, named sections and effects.

| Song field | Type, range | Default | Meaning |
| --- | --- | --- | --- |
| `name` | 1..32 characters, unique | required | Song name. |
| `timeline` | timeline entries | required without `tracks` | The song's arrangement. |
| `tracks` | as [tracks](#tracks) | none | Per-voice order lists instead of a timeline. |
| `loop` | `true`, `false`, section name, or 1-based entry | `true` | `false` plays once, fades out and stops. |
| `tempo`, `speed` | as the document | document value | The song's tempo and speed. |

- With `songs`, the document has no top-level `timeline`, `loop_to`, `end`, `length_bars`, `samples.voices` or
  `samples.triggers`. Songs × voice channels (3 per SID) is at most 255.
- Song 0 is the default. A PRG plays song 0, or the song given with `sidsource compile --song n`. A PSID records the song
  count and takes the song in A at init. A game build's `init` takes the song in A; an index past the last song plays
  song 0. `init` resets the player, so any song can start at any time.
- Lint: `UNUSED-PATTERN`, `UNUSED-SECTION` and `SONG-SILENT` report patterns or sections that no song plays and songs
  that play nothing.

## Effects

`effects` maps up to 32 names (letters, digits, underscore; not starting with a digit) to sound effects that a program
starts over the music. An effect takes one voice of the first SID for its steps, while the music keeps running in a
shadow copy of that voice; when the effect ends, the music's registers are copied back.

| Field | Type, range | Default | Meaning |
| --- | --- | --- | --- |
| `priority` | 0..15 | required | A new effect replaces a running effect of strictly lower priority. |
| `voices` | 1 to 3 distinct channels 1..3 | `[1, 2, 3]` | Channels of the first SID the effect may take. A centred voice's channel cannot be listed. |
| `steps` | 1..255 steps | required | The sound. |

| Step field | Type, range | Meaning |
| --- | --- | --- |
| `freq` | note, 1..3848 Hz, or text such as `"880Hz"` | Frequency. Required in the first step. |
| `wave` | `pulse`, `saw`, `tri`, `noise`, or a combination | Waveform. |
| `pulse` | fraction 0 < x ≤ 1, or 1..4094 | Pulse width. |
| `adsr` | four values 0..15 | Envelope. |
| `gate` | boolean | Gate bit. |
| `filter` | `off`, `keep` | `off` takes the voice out of the filter until a step says `keep` or the effect ends. |
| `wait` | 1..255 | Player calls the step lasts; default 1. |

A step writes only the fields it names. The first step starts from `wave: pulse`, `pulse: 0.5`,
`adsr: [0, 0, 15, 0]`, `gate: true`, and restarts the envelope.

**Starting an effect.** Entry `sfx` with A = effect index (the position in `effects`, from 0) and Y = channel 1..3 or
`$FF` for any allowed channel. It returns carry clear when the effect starts. The voice chosen is the lowest free
allowed channel; else the channel of the lowest-priority running effect, if it is strictly lower; else the channel
already running the same effect; else the request is rejected. The first step plays in the next player call.

- PRG: `sfx` is at `$0816`, so `POKE 780,<index>: POKE 782,255: SYS 2070` starts an effect from BASIC.
- Game build: `origin+9` is `jmp sfx`; the symbol files name each effect as `sidsource_fx_<name>`.
- PSID: the music plays; PSID has no way to call `sfx`.
- `init` and `stop` cancel running effects. A song that plays once ends its effects with it.
- With effects, the budget estimate grows by up to 931 cycles per call (1066 with `filter: off`).

## Player options

`player` accepts only `soft_start`, `idle_writes`, `steady_writes` (1.8), `gate_first` (1.8), `gate_last` (1.8), `write_order` (1.8), `write_gap` (1.8), `fast_irq` (1.8), `raster_line` (1.8), `start` and `init`.

| Field | Type | Default | Meaning |
| --- | --- | --- | --- |
| `soft_start` | boolean | true | `true` raises the chip volume from 0 one step per frame at start-up; `false` writes the song volume in the first call. |
| `idle_writes` | `true`, `false`, `control` | true | What the player writes for a voice that has not played a note yet: all its registers, none, or only its control register. |
| `steady_writes` | boolean (1.8) | false | `true` collects the register values of a player call and writes them together at the start of the next call. Each register is then written at the same time in every call, so that an attack about as long as its note always reaches the same level. The sound starts one call later. It costs about 200 cycles per SID and call, and cannot be combined with `samples` or with `idle_writes: false` or `control`. |
| `gate_first` | boolean or `release` (1.8) | false | `true` writes the control register of a voice before its envelope, `false` after it. `release` writes it first only when the gate goes off, and needs `steady_writes`; which order keeps a release from beginning up to 33 ms late depends on the envelopes before and after. With `false`, a note whose release is slower than the one before can start up to 33 ms late, because the envelope counter of the SID then misses its attack. A hard restart avoids that too. With `true`, the attack starts with the envelope of the note before for a few cycles. With `soft_start: true` and without `steady_writes`, the player writes the control register first also when this field is false. |
| `gate_last` | boolean (1.8) | false | Needs `steady_writes`, and cannot be combined with `gate_first: true`. `true` writes the control register of a voice after its frequency and pulse width, about 50 cycles behind its envelope instead of 16. Until the gate comes, the envelope counter of the SID runs at the new release rate. In 50 cycles it passes the 32 cycles of an attack of 1, so a note with that attack and a release of 2 or more begins about 33 ms late, also after a hard restart. Many tunes write their registers in this order, and their notes sound so. |
| `write_order` | list (1.8) | `[1, 2, 3, filter]` | Needs `steady_writes`. The order in which a call writes the voices of each SID; `filter` stands for the filter and the volume and comes first or last. Two voices whose notes start in one call are 60 to 80 cycles apart for each place in the list, which shifts their waves against each other. `[filter, 3, 2, 1]` is the order of tunes that copy the registers from the last to the first. With several SIDs, a list of all voices such as `[3, 6, 2, 5, 1, 4, filter]` writes the same voice of both SIDs one after the other: two SIDs that play the same note then differ by only 63 cycles, and noise that both play stays in step more often. |
| `write_gap` | 80..600 cycles (1.8) | none | Needs `steady_writes`. The time from the writes of one voice to those of the next in a call; without it they follow each other after about 50 to 80 cycles. Two voices that start the same note in one call are that far apart, so the value decides which of their overtones add up and which cancel. That is heard most in a high drum that two SIDs play together: 200 cycles are half a wave at 2,460 Hz. Each voice but the last takes this time in every call. |
| `fast_irq` | boolean (1.8) | false | For a standalone PRG with a regular `call_rate` of at least 200 Hz, return from the music interrupt without the BASIC keyboard and clock routines. This leaves more of each period for music. During playback BASIC keyboard input and the jiffy clock are suspended. Use stock-clock playback without samples. A SID file has no such interrupt handler, so SID export refuses this field. |
| `raster_line` | integer, 0..35 or 251..301 (1.8) | none | Needs `steady_writes`. A standalone PAL PRG starts each call from the VIC-II raster interrupt on this border line. The compiler runs the player in its emulator over the song and checks that the last SID write of every call comes before line 48, the first line that can be a text badline; the error names the field that costs the most time. With `tracks` whose voices loop on their own periods, and songs of more than 100,000 calls, it adds up the longest waits instead, which can reject a score that would fit. Sprite DMA is not counted. Use once-per-frame playback on one to three SIDs with the stock CPU clock. An NTSC machine uses ordinary CIA timing. SID files and game images leave call timing to the host and cannot use this field. |
| `init` | 1 to 32 `{ reg, value }` | none | Writes that `init` makes after clearing the SID. |
| `start` | 1 to 8 lists of 0 to 32 `{ reg, value }` | none | The first player calls write only these registers (an empty list writes nothing); the song starts in the next call. |

For layered noise on two SIDs, write the matching channels consecutively with `write_order: [1, 4, 2, 5, 3, 6, filter]`
and choose a border line such as `raster_line: 260`. On a normal PAL text screen the VIC-II has no text badline
between those writes. Sprite DMA can still delay the CPU if sprites are enabled.

`reg` is `$D400` to `$D418` of the first SID; `value` is 0..255. Start writes to `$D418` are not scaled by the soft
start; with `soft_start: true` the ramp then starts from 0 in the first song call.

`tuning` replaces entries of the player's note table:

| Field | Type, range | Meaning |
| --- | --- | --- |
| `cents` | -100..100 | Shifts every note. |
| `registers` | map note C0..B7 → 1..65535 or `$hhhh` | Exact frequency register values for single notes, for the clock of `mode`. Arpeggios, wavetable notes and vibrato use the same table. |

`global_table` is a table for the chip-wide registers `$D415`-`$D418`, one step per `calls` player calls:

| Field | Type, range | Meaning |
| --- | --- | --- |
| `steps` | 1 to 2048 steps; since 1.8 up to 8192 | Steps in order. In a 1.8 score, equal steps and repeated passages of a long table are stored once, so a table that repeats itself needs little memory. |
| `loop` | zero-based step | After the last step the table continues here; without it the last values hold. |
| step `d415`, `d416`, `d417`, `d418` | 0..255 | Sets the register at the start of the step. |
| step `d416_add` | -255..255 | Adds to `$D416` in every call of the step, modulo 256; excludes `d416`. |
| step `calls` | 1..255 | Duration; default 1. |

The first step sets every register that any step names. The table owns those registers, so filter tables and filter
settings no longer write them. It runs from the first call after `player.start`; `init` restarts it and a song loop
does not. A table with `d418` needs `soft_start: false`, and in 1.7 no `samples`; in 1.8 samples in the
volume register take the filter mode of the table, and its volume applies between the samples. `global_table` excludes `songs` and `effects`.

The table of the score supports one SID. In a 1.8 score with several SIDs, each entry of the `sids` list can have its own
`global_table` with the same fields:

```yaml
sidsource: 1.8
title: One filter sweep per SID
tempo: 120
player: { soft_start: false, steady_writes: true, gate_first: release, gate_last: true, write_order: [filter, 3, 2, 1], write_gap: 200, raster_line: 260 }
sids:
  - id: left
    address: $D400
    global_table: { steps: [{ d416: 20, d417: 0xf1, d418: 0x1f }, { d416_add: 2, calls: 60 }, { d416_add: -2, calls: 60 }], loop: 1 }
  - { id: right, address: $D420 }          # no table: filter and volume as usual
instruments:
  saw: { waveform: saw, adsr: [0, 9, 9, 4] }
voices:
  - { id: 1, instrument: saw, patterns: { a: { length: 1, groove: [C2, C3, G2, C3] } } }
  - { id: 4, instrument: saw, patterns: { a: { length: 1, groove: [E4, G4] } } }
timeline:
  - { bars: 4, layers: { v1: a, v4: a } }
```

## CIA2 digis

**c64bridge.** Never send raw PCM through tool arguments beyond a few hundred samples. <!-- A:SWV-275 -->
A `file:` source read by the server follows the [host path and size rules](../../doc/hardening-behavior.md) in place of the command line's `--allow-dir` rule. <!-- A:SWV-276 -->

To preview a sample, use `c64_sidsource` with `op: sample_render` and optional `definition`, `rate` and `outputDir`. <!-- A:SWV-277 -->
It defaults to a kick at 4,000 Hz and writes its quantized output as a mono WAV under `artifacts/samples`. <!-- A:SWV-278 -->
Pass its returned `outputPath` as `wavPath` to `c64_sound` with `op: analyze` to analyze the file without recording from a device. <!-- A:SWV-279 -->

`samples` plays 4-bit samples through the volume register of a SID, timed by CIA2 timer A (NMI). It needs PRG output or a SID file, which is then
an RSID; a game build has no samples.
A score of samples alone has `voices: []`.

| Field | Type, range | Meaning |
| --- | --- | --- |
| `rate` | 16..8000 Hz, integer | Base sample rate; up to 10000 Hz with `method: volume_fast` (since 1.8). |
| `defs` | map name → definition, at most 255 | Samples. |
| `voices`, `triggers` | lists of schedule entries, at most 255 each | Schedules on the song timeline (not with `songs`). |

A definition has exactly one source:

| Source | Parameters |
| --- | --- |
| `synth` | `layers` (1..16 oscillators), or one oscillator's fields directly: `osc` `sine` (default), `triangle`, `square`, `saw`, `noise`; `freq` Hz or note (default 440); `to` (exponential sweep target); `ms` (default 160); `gain` 0..16 (default 1); `duty` (default 0.5). Whole-sound fields: `env: { a, d, s, r }` (ms, sustain 0..1), `notes: "C4:120 E4:120 r:60"` (note:ms), `formant` `a` `e` `i` `o` `u` (default oscillator then `square`), `lp`, `hp` (Hz), `drive` 0..32, `crush` (bits, or `{ bits, rate }`), `seed`. At most 120 s. |
| `file` | WAV (8/16/24-bit PCM or float32, mono or stereo), or raw `.u8` / little-endian `.s16` with `file_rate`. Relative to the score; at most 16 MiB. |
| `kit` | `kick`, `snare`, `clap`, `hat`, `tom`, `zap`. |
| `b64` (alias `base64`), `hex` | Exact volume nibbles: each byte two samples (high nibble first), each hex digit one sample. |

Conversion fields for `synth`, `file` and `kit`: `trim: true` (skip quiet edges), `gain_db` (replaces peak
normalisation), `dither` `none`, `tpdf` or `shaped` (default). `loop: true` repeats the sample until its trigger's
`length_beats` ends.

| Schedule field | Meaning |
| --- | --- |
| `sample` | Definition to play (or a source given inline). |
| `sid` | Target SID ID; default the first. |
| `at` | Zero-based player calls. |
| `bar`, `beat` | Bar and beat, both from 1. |
| `at_beat` | List of zero-based beats from the song start, or `{ bar, beat }` items. |
| `pattern` | `{ steps, map, from_bar, to_bar, every }`: `steps` divides each bar; `map` maps step letters to definitions; `.` rests. |
| `pitch` | -48..48 semitones; changes the timer period. |
| `length_beats` | Duration of a looping sample. A one-shot sample cannot use it. |

Exactly one schedule (`at`, `bar`/`beat`, `at_beat`, `pattern`) per entry. A digi voice `{ id: d1, digi: <sid>,
patterns }` plays `drums` patterns whose kit entries are `sample:<name>`, from the timeline like any voice, exempt from
transposition. A later trigger replaces a sample on the same SID; all SIDs share one CIA2 timer, so overlapping samples
that need different periods are errors.

Cost: one NMI per sample. With samples on one SID it takes 92 to 116 cycles; with samples on several SIDs, 69
cycles plus 74 per SID. Each SID that plays a looping sample adds 46 cycles, and each SID that plays a sample of more
than 65,536 samples adds 15. The compiler reports the peak as `digiWorstCaseCyclesPerNmi` and rejects a rate whose
sample period is shorter than the peak plus 7 cycles: at 8 kHz on PAL (123 cycles per sample) one SID fits with
nothing to spare. The data takes `ceil(samples / 2)` bytes per definition (2,000 bytes per second at 4 kHz). The NMI writes the low nibble of `$D418` and
keeps the filter mode bits, so every voice of that SID is affected; `DIGI-SHARED` reports pitched voices on a digi SID.
Disable other users of CIA2 timer A (such as RS-232) before starting the PRG. On an UltiSID, set **Digis Level** to a
value other than Off.

## Ultimate Audio sampler

`sampler` plays 8- or 16-bit samples from the REU through the Ultimate Audio sampler of the C64 Ultimate, the
Ultimate 64 family and the U2+ family (registers `$DF20`-`$DFFF`): 7 hardware voices with volume, pan, rate and loop
each. PRG and game output only. The PRG detects the sampler and the REU at start-up and plays the SID voices alone when
either is missing. Device settings: `Map Ultimate Audio $DF20-DFFF` enabled, `RAM Expansion Unit` enabled and large
enough for the bank, `Vol Sampler L/R` not off. `doc/ultimate-sampler.md` of the sidsource repository describes
the player and the hardware.

| Field | Type, range | Default | Meaning |
| --- | --- | --- | --- |
| `target` | `c64u`, `u64e2`, `u64`, `u2plus`, `u2`, `u2plusl` | `c64u` | Device whose sample clock sets the dividers. |
| `bank.base` | 0..0xFFFFFF | 0 | REU offset of the sample bank. |
| `bank.load` | `embed`, `external` | `embed` | `embed`: the PRG copies the bank into the REU. `external`: the program that runs the music loads it; `compile` writes `<name>.ua.bin` and `<name>.ua.json`. A game build needs `external`. |
| `max_cents` | 0..100 | 5 | Largest pitch error of a played note before compilation fails. |
| `defs` | map, 1..255 definitions | required | Samples. |
| `instruments` | map name → instrument | none | Sampler instruments. |

A definition has one source, `file` (WAV, or `.u8` / `.s16` with `file_rate`), `synth` (as for digis) or `kit`, and:

| Field | Range | Default | Meaning |
| --- | --- | --- | --- |
| `bits` | 8, 16 | 8 | Stored resolution. |
| `rate` | 1000..48000 Hz | source rate up to 48000 (`kit` 32000) | Stored rate; required for `synth`. |
| `root` | note with optional cents (`A4`, `A4+12c`), or MIDI number | none | Pitch of the stored sample; needed to play notes. |
| `gain_db` | -96..48 | 0 | Gain. |
| `normalize` | boolean | false | Peak normalisation. |
| `trim` | `true` or `{ start_ms, end_ms }` | none | Cut silence or a range. |
| `loop` | `true` or `{ start, end }` | none | Loop, in samples of the source before trimming, end exclusive. |
| `dither` | `none`, `tpdf` | `tpdf` for 8-bit | Quantisation dither. |

A sampler instrument (`instruments.<name>`, used as `sample:<name>`; a definition name works as an instrument with the
defaults):

| Field | Range | Default | Meaning |
| --- | --- | --- | --- |
| `sample` or `zones` | definition, or 1..128 `{ sample, lo, hi }` | required | Sample, or samples by note range (inclusive, not overlapping; `lo`/`hi` default 0 and 127). |
| `volume` | 0..63 | 32 | 32 plays the stored level. |
| `pan` | 0..15 | 8 | 0 left, 7-8 centre, 15 right. |
| `env` | `{ a, d, s, r }`: ms up to 60000, sustain 0..1 | none | Volume envelope, updated once per player call. |
| `release` | `stop`, `play_out` | `stop` | `play_out` leaves the loop at the end of a looped note and plays the rest. |
| `choke` | group name | none | A hit stops the sounding hits of the other voices of the group. |
| `cut_ms` | 0..40 | 0 | Volume ramp before a cut. |
| `transpose` | -48..48 | 0 | Semitones. |

A sampler voice is `{ id: u<n>, sampler: <0..6> | [list], instrument: sample:<x>, patterns }`. The lists of all
sampler voices are disjoint. With several hardware voices, a hit at beat `b` takes voice `pool[floor(4 × b) mod n]`.
Patterns are `groove` and `drums` (kit entries `sample:<name>`). Pitched notes set the divider from `root`; drum hits
play at the stored rate. Per note: `len`, `level` (scales `volume`, 15 = unchanged), `accented` (× 1.25), `vol`
(0..63, or `{ from, to }` over the note) and `pan` (0..15, or `{ from, to }`). At the song end and the loop every voice
stops.

A PSID is refused; `sidsource compile --no-sampler` (compile option `sampler: "off"`) builds the SID-only PSID. `render`
models the sampler and mixes it with the SID part; `trace` and `verify` include the sampler writes.

## Asset libraries

A score can import instruments, patterns and effects from library files. Imports are resolved before parsing, so a
score with imports compiles to the same bytes as the score with the items written out.

A library file has `sidsource`, `library`, optional `imports`, and the maps `instruments`, `patterns`, `effects` and
`tables`. It has no voices, timeline or SID map. All `library` and `provenance` fields are required:

| Field | Meaning |
| --- | --- |
| `library.name` | Letters, digits, `.`, `-`, `_`; at most 64 characters. |
| `library.version` | `major.minor.patch`. |
| `library.licence` | SPDX identifier or expression. |
| `library.provenance` | `{ author, source, created }`: author, a URL or `original`, and a date. |

An import is `{ as, from, version, sha256, effects }`:

| Field | Meaning |
| --- | --- |
| `as` | Namespace: letters, digits, underscore. `lib` is reserved. |
| `from` | Path relative to the importing file, or `pkg:<package>/<file>` (looked up in `node_modules`). |
| `version` | Range: `1.2.3`, `^1.2.0`, `~1.2.0`, `1`, `1.x`, `>=1.0.0 <2.0.0`, alternatives with `\|\|`. |
| `sha256` | Pin: 64 hexadecimal digits, the SHA-256 of the library's canonical text and of the pins of its own imports. |
| `effects` | Effect names of the library to include. |

- The score refers to `drums.snare` as an instrument and to `drums.beat` as a pattern in a layer
  (`layers: { v3: drums.beat }`); a library's own imports are reached as `drums.base.kick`. An included effect is named
  `drums_pew`. Only items that the score refers to are included.
- A score name that equals a library item, and two imports with the same `as`, are errors.
- Paths must stay inside the score directory or a directory given with `--allow-dir`. Absolute paths and URLs are
  errors; the compiler never reads from the network. Limits: 16 levels, 64 files, 256 KiB per file, 2 MiB in total.
  Cycles are errors: `import cycle: libs/a.yaml -> libs/b.yaml -> libs/a.yaml`.
- `sidsource lock <score>` writes the `sha256` of every import into the score. `sidsource bundle <score> -o <dir>` writes
  the score, its libraries and its `file:` samples into one directory that compiles offline.

## Fields since 1.8

Everything in this section needs `sidsource: 1.8`. A score that declares 1.7 and uses one of these fields or notations is
rejected with a message that names it: `$.instruments.a.extends: extends need sidsource: 1.8; change the version in the
first line`. The JSON Schema does not depend on the version of a score, so it accepts the fields in a 1.7 score too.

A 1.7 score keeps its sound when its header is changed to 1.8, with one difference: vibrato, slides, portamento and bends
also apply on wavetable steps that follow the played note (`+0`, `+7`), where 1.7 holds the pitch of the step.

### Instruments that extend others

`extends: <instrument>` takes every field that the instrument does not write from another instrument of the score or a
built-in one. Chains are allowed, cycles are an error. A field replaces the inherited one as a whole, and a new
`wavetable` also drops the inherited `loop`.

```yaml
sidsource: 1.8
title: One bass, three colours
tempo: 118
sids: [{ id: sid1, address: "$D400", model: "8580", filter: { owner: v1, route: [1] } }]
instruments:
  bass: { waveform: saw, adsr: [0, 7, 8, 2], hard_restart: { test: true } }
  round: { extends: bass, waveform: tri }
  acid: { extends: lib:filter_bass, adsr: [0, 5, 6, 2] }
voices:
  - id: 1
    instrument: bass
    patterns: { a: { length: 0.5, groove: "D2 D2 D3@round D2 F2@acid F2 A1@acid C2@round" } }
timeline: [{ bars: 2, layers: { v1: a } }]
```

### Ramps and slow steps in pulse and filter tables

| Step field | Type, range | Meaning |
| --- | --- | --- |
| `to` | a width as `set`, or a cutoff as `cutoff` | A ramp from the current value that ends on this one. Needs `frames` (1..4096); a filter step also takes `resonance`, `type` and `route`. |
| `curve` | `linear`, `exp`, `ease` | Shape of the ramp: even (default), fast at the start, or slow at both ends. The curves consist of at most five straight parts. |
| `every` | 1..31 | With `add` and `frames`: adds on every n-th frame, for changes slower than one unit per frame. |
| `add`, `set` with a fraction | such as `add: 64.5` | In pulse tables: the player adds up the fraction in units of 1/256, so that a sweep keeps its exact speed. A `set` step starts the fraction again. |

The first ramp needs a known start: a `set` or `cutoff` step before it, or the `pulse_width` of the instrument. A table
that loops to a ramp ends on the value it started from: `end on 1000, or loop to a set step, so that the cycle does not
drift`. A cutoff in Hz needs the SID `model`. A ramp counts as several table steps.

```yaml
sidsource: 1.8
title: Slow colours
tempo: 84
sids: [{ id: sid1, address: "$D400", model: "8580", filter: { owner: v1, route: [1] } }]
instruments:
  pad:
    waveform: pulse
    adsr: [9, 6, 11, 9]
    pulsetable: { reset: false, loop: 1, steps: [{ set: 0.5 }, { to: 0.15, frames: 180, curve: ease }, { to: 0.5, frames: 180, curve: ease }, { add: -2.25, frames: 60 }, { add: 2.25, frames: 60 }] }
    filtertable: [{ cutoff: 300Hz, type: lowpass, resonance: 9 }, { to: 2.4kHz, frames: 90, curve: exp }, { to: 900Hz, frames: 200, curve: linear }, { add: -1, frames: 120, every: 4 }]
voices:
  - { id: 1, instrument: pad, patterns: { a: { length: 4, groove: "D3 F3 A3 E3" } } }
timeline: [{ bars: 4, layers: { v1: a } }]
```

### Pulse width that runs on across notes

`continue: true` in a `pulsetable` keeps the pulse width of the voice when a note starts, instead of setting the
`pulse_width` of the instrument. The table itself starts again, so its `add` steps go on from the width that the note
before left, also when that note used another instrument. A first step with `set` still sets the width. `reset: false`
differs from this: it keeps the position in the table, and only while the instrument stays the same, but not the width.
The attack sets `pulse_width`, and the step that is due goes on from there. Give both to keep the width and the position.

A voice starts at width 0, so begin a part with a note whose instrument sets the width, and use `wrap: true` for a
movement in one direction. A ramp (`to`) needs a `set` step before it in such a table.

```yaml
sidsource: 1.8
title: One long sweep
tempo: 132
instruments:
  start: { waveform: pulse, adsr: [0, 6, 6, 1], pulse_width: 0.1, pulsetable: [{ set: 0.1 }, { add: 24, frames: 250 }] }
  pluck: { waveform: pulse, adsr: [0, 6, 6, 1], pulsetable: { continue: true, wrap: true, steps: [{ add: 24, frames: 250 }] } }
  stab: { waveform: pulse, adsr: [0, 4, 0, 1], pulsetable: { continue: true, wrap: true, steps: [{ add: 24, frames: 250 }] } }
voices:
  - { id: 1, instrument: pluck, patterns: { a: { length: 1, groove: "A2@start A2 C3@stab A2 E3 A2@stab G2 A2" } } }
timeline: [{ bars: 4, layers: { v1: a } }]
```

### Noise combined with a waveform

A wavetable step can select noise together with other waveforms: `noise+tri`, `noise+saw`, `noise+pulse`,
`noise+tri+saw`, `noise+tri+pulse`, `noise+saw+pulse` and `noise+tri+saw+pulse`. The voice is then almost silent, and the
noise generator is emptied: plain `noise` stays silent until a step with `test: true` has filled it again. Drum sounds use
this to cut a hit off faster than any release. The instrument field `waveform` does not accept these names.

```yaml
sidsource: 1.8
title: Cut drums
tempo: 126
instruments:
  snare: { waveform: tri, adsr: [0, 8, 0, 2], hard_restart: { frames: 2, test: true }, wavetable: [{ wave: noise, note: C6, frames: 3 }, { wave: noise+tri, note: G4, frames: 2 }, { wave: noise+saw, frames: 1 }, { wave: noise+pulse, frames: 1 }, { wave: none, test: true, frames: 1 }, { wave: noise, note: C5, frames: 2 }, { wave: noise+tri+saw, frames: 1 }] }
  clap: { waveform: tri, adsr: [0, 6, 0, 2], hard_restart: { frames: 2, test: true }, wavetable: [{ wave: noise, note: A5, frames: 2 }, { wave: noise+tri+pulse, frames: 1 }, { wave: noise+saw+pulse, frames: 1 }, { wave: noise+tri+saw+pulse, frames: 1 }] }
voices:
  - { id: 3, instrument: snare, patterns: { a: { length: 1, groove: "C4 C4@clap C4 C4@clap" } } }
timeline: [{ bars: 2, layers: { v3: a } }]
```

### Chords on one channel

`C4:m7` plays a chord arpeggio with the instrument of the voice, `C4:m7@pluck` with another one; without a quality
(`C4:`) it is a major chord. The qualities are those of the [chord symbols](#pattern-text). In a note object,
`{ note: C4, chord: m7 }` or `{ note: C4, chord: [0, 3, 10] }` with 1 to 32 semitones. A wavetable step
`note: chord` marks where the tones play:

| Step field | Type, range | Default | Meaning |
| --- | --- | --- | --- |
| `note: chord` | | | One step per chord tone, each for the `frames` of the step. A note without a chord plays its own pitch. |
| `order` | `up`, `down`, `updown` | `up` | Order of the tones. |
| `octaves` | 1..4 | 1 | Repeats the chord in higher octaves. |

A chord step at the end of the table repeats. An instrument without a chord step plays its wavetable first and then
cycles through the tones; with a `loop` or a jump it needs one: `the wavetable of keys loops and has no chord step`. A chord on
a slurred note changes the tones without a new attack.

```yaml
sidsource: 1.8
title: Broken chords
tempo: 104
instruments:
  keys: { waveform: pulse, pulse_width: 0.4, adsr: [0, 8, 5, 4], wavetable: [{ wave: noise, note: C7 }, { wave: pulse, note: chord, frames: 2 }] }
  harp: { extends: keys, wavetable: [{ wave: tri, note: chord, frames: 3, octaves: 2, order: updown }] }
  bells: { extends: keys, wavetable: [{ wave: tri, note: chord, frames: 4, order: down }] }
  organ: { extends: keys, wavetable: [{ wave: saw, note: chord, frames: 1, order: up }] }
voices:
  - id: 1
    instrument: keys
    patterns:
      a: { length: 2, groove: ["D4:m7 G3:7 | C4:maj9@harp", { note: F3, chord: [0, 4, 11, 16], inst: bells }, "| (A3:m D4:m) |", { note: E4, chord: sus4, inst: organ }, "C4:"] }
timeline: [{ bars: 4, layers: { v1: a } }]
```

### Drum attacks and changes for one note

| Notation | Meaning |
| --- | --- |
| `k&C2`, `k&C2@bass` | Plays the attack of kit letter `k` (or of an instrument, `lib:kick&C2`) and then the note, on one channel. The envelope is that of the note's instrument. |
| `hit: k`, `hit: { inst, frames }` | The same as a field of a note object. `frames` (1..64, default 8) limits the attack. |
| `with: { ... }` | Instrument fields that are replaced for this note. |

A `legato` note has no attack, so it takes neither `hit` nor `with`; `set` changes a held note.

```yaml
sidsource: 1.8
title: Kick and bass on one voice
tempo: 122
kit: { k: "lib:kick", s: "lib:snare" }
instruments: { bass: { waveform: saw, adsr: [0, 6, 9, 2] } }
voices:
  - id: 1
    instrument: bass
    patterns:
      a: { length: 0.5, groove: ["k&A1 A1 A2 A1", { note: C2, hit: { inst: s, frames: 6 } }, "A1", { note: G1, with: { waveform: pulse, pulse_width: 0.2 } }, { note: A1, hit: k }] }
timeline: [{ bars: 2, layers: { v1: a } }]
```

### Cents and register steps in wavetables

A wavetable step takes `cents` (-100..100), an offset from its pitch, and `add` (-32768..32767), which is added to the
frequency register on every frame of the step. `add` continues from the step before it and excludes `note`, `reg`,
`slide_to` and `cents`.

```yaml
sidsource: 1.8
title: Falling toms
tempo: 110
instruments:
  tom: { waveform: tri, adsr: [0, 9, 0, 0], wavetable: [{ wave: noise, note: C6 }, { wave: tri, note: "+0", cents: 20, frames: 2 }, { wave: tri, add: -60, frames: 14 }] }
voices:
  - { id: 1, instrument: tom, patterns: { a: { length: 0.5, groove: "C4 C4 A3 A3 F3 F3 D3 -" } } }
timeline: [{ bars: 1, layers: { v1: a } }]
```

### Cents: quarter tones, scales and detuned instruments

A note takes an offset in cents behind its name, from `-100c` to `+100c`; the note field `cents` means the same. An
instrument field `detune` shifts all its notes. `tuning.cents` with note names retunes these names in every octave.
The offsets add up. Vibrato, glides, arpeggios and chords work on such notes as on any other.

```yaml
sidsource: 1.8
title: Quarter tones
tempo: 96
tuning: { cents: { B: -50 } }
instruments:
  reed: { waveform: pulse, pulse_width: 0.3, adsr: [2, 4, 11, 4], detune: 4, vibrato: { depth: 0.2, rate: 5, delay: 12 } }
voices:
  - id: 1
    instrument: reed
    patterns:
      a: { length: 0.5, groove: "D4 E4-50c F4 G4 | A4 B4 C5 ~" }
timeline: [{ bars: 2, meter: 2/4, layers: { v1: a } }]
```

The player stores each used offset with the semitones from its lowest to its highest note and has room for 160 such
pitches. `tuning.cents` with note names takes none of them, so use it for the scale and note cents for the exceptions.

### Lengths, tuplets and fractions

These notations work in grooves; a motif keeps its plain tokens. In pattern text `*n` behind a note, rest or tie is its length in steps of the pattern (`length`): `C4*3`, `-*2`,
`E4*1.5`, `D4*1/2`. `[ ]` puts its notes into one step in equal parts, and `[ ]*2` into two steps. Tuplets nest.
`length` and `len` take fractions such as `1/3`. A decimal that rounds one, such as `0.333`, counts as the fraction.

```yaml
sidsource: 1.8
title: Tuplets
tempo: 120
instruments: { lead: { waveform: saw, adsr: [0, 5, 8, 3] } }
voices:
  - id: 1
    instrument: lead
    patterns:
      a: { groove: "[C5 D5 E5] G4*1.5 A4*1/2 [B4 C5 D5 E5 F5] | [E5 D5 C5]*2 (C5 B4)" }
      b: { length: 1/3, groove: "C4 E4 G4 C5 G4 E4 F4*3 G4*3" }
timeline: [{ bars: 3, layers: { v1: a b } }]
```

### Time signatures

`meter` takes 1 to 32 over 2, 4, 8 or 16. `groups` states the accents; without it a metre in eighths or sixteenths has
groups of three, or of two with a last group of three.

```yaml
sidsource: 1.8
title: Eleven eighths
tempo: 220
meter: { sig: 11/8, groups: [2, 2, 3, 2, 2] }
instruments: { oud: { waveform: tri+pulse, adsr: [0, 8, 0, 0] } }
voices:
  - { id: 1, instrument: oud, patterns: { a: { length: 0.5, groove: "D4! E4 F4! G4 A4! G4 F4 E4! F4 D4! ~ |" } } }
timeline: [{ layers: { v1: a } }]
```

### Swing and feel

`swing` of a voice, or of a pattern with a groove or drums, replaces the swing of the song for it, from 0.25 to 0.75; 0.5 is even, and lower values
bring the second note of a pair forward. As for the song, `swing_unit` is the length of one note of the pair. `feel` lists
player calls by which the steps of the pattern sound late (positive) or early (negative), and repeats. The note field
`late` moves one note.

```yaml
sidsource: 1.8
title: Laid back
tempo: 88
kit: { k: "lib:kick", s: "lib:snare", h: "lib:hat" }
instruments: { bass: { waveform: saw, adsr: [0, 6, 9, 2] } }
voices:
  - { id: 1, instrument: bass, swing: 0.62, patterns: { a: { length: 0.25, groove: "C2 - C2 C2 - G1 - C2 - C2 - Bb1 C2 - - -" } } }
  - { id: 2, patterns: { h: { length: 0.25, feel: [0, 2, -1, 1], drums: { steps: "hhhhhhhhhhhhhhhh" } } } }
  - { id: 3, patterns: { d: { groove: ["k", { note: s, late: 2 }, "k", { note: s, late: 3 }] } } }
timeline: [{ bars: 1, layers: { v1: a, v2: h, v3: d } }]
```

### Grace notes, trills, rolls and bends

`{B4 C5}D5` plays grace notes in front of D5; they take their time from it, at most an eighth of a beat each. A mordent or turn
is a group of grace notes. The other ornaments are fields of a note:

| Field | Value | Meaning |
|---|---|---|
| `grace` | note or list of notes | The same as `{ }` in pattern text. |
| `trill` | note, semitones, or `{ to, rate }` | Alternates with the other note; `rate` is in notes per beat (8). Ends on the main note. |
| `roll` | 2..64 | Divides the note into equal strokes. |
| `bend` | `{ to, beats }` or a list | Glides to each `to` in turn, within its `beats`; the last pitch lasts. |

`bend.to` is a note, with cents if wanted, or a number of semitones from the note, such as `-0.5`. A path also continues a
tie: `{ note: "~", bend: ... }`. A glide in beats follows the tempo; `{ to, frames }` stays available for one point.

```yaml
sidsource: 1.8
title: Ornaments
tempo: 100
kit: { h: "lib:hat" }
instruments: { flute: { waveform: tri, adsr: [2, 4, 12, 4], wavetable: [{ wave: noise, note: C7 }, { wave: tri, note: "+0" }] } }
voices:
  - id: 1
    instrument: flute
    patterns:
      a:
        groove:
          - "{B4}C5"
          - { note: B4, grace: [D5, C5] }
          - { note: A4, trill: { to: B4, rate: 6 }, len: 2 }
          - { note: D5, len: 4, bend: [{ to: E5, beats: 1 }, { to: E5, beats: 1 }, { to: D5-40c, beats: 1.5 }] }
  - { id: 2, patterns: { h: { groove: [h, { note: h, roll: 3 }, h, { note: h, roll: 6 }] } } }
timeline: [{ bars: 2, layers: { v1: a, v2: h } }]
```

A wavetable step without `note`, or with a note relative to the played one (`+0`, `+7`), keeps vibrato, slide, portamento and
bend. A step with a fixed note does not; a noise attack with a fixed note may stand in front. The lint reports `MOD-DEAD`
when the table ends on a fixed note.

### Staccato

`gate_off` (frames of silence at the end of the note) is also a field of an instrument and of a pattern. The note
overrides the pattern, and the pattern the instrument. A note too short for the shared value keeps one sounding call.

```yaml
sidsource: 1.8
title: Staccato
tempo: 132
instruments: { strings: { waveform: saw, adsr: [1, 4, 10, 2], gate_off: 8 } }
voices:
  - { id: 1, instrument: strings, patterns: { short: { groove: "C4 E4 G4 E4" }, long: { gate_off: 0, groove: "C4 E4 G4 E4" } } }
timeline: [{ layers: { v1: short long } }]
```

### Tempo changes and fermatas

`tempo: { from, to }` of a section changes the tempo over the section; without `from` it starts at the song tempo. The
note field `fermata` makes every voice wait for that many beats at the end of the note; a rest takes it as well.

```yaml
sidsource: 1.8
title: Slowing down
tempo: 120
instruments: { organ: { waveform: pulse, adsr: [1, 0, 12, 4] } }
voices:
  - { id: 1, instrument: organ, patterns: { a: { groove: "C5 B4 A4 G4" }, z: { groove: [F4, E4, { note: D4, fermata: 1.5 }, C4] } } }
  - { id: 2, instrument: organ, patterns: { b: { length: 0.5, groove: "C3 E3 G3 E3 F3 A3 G3 B2" } } }
timeline:
  - { bars: 1, layers: { v1: a, v2: b } }
  - { bars: 1, tempo: { from: 110, to: 60 }, layers: { v1: z, v2: b } }
```

### Slices of a sample

`slices: 8` of a sample definition `loop` defines `loop.1` to `loop.8`, equal parts of it. Only the parts that the score
plays take memory. A definition can also play one part (`slice: 3/8`, or `start_ms` and `end_ms`) and play backwards
(`reverse: true`). With `method: oscillator` the parts keep the zero level and the loudness of the whole recording, so parts that follow one another join without a step.

```yaml
sidsource: 1.8
title: Chopped
tempo: 150
sids: [{ id: main, address: $D400, model: "6581" }]
kit: { p: "sample:loop.1", s: "sample:loop.2", x: "sample:back", h: "sample:half" }
samples:
  method: volume
  rate: 4000
  defs:
    loop: { kit: snare, slices: 2 }
    back: { kit: kick, reverse: true, start_ms: 10, end_ms: 90 }
    half: { kit: hat, slice: 1/2 }
voices:
  - { id: d1, digi: main, patterns: { a: { length: 0.5, groove: "p s h p s p [s s s] x" } } }
timeline: [{ bars: 1, layers: { d1: a } }]
```

### Faster samples through the volume register

`samples.method: volume_fast` plays the same 4-bit samples as `volume` in about half the CPU time, so that three voices of
notes run next to samples of 7 to 10 kHz. It plays samples on one SID, at one rate of 4000 to 10000 Hz, without `pitch`.
The KERNAL is switched off while the song plays; the display stays on.

```yaml
sidsource: 1.8
title: Drums at 8 kHz
tempo: 126
samples:
  method: volume_fast
  rate: 8000
  defs:
    kick: { kit: kick }
    snare: { kit: snare }
  triggers:
    - { sample: kick, at_beat: [0, 2] }
    - { sample: snare, at_beat: [1, 3] }
instruments: { arp: { waveform: pulse, adsr: [0, 6, 9, 2], wavetable: [{ note: "+0" }, { note: "+7" }, { note: "+12" }], loop: 0 } }
voices:
  - { id: 1, instrument: arp, patterns: { a: { length: 0.5, groove: "E3 E3 G3 E3 D3 D3 B2 D3" } } }
  - { id: 2, instrument: arp, patterns: { a: { length: 0.5, groove: "E2 E2 E3 E2 G2 G2 D2 D3" } } }
timeline: [{ bars: 1, layers: { v1: a, v2: a } }]
```

A definition `{ of: name, skip: n }` plays the sample `name` without its first `n` samples and takes no memory for data of
its own. `n` is even. One long recording can so start at many places; the next trigger ends it. The other methods have
`slice` for this, which stores each part.

```yaml
sidsource: 1.8
title: One break, three starts
tempo: 126
samples:
  method: volume_fast
  rate: 6000
  defs:
    break: { synth: { osc: noise, ms: 900, env: { a: 0, d: 300, s: 0.4, r: 200 } } }
    late: { of: break, skip: 1200 }
    tail: { of: break, skip: 3600 }
  triggers:
    - { sample: break, at_beat: [0, 2] }
    - { sample: late, at_beat: [1] }
    - { sample: tail, at_beat: [3, 3.5] }
voices: []
timeline: [{ bars: 1 }]
```

A `volume_fast` or `oscillator` definition may give a list of two to 255 `segments`. Each names an existing one-shot sample
or a `volume_fast` `of` slice. Volume segments need an even number of samples. The interrupt continues at the next segment on the next timer
tick. Referencing the same segment twice reuses its bytes. With `loop: true`, the whole chain repeats until the
trigger's `length_beats` expires. A segment cannot itself be a chain or a looping definition.

An 8-bit or packed oscillator one-shot fades to the rest level over its last 32 values. A segment that another one
follows, also around the loop of its chain, is played without that fade. A sample that is used both ways is stored twice.

```yaml
sidsource: "1.8"
title: "Shared sample sequence"
tempo: 120
samples:
  method: volume_fast
  rate: 4000
  defs:
    low: {hex: "24242424"}
    high: {hex: "bdbdbdbd"}
    rhythm: {segments: [low, high, low, high], loop: true}
  triggers:
    - {sample: rhythm, bar: 1, beat: 1, length_beats: 4}
voices: []
timeline: [{bars: 1}]
```

A volume or packed oscillator segment takes about one byte for two samples, plus an end marker. An 8-bit oscillator
segment takes one byte per sample, plus an end marker. At 4000 Hz that is approximately 2 KB/s of unique 4-bit
data or 4 KB/s of 8-bit data. At 6000 Hz it is approximately 3 KB/s or 6 KB/s respectively. A segmented oscillator
definition plays at its original pitch. The player also needs a small cursor routine
per segment occurrence. The compiler budgets time for these transitions and rejects rates at which its NMI
cannot finish before the next sample.

### Delaying a sample trigger

In a 1.8 score with regular player calls, `samples.triggers` may add `offset_ms` or `offset_cycles` to a
nonoverlapping one-shot played by `volume_fast` or `oscillator`. The offset delays the normal first timer
tick and does not change subsequent ticks or store another copy of the sample. Use a delay shorter than the
player call period. The ordinary processing time of the trigger still applies.

```yaml
sidsource: "1.8"
title: "Delayed drum"
tempo: 125
voices: []
samples:
  method: volume_fast
  rate: 4000
  defs:
    hit: {synth: {osc: sine, freq: 160, to: 55, ms: 90}}
  triggers:
    - {sample: hit, bar: 1, beat: 1}
    - {sample: hit, bar: 1, beat: 2, offset_ms: 5}
    - {sample: hit, bar: 1, beat: 3, offset_cycles: 9852}
timeline: [{bars: 1}]
```

### Samples through an oscillator

`samples.method: oscillator` plays 8-bit samples through the oscillator of one SID voice instead of 4-bit samples through
the volume register. The other voices and the filter are not affected.

| Field | Type, range | Default | Meaning |
| --- | --- | --- | --- |
| `method` | `volume`, `volume_fast`, `oscillator` | `volume` | How samples reach the output. |
| `on_voice` | 1..30 | 3 | With `oscillator`: the voice that plays the samples. When it is also in `voices`, a sample takes it from its start to its end and the notes play the rest of the time. |
| `bits` | 4, 8 | 8 | With `oscillator`: 4 stores the steps between the 8-bit values and halves the size of the samples. |
| `levels` (in a definition) | base64 text | none | With `oscillator`: the exact 8-bit values, one byte each. Combines with `loop` only and takes no `pitch`. |

The rate is 2000 to 8000 Hz and is rounded to a timer period that fits; `dither` belongs to the volume method. A sample
takes one byte per value, and a trigger with `pitch` stores a resampled copy. The player switches the display off while it
runs.

`bits: 4` stores two values per byte, so twice as much sound fits. The output keeps its 8 bits, but a value can only move by
one of 16 step sizes, which adds a little noise to sudden changes. The steps take more CPU time, and the highest rate is
about 6900 Hz.

```yaml
sidsource: 1.8
title: Eight-bit drums
tempo: 126
samples:
  method: oscillator
  on_voice: 3
  bits: 4
  rate: 6000
  defs:
    kick: { kit: kick }
    buzz: { levels: "QEhQWGBocHiAiJCYoKiwuEBIUFhgaHB4gIiQmKCosLhASFBYYGhweICIkJigqLC4" }
  triggers:
    - { sample: kick, at_beat: [0, 1, 2, 3] }
    - { sample: buzz, bar: 1, beat: 2.5 }
instruments: { bass: { waveform: saw, adsr: [0, 6, 9, 2] } }
voices:
  - { id: 1, instrument: bass, patterns: { a: { length: 0.5, groove: "E2 E2 E3 E2 G2 G2 D2 D3" } } }
timeline: [{ bars: 1, layers: { v1: a } }]
```

Voice 3 can also play notes. The player calculates them during a sample as well, so the melody goes on at the right place
when the sample ends. A drum on the beat and a melody behind it can share one voice this way.

`method: volume` names the default.

### Player calls per second

`call_rate` (16..800) sets the player calls per second when they are not `speed` calls per video frame. One frame of a
table, glide or delay is then `speed` calls. It cannot be combined with `songs`. Above 90 calls per second, a call that
lasts longer than the time between two calls does not slow the song down: the player makes up the missed call. The mean
rate holds, but single calls then start late. When the compiler accepts such a score at 1 MHz only because of its
measurement, the warning gives the worst call, the number of late calls and the longest delay.

`call_spacing` (2..32 whole numbers from 1 to 32) makes the distances between the calls uneven and repeats them: with
`call_rate: 100` and `call_spacing: [1, 3]` the player runs a quarter and three quarters of a frame after the last call.
`call_rate` stays the mean rate.

```yaml
sidsource: 1.8
title: Uneven calls
tempo: 125
call_rate: 100
call_spacing: [1, 3]
instruments: { arp: { waveform: pulse, adsr: [0, 5, 6, 3], wavetable: [{ note: "+0" }, { note: "+4" }, { note: "+7" }], loop: 0 } }
voices:
  - { id: 1, instrument: arp, patterns: { a: { length: 1, groove: "C4 F4 G4 C5" } } }
timeline: [{ bars: 1, layers: { v1: a } }]
```

```yaml
sidsource: 1.8
title: Sixty calls on PAL
tempo: 120
call_rate: 60
instruments: { lead: { waveform: tri, adsr: [0, 6, 8, 3] } }
voices:
  - { id: 1, instrument: lead, patterns: { a: { length: 0.5, groove: "G4 A4 B4 D5 B4 A4 G4 ~" } } }
timeline: [{ bars: 1, layers: { v1: a } }]
```

### SID files with many SIDs

SID file version 5 holds up to 10 SIDs of a score, but less detail than the score does. The compiler keeps what it can,
chooses the closest version of the rest, always in the same way, and names it in a warning:

| Score | Version 5 file | Warning and choice |
| --- | --- | --- |
| Any address per SID | Seven address layouts that begin at `$D400` | `SID-ADDRESS`: SIDs move to other addresses, `$20` apart if no layout fits. Their notes stay the same. `--sid-layout 0` to `6` |
| `pan` in eleven steps per SID | Left, centre or right, in fixed patterns | `SID-PAN`: a SID moves to another address if that keeps its side, else its side changes. `--sid-pan lcr/group` |
| `model` per SID | One model for all | `SID-MODEL`: the most common model, or the first one when both are equally common. `--sid-model 8580` |

`--sid-version 5` writes version 5 for up to three SIDs as well, for example to keep `pan`, which versions 2 to 4 do not
hold. `--strict` fails instead of leaving something out. In a program, `compileSidSourceBytes` takes the same choices in
`sid`, and its summary has the addresses and warnings in `sidExport`. A player must know version 5; the PRG plays
without that and keeps every address and model.

## Output formats and limits

**c64bridge.** On Ultimate backends, `compile_play`, `pipeline`, `play_preset`, `generate` and `play` (for music that it compiles to a SIDSource PRG) start a SIDSource PRG without a reset in three cases: BASIC is idle at `READY.`; the SIDSource player owns the IRQ and the keyboard queue is idle; or an unmanaged SIDSource IRQ stub is installed, the NMI vector is `$FE47`, and the keyboard queue is idle. <!-- A:SWV-261 -->
After an explicit `pause` they always use the normal PRG runner. <!-- A:SWV-261 -->
The server detaches the previous player, clears the SID registers, DMA-writes the PRG body, and queues a BASIC `SYS` command. <!-- A:SWV-262 -->
Other machine states use the normal PRG runner. <!-- A:SWV-263 -->
A player with `volume_fast` or `oscillator` samples keeps the CPU and is not detached: the server resets the machine to stop or replace it. <!-- A:SWV-309 -->

The capture harness at `scripts/sidsource-hil.mjs` in the c64bridge repository uses the same launcher. <!-- A:SWV-153 -->
It starts recording before launching the score so the capture includes startup.

These operations accept `configure: true`.
On supported Ultimate firmware, the server snapshots the SID addressing, sockets, mixer, and UltiSID stores in memory. <!-- A:SWV-264 -->
It clears the old SID windows before changing the map and clears the new windows afterward. <!-- A:SWV-265 -->
It restores the changed settings when playback stops,
is replaced, the machine resets, or the active backend switches. <!-- A:SWV-266 -->
A dry run leaves the device alone. <!-- A:SWV-267 -->

With `configure: true`, the `ultisid8` layouts disable mirroring and split both UltiSIDs with `1/4 (A7,A8)`. The bases are `$D400` and `$D420`. <!-- A:SWV-268 -->
The layouts map and enable the required sockets at `$D440` and `$D460`. <!-- A:SWV-269 -->
For explicit maps, the server can configure subsets of those windows and maps using up to four unsplit decoders. Other maps require manual setup. <!-- A:SWV-270 -->
For `cpu: turbo`, the server snapshots the turbo settings store and selects the registers mode advertised by firmware. <!-- A:SWV-271 -->
Without `configure`, the playback result lists the needed device settings. <!-- A:SWV-272 -->
[Owner configurations](../ultimate/multisid.md#owner-configurations-and-settings),
[Ultimate turbo registers](../ultimate/hardware.md)

VICE playback through the server automatically sets and restores `SidStereo` and `Sid2AddressStart` through `Sid10AddressStart` using the Binary Monitor. <!-- A:SWV-273 -->
These are the resources for the VICE 3.11 options `-sidextra` and `-sid2address` through `-sid10address`. <!-- A:SWV-274 -->

The tables below describe the command line.

| Output | Command | Notes |
| --- | --- | --- |
| PRG | `sidsource compile song.yaml -o song.prg` | `10 SYS2061`. Detects PAL or NTSC, plays from a CIA 1 timer interrupt and returns to BASIC with BASIC memory moved behind the player. Supports everything in this document. |
| PSID | `-o song.sid` | Init `$0810`, play `$0813`. Version 2 for one SID, 3 for two, 4 for three; [version 5](#sid-files-with-many-sids) for more, or without a SID at `$D400`. Speed above 1 sets the CIA timer flag. A score with digis becomes an RSID. No sampler. |
| Game build | `--target game --origin <addr>` | Player at any origin with `init`, `play`, `stop` and `sfx` entries, symbol files and a contract. See the `doc/game.md` of the sidsource repository. |

| Limit | Value |
| --- | --- |
| Program end | below `$D000` (about 50 KB) |
| SIDs, voices | 10 SIDs and 30 voices in a PRG or a version 5 SID file; 3 SIDs in a version 4 SID file |
| Bars | 4096 per song |
| Compiled instruments | 481 distinct voice/pattern/effect combinations in 1.8, 255 in 1.7. In 1.8, combinations that differ only in the hard restart count once. An instrument behind the first 225 costs up to 630 more cycles in the call that selects it. |
| Table steps | 255 per table kind after copying references |
| Songs, effects | 32 each; songs × channels ≤ 255 |
| Speed | 1..8 calls per frame |

## Lint

Compiling returns `lint`: at most 12 entries `{ code, count, first, message }`, most severe first, also printed as
warnings. A lint finding never stops compilation.

| Code | Condition |
| --- | --- |
| `HR-SHORT` | A gate-off before an attack shorter than 32768 cycles. |
| `FILTER-MUTED` | Low-pass cutoff below the note's fundamental for more than half the note. |
| `FILTER-BASS` | Low-pass on the bass voice settles above 2.5 kHz. |
| `TABLE-CUT` | A wavetable cut by the next attack in more than a quarter of its uses. |
| `CLASH` | Minor second or minor ninth held for an eighth note or longer, starting on a beat. |
| `FILTER-SHARED` | Several voices with filter tables sound together without an owner. |
| `FILTER-IGNORED` | A filter table on a voice that is not the SID's filter owner. |
| `LOOP-TIE` | A tie at the loop target whose rounds differ or cannot be played as written ([end and loop](#end-and-loop)). |
| `SEQ-CUT` | A sequence item cut by the end of its entry. |
| `MOD-DEAD` | Vibrato, slide or portamento on an instrument whose wavetable ends on a fixed pitch (since 1.8). |
| `VOL-STEP` | A volume ramp with more steps than beats. |
| `FLAT` | Estimated loudness spans less than 3 dB across the song. |
| `REPEAT` | More than 75 % of the bars repeat an earlier bar in all voices. |
| `LEVEL-NOOP` | A level or accent on an instrument with sustain 0. |
| `HR-GAP` | Simultaneous hard restarts on four or more consecutive beats with nothing held across them. |
| `FILTER-STEP` | Filter `cutoff` steps of 2 or more frames jump more than 100 at resonance 10 or more. |
| `PW-EDGE` | A pulse table leaves 5..95 % duty. |
| `ARP-FAST` | An arpeggio or table tone shorter than one frame. |
| `NO-BASS` | No note below C3 for 8 or more bars while 2 or more voices sound. |
| `SONG-SILENT` | A song whose layers play nothing. |
| `UNUSED-PATTERN` | A pattern that no song plays. |
| `UNUSED-SECTION` | A named section that no song uses. |
| `DUP` | Two voices play the same notes for 2 or more bars without detune, echo or unison. |
| `ONE-SIDE` | A hard-panned bass, lead or drum voice without a copy on the other side. |
| `RINGSYNC-SRC` | A ring or sync note without `source_note` whose source changes pitch. |
| `DIGI-SHARED` | A SID that plays samples in its volume register also plays pitched voices. |
| `FILTER-MODEL` | A filter on a SID without `model`. |
| `TEMPO-GRID` (info) | A sixteenth is not a whole number of player calls; names the nearest exact tempos. |
| `TRACK-DRIFT` (info) | Track loops line up again only after ten minutes or more. |

## Accepted aliases

The compiler accepts these spellings. The examples use the canonical form.

| Canonical | Also accepted | Where |
| --- | --- | --- |
| `saw`, `tri` | `sawtooth`, `triangle` | Voice and instrument `waveform`, effect `wave`. Wavetable step `wave` takes only `saw` and `tri`. |
| instrument `waveform` | `wave` | Instrument field; `waveform` wins when both are given. |
| `-` (rest) | `.`, `r`, `rest` | Pattern text; case-insensitive. |
| `~` (tie) | `_` | Pattern text and `{ note: "~" }`. An unquoted `~` in a YAML list is null and also a tie. |
| chord `C` | `Cmaj`, `CM` | Chord symbols. |
| `Cm` | `Cmin` | |
| `Caug` | `C+` | |
| `Csus4` | `Csus` | |
| `Cm6` | `Cmin6` | |
| `Cmaj7` | `CM7` | |
| `Cm7` | `Cmin7` | |
| `Cmaj9` | `CM9` | |
| `Cm9` | `Cmin9` | |
| layer `v2` | `2`, `voice2` | Layer and track keys. |
| layer `a^` | `a↑` | Octave up; `a↓` is octave down. |
| fade `a-` | `a–`, `a—` | Trailing fade. |
| `b64` | `base64` | Digi definitions. |

## Examples

Every example compiles as written; together they use every field and value of the schema. The two examples that name
`samples/click.u8` need a sample file of yours there (unsigned 8-bit, 8,000 Hz); the server resolves sample paths from its working directory.

### Example: pattern text and note options

Tokens, slurs, bar lines, chord arpeggios, note objects, arpeggio and motif patterns.

```yaml
sidsource: 1.7
title: Pattern text and note options
tempo: 120
instruments:
  lead: { waveform: pulse, adsr: [1, 5, 10, 4], portamento: 3 }
  pluck: { waveform: tri, adsr: [0, 6, 0, 0] }
voices:
  - id: 1
    instrument: lead
    patterns:
      text:                                            # one string: 8 entries of 0.5 beat = one bar
        length: 0.5
        groove: "C4 - D4 ~ (E4 F4 G4) /A4! C5@pluck"
      grid:                                            # | is a bar line; every group lasts one bar
        length: 1
        bars: 2
        groove: "C4 - G3 ~ | - Cm7@arp G3 ~"
      objects:                                         # object entries for options that have no token
        groove:
          - { note: C4, len: 0.5, level: p, inst: pluck }
          - { note: E4, len: 0.5, accented: true, glide: true }
          - { note: G4, len: 1, legato: true, portamento: 6 }
          - { note: C5, len: 1, slide_from: A4 }
          - { note: C4, len: 1, bend: { to: +2, frames: 6 } }
          - { note: D4, len: 1, gate_off: 4, level: f }
          - { chord: Cm7, arp: "0,3,7,10", speed: 2, len: 2, inst: pluck, accented: true, glide: false }
  - id: 2
    waveform: saw
    adsr: [0, 4, 8, 2]
    patterns:
      broken: { type: arpeggio, notes: [C3, E3, G3], length: 0.5 }            # one note per entry
      chord: { type: arpeggio, notes: [C3, E3, G3], frame_rate: 2, length: 2 }  # one fast chord per entry
      words: { motif: "Cmaj7 0 4 7 - ~", root: C3, length: 0.5, transpositions: [0, 5] }
timeline:
  - { bars: 1, layers: { v1: text, v2: broken } }
  - { bars: 2, layers: { v1: grid, v2: chord } }
  - { bars: 2, layers: { v1: objects, v2: words } }
```

### Example: instruments

Wavetables with combined waveforms, exact registers and slides, ring and sync with a driven source, hard restart, pulse and filter tables.

```yaml
sidsource: 1.7
title: Instruments
tempo: 125.31
instruments:
  combo:                                             # wavetable: one step per row, `frames` (video frames) or `calls`
    waveform: pulse
    adsr: [0, 8, 6, 4]
    loop: 2                                          # after the last step, continue at step 2
    wavetable:
      - { wave: noise, note: C6, frames: 1 }         # absolute pitch
      - { wave: tri+pulse, note: "+12", calls: 1 }   # relative pitch; calls = player calls
      - { wave: saw+pulse, note: "+0", frames: 2 }
      - { wave: tri+saw, note: "+7", frames: 2 }
      - { wave: tri+saw+pulse, reg: $1CD6, frames: 2 }   # exact frequency register value
  zap:
    waveform: pulse
    adsr: [0, 8, 0, 0]
    wavetable: [{ note: G3, slide_to: C2, frames: 4 }, { gate: false, note: C2 }]
  ringbell:
    waveform: tri
    adsr: [0, 9, 0, 6]
    ring: true                                       # ring modulation for every step
    source_note: "+7"                                # drive the ring source channel to a fifth above the note
    wavetable: [{ wave: tri, ring: true }, { wave: tri, ring: true, test: false }]
  synclead:
    waveform: saw
    sync: true
    source_note: C2
    wavetable: [{ wave: saw, sync: true }]
  bass:
    waveform: pulse
    adsr: [0, 6, 9, 2]
    hard_restart: { frames: 2, adsr: [0, 0, 0, 0], test: true, wave: none }
    pulsetable: { wrap: true, loop: 1, steps: [{ set: 0 }, { add: 300, frames: 8 }] }
    filtertable:
      - { cutoff: 900Hz, resonance: 12, type: lowpass+highpass }
      - { add: 10, frames: 4, type: bandpass+highpass }
      - { add: -10, frames: 4, type: all }
sids: [{ id: sid1, address: "$D400", model: "8580", filter: { owner: v1, route: [1] } }]
voices:
  - { id: 1, instrument: bass, patterns: { b: { length: 0.5, groove: "C2 C2 G1 C2" } } }
  - { id: 2, patterns: {} }                            # free: voice 3 takes its ring and sync source from voice 2
  - { id: 3, instrument: ringbell, patterns: { r: { length: 1, groove: "C5 C4@synclead E5@combo C4@zap" } } }
timeline: [{ bars: 1, layers: { v1: b, v3: r } }]
```

### Example: shared tables and held-note changes

Named tables with jumps, `set` on ties and legato notes, register-unit vibrato and slide, portamento by `add`, `note: hold` and a vibrato fade.

```yaml
sidsource: 1.7
title: Shared tables and changes on held notes
tempo: 125.31
tables:
  wavetable:
    hit: { steps: [{ wave: noise, note: C6 }, { wave: pulse, note: C3 }, { jump: { use: ring, step: 0 } }] }
    ring: { loop: 0, steps: [{ note: "+0", frames: 2 }, { note: "+12", frames: 2 }] }
  pulsetable:
    sweep: { reset: false, steps: [{ set: 0.25 }, { add: 40, frames: 8 }, { add: -40, frames: 8 }, { jump: 1 }] }
  filtertable:
    open: { steps: [{ cutoff: 300, resonance: 10, type: lowpass, route: [2] }, { add: 20, frames: 30 }, { cutoff: 400, voice3_off: false }] }
instruments:
  drum: { adsr: [0, 9, 0, 0], wavetable: { use: hit } }
  lead:
    waveform: pulse
    adsr: [1, 4, 11, 5]
    pulsetable: { use: sweep, step: 1 }               # start at step 1 of the shared table
    vibrato: { depth: 0.3, rate: 5, delay: 10, fade: 30 }
  held:
    waveform: saw
    adsr: [0, 4, 12, 4]
    wavetable: [{ note: hold, wave: saw }, { note: "+0", wave: saw }]   # the first frame keeps the previous pitch
  wobble: { waveform: tri, adsr: [0, 2, 12, 2], vibrato: { depth_reg: 40, rate: 6 }, slide: { add: -3, wrap: false } }
  pad: { waveform: saw, adsr: [4, 4, 10, 6], legato: true, hard_restart: { frames: 0 }, filtertable: { use: open } }
voices:
  - id: 1
    instrument: drum
    patterns: { d: { length: 1, groove: "C3 C3 C3 C3" } }
  - id: 2
    instrument: pad
    role: pad
    patterns:
      p:
        length: 1
        groove:
          - C3
          - { note: "~", set: { cutoff: 900, resonance: 14, type: bandpass, route: [2], voice3_off: false } }     # change the held note's filter
          - { note: G3, legato: true, portamento: { add: 60 }, set: { volume: 12 } }
          - { note: "~", set: { filtertable: { use: open, step: 1 } } }
  - id: 3
    instrument: lead
    patterns:
      m:
        length: 1
        groove:
          - E4
          - { note: "~", set: { adsr: [1, 4, 8, 5], wave: tri, gate: true, ring: false, sync: false, test: false, pulse_width: 0.5 } }
          - { note: "~", set: { vibrato: { depth_reg: 30, rate: 4, delay: 0 }, slide: { add: 2, wrap: true } } }
          - { note: "~", set: { vibrato: false, slide: false, wavetable: { use: ring, step: 1 }, pulsetable: { use: sweep } } }
      w: { length: 2, groove: "C4@wobble F4@held" }
timeline:
  - { bars: 1, layers: { v1: d, v2: p, v3: m } }
  - { bars: 1, layers: { v1: d, v2: p, v3: w } }
```

### Example: form and dynamics

Named sections, sequences, levels and ramps, chip volume, swing, metres, a section tempo ramp and filter offset, the global filter sweep and reverb.

```yaml
sidsource: 1.7
title: Form and dynamics
tempo: 125.31
mode: NTSC
meter: "4/4"
accent: 4                                  # level added by a `!` accent
swing: 0.6                                 # delays every second swing_unit
swing_unit: 0.25
kit: { k: lib:kick, s: lib:snare, h: lib:hat }
global_fx:
  filter_env: { cutoff_base: 600, sweep: 400, speed: 8, resonance: 9, type: bandpass, voices: [2] }
  reverb_sim: { depth: 0.4, delay_frames: 3 }
instruments:
  bass: { waveform: saw, adsr: [0, 6, 10, 2] }
  lead: { waveform: pulse, adsr: [1, 4, 12, 5] }
voices:
  - id: 1
    role: drums
    patterns:
      beat: { length: 0.5, groove: "k h s h k k s h" }
      waltz: { length: 1, groove: "k h h" }
  - id: 2
    role: bass
    instrument: bass
    patterns:
      b: { length: 1, groove: "C2 G2 A#1 F2" }
      b3: { length: 1, groove: "C2 G2 G2" }
  - id: 3
    role: lead
    instrument: lead
    patterns:
      m: { length: 0.5, bars: 1, groove: "C5 D5! E5 ~ G5 ~ E5 -" }
      m2: { length: 2, groove: "G4 E4" }
sections:
  intro: { bars: 2, level: pp, layers: { v1: beat, v2: b } }
  verse: { bars: 4, level: { from: mp, to: f }, levels: { v1: mf, v3: ff }, layers: { v1: beat, v2: b, v3: "m*3 m2" } }
  waltz: { bars: 2, meter: "3/4", volume: { from: 15, to: 10 }, layers: { v1: waltz, v2: b3, v3: m2 } }
timeline:
  - intro
  - verse
  - "verse+2"                              # transposed up two semitones
  - waltz
  - { use: verse, transpose: -2, tempo: { to: 110 }, swing: 0.5, filter: { cutoff: { from: 0, to: 200 } }, layers: { v3: "-" } }
  - { bars: 1, meter: "2/4", layers: { v1: beat } }
  - { bars: 1, meter: "5/4", layers: { v1: beat } }
  - { bars: 1, meter: "6/8", layers: { v1: beat } }
  - { bars: 1, meter: "9/8", layers: { v1: beat } }
  - { bars: 1, meter: { sig: "7/8", groups: [2, 2, 3] }, layers: { v1: beat } }
  - { bars: 1, meter: "12/8", layers: { v1: beat } }
loop_to: verse                             # or end: { hold_beats: 2, release: true }, or length_bars
```

### Example: long form

A 128-bar piece with octave modifiers and a final fade on the timeline.

```yaml
sidsource: 1.7
title: "Echoes of Tomorrow"
author: "SIDSource"
tempo: 92
mode: PAL
length_bars: 128                    # the four sections add up to 128 bars
global_fx:
  reverb_sim: { depth: 0.3, delay_frames: 3 }
  filter_env: { cutoff_base: 1800, sweep: -800, speed: 12, type: highpass }

voices:
  - id: 1
    name: LeadPad
    waveform: saw
    adsr: [4, 2, 10, 3]
    patterns:
      A:
        length: 16
        motif: "Cm9"
        transpositions: [0, 5, 7]
        fx:
          vibrato: { depth: 0.25, rate: 5, delay: 10 }
          filter_mod: { sweep: "+500 over 8 beats" }

  - id: 2
    name: ArpLayer
    waveform: pulse
    pulse_width: 0.3
    patterns:
      B:
        type: arpeggio
        notes: [C3, Eb3, G3, Bb3]
        frame_rate: 2
        fx:
          pwm_sweep: { speed: 1, depth: 0.2 }

  - id: 3
    name: Bass
    waveform: tri
    patterns:
      C:
        groove: [C1, C1, C1, G0]
        fx:
          slide: { depth: 2, speed: 3 }

timeline:
  - section: "Intro"
    bars: 16
    layers: { v1: A, v2: "-", v3: C }
  - section: "Build"
    bars: 32
    layers: { v1: A↑, v2: B, v3: C }
  - section: "Drift"
    bars: 48
    layers: { v1: A↓, v2: B, v3: C }
  - section: "Fade"
    bars: 32
    layers: { v1: A–, v2: "-", v3: "-" }
```

### Example: several SIDs

A layout with overrides, a centred bass, echo, unison and follower voices, a voice on the ninth SID and `cpu: turbo`.

```yaml
sidsource: 1.7
title: Several SIDs
tempo: 125.31
cpu: turbo                                 # allow more than the 1 MHz budget (PRG on Ultimate hardware)
sids:
  layout: ultisid8+socket1                 # or ultisid8, ultisid8+sockets, or a list of { id, address, model, pan, volume, filter }
  pan: wide                                # or narrow
  overrides:
    sid1: { model: "6581", volume: 13 }
    sid2: { model: "8580", filter: { owner: v4, route: [1] } }
instruments:
  bass: { waveform: pulse, adsr: [0, 6, 9, 2], hard_restart: { test: true } }
  arp: { waveform: pulse, adsr: [0, 4, 6, 3] }
  lead: { waveform: saw, adsr: [1, 5, 10, 5] }
voices:
  - { id: 1, role: bass, instrument: bass, center: true, patterns: { b: { length: 1, groove: "C2 C2 G1 A#1" } } }
  - { id: 2, role: arp, instrument: arp, patterns: { a: { length: 1, groove: "Cm@arp Cm@arp Gm@arp A#@arp" } } }
  - { id: 3, role: lead, instrument: lead, detune: 6, patterns: { m: { length: 2, groove: "G4 D5" } } }
  - { id: 4, instrument: lead, patterns: { m: { length: 4, groove: "C4" } } }
  - { id: 6, echo: { voice: 3, delay_beats: 0.75, volume: 0.4, adsr: [3, 6, 6, 6] } }
  - { id: 7, unison: { voice: 4, detune: 8 } }
  - { id: 8, follow: { voice: 3, delay_beats: 1, transpose: -12, level: mf } }
  - { id: 25, sid: sid9, channel: 1, patterns: { p: { length: 4, groove: "C3" } } }
timeline: [{ bars: 2, layers: { v1: b, v2: a, v3: m, v4: m, v25: p } }]
```

### Example: explicit SID list

Addresses, models, pan, a filter owner with its own sweep, an explicit centre mirror, and section volume and filter per SID.

```yaml
sidsource: 1.7
title: Explicit SID list
tempo: 125.31
sids:
  - id: bass
    address: "$D400"
    model: "8580"
    volume: 12
    pan: Center
    filter: { owner: v1, route: [1], filter_env: { cutoff_base: 1.2kHz, sweep: 300, speed: 4 }, filter_mod: { sweep: 100, beats: 2 } }
  - id: lead
    address: "$D420"
    model: "6581"
    volume: 8
    pan: Right 2
    filter: { cutoff_base: 800, sweep: 500, speed: 4, voices: [2], type: lowpass+bandpass }
voices:
  - { id: 1, waveform: saw, patterns: { a: { groove: "C3 G2 C3 G2" } } }
  - { sid: lead, channel: 2, name: Lead, waveform: tri, center: { sid: bass, channel: 3, level: 10 }, patterns: { a: { groove: "E4 G4 E4 C4" } } }
timeline:
  - { bars: 1, layers: { v1: a, v5: a } }
  - { bars: 1, volume: { lead: 12 }, filter: { bass: { cutoff: 200, resonance: 6 } }, layers: { v1: a, v5: a } }
```

When every channel is scored, a zero-detune unison copy on the opposite side replaces a reserved mirror channel. The
TEST hard restart resets both oscillators on the same attack.

```yaml
sidsource: 1.7
title: Unison mirror
tempo: 125.31
sids:
  - { id: left, address: "$D400", pan: Left 5 }
  - { id: right, address: "$D420", pan: Right 5 }
instruments:
  bass: { waveform: pulse, adsr: [0, 6, 9, 2], hard_restart: { frames: 2, test: true } }
voices:
  - { id: 1, role: bass, level: 11, instrument: bass, patterns: { a: { groove: "C2 ~ G2 ~" } } }
  - { id: 4, unison: { voice: 1, detune: 0 } }      # same notes on SID 2, same attack, no detune
timeline: [{ bars: 1, layers: { v1: a } }]
```

### Example: songs

Three songs that share instruments, voices and sections, with their own tempo, speed and loop.

```yaml
sidsource: 1.7
title: Three songs in one player
tempo: 110                     # default for songs that set no tempo
instruments:
  lead: { waveform: pulse, adsr: [1, 5, 10, 4], pulse_width: 0.4 }
  bass: { waveform: saw, adsr: [0, 5, 9, 3] }
voices:
  - { id: 1, instrument: lead, patterns: { tune: { length: 1, bars: 1, groove: "A4 C5 E5 D5" }, run: { length: 0.5, bars: 1, groove: "A4 C5 E5 A5 G5 E5 C5 E5" } } }
  - { id: 2, instrument: bass, patterns: { root: { length: 1, bars: 1, groove: "A2 ~ A2 ~" }, low: { length: 4, bars: 1, groove: "A1" } } }
sections:
  verse: { bars: 2, layers: { v1: tune, v2: root } }
  drive: { bars: 2, layers: { v1: run, v2: root } }
  fallen: { bars: 1, layers: { v2: low } }
songs:
  - name: title
    timeline: [verse, drive, verse]
  - name: ingame
    tempo: 140
    speed: 2
    loop: drive                # "verse" plays once, then "drive" repeats
    timeline: [verse, drive]
  - name: gameover
    tempo: 90
    loop: false                # plays once, fades out and stops
    timeline: [fallen, { bars: 1, layers: { v2: low } }]
```

### Example: effects

Two sound effects over the music.

```yaml
sidsource: 1.7
title: Music with sound effects
tempo: 125.31
instruments:
  lead: { waveform: pulse, adsr: [1, 5, 10, 4] }
voices:
  - { id: 1, instrument: lead, patterns: { a: { length: 1, groove: "C4 E4 G4 E4" } } }
  - { id: 2, instrument: lib:bass_pluck, patterns: { b: { length: 2, groove: "C2 G1" } } }
timeline: [{ bars: 2, layers: { v1: a, v2: b } }]
effects:
  pew:                         # effect 0: lda #0 / ldy #$ff / jsr sfx
    priority: 8
    voices: [3]                # only channel 3 of the first SID
    steps:
      - { freq: 2400, wave: pulse, pulse: 0.25, adsr: [0, 0, 15, 6] }
      - { freq: C7 }
      - { freq: "900Hz", wait: 2 }
      - { gate: false, wait: 3 }
  thud:                        # effect 1, on any free channel
    priority: 5
    steps:
      - { freq: 90, wave: noise, adsr: [0, 5, 0, 4], wait: 5, filter: off }
      - { wave: tri+saw, gate: true, filter: keep }
      - { gate: false, wait: 3 }
```

### Example: tracks and frame-grid tempo

Per-voice order lists with their own loop points and tempo.

```yaml
sidsource: 1.7
title: Order lists on a frame grid
tempo: { frames: [6, 5], row: 0.25 }   # rows of 6 and 5 frames in turn
voices:
  - { id: 1, instrument: lib:lead_pwm, patterns: { intro: { groove: "C4 D4 E4 F4" }, a: { length: 0.5, groove: "G4 E4" }, b: { groove: "C5" } } }
  - { id: 2, instrument: lib:octave_bass, patterns: { bass: { groove: "C2 ~ G1 ~" } } }
  - { id: 3, instrument: lib:open_hat, patterns: { hats: { length: 0.5, groove: "C3 C3" } } }
tracks:
  v1: { play: "intro a*3 a+5 b", loop_to: 2 }
  v2: { play: "bass*4", tempo: { frames: [3], row: 0.125 } }
  v3: { play: "hats*2 -", loop: false }
```

### Example: player options and tuning

Speed 8, start-up writes, idle-voice writes and an exact note register.

```yaml
sidsource: 1.7
title: Player options
tempo: 125.31
speed: 8                                   # player calls per video frame, 1 to 8
player:
  soft_start: false                        # no volume ramp at the start
  idle_writes: control                     # true (default), false, or control; 1.8 also has steady_writes, gate_first, gate_last, write_order and write_gap
  init: [{ reg: $D405, value: 0 }]         # written by init, after it clears the SID
  start:                                   # the first player calls, before the song starts
    - [{ reg: $D404, value: 8 }]
    - []
    - [{ reg: $D417, value: 0 }]
tuning: { cents: -12, registers: { A4: $1CD6 } }
instruments:
  lead: { waveform: pulse, adsr: [0, 5, 10, 4] }
voices:
  - { id: 1, instrument: lead, patterns: { a: { length: 1, groove: "A4 C5 E5 A4" } } }
timeline: [{ bars: 1, layers: { v1: a } }]
```

### Example: chip-wide register table

A `global_table` sweeping the cutoff, and an `end` with a release tail.

```yaml
sidsource: 1.7
title: Chip-wide register table
tempo: 125.31
player: { soft_start: false }
global_table:
  loop: 1
  steps:
    - { d415: 0, d416: 32, d417: 0xF1, d418: 0x1F, calls: 4 }
    - { d416_add: 8, calls: 16 }
    - { d416_add: -8, calls: 16 }
instruments:
  bass: { waveform: saw, adsr: [0, 6, 10, 2] }
voices:
  - { id: 1, instrument: bass, patterns: { a: { length: 0.5, groove: "C2 C3 C2 G2 C2 C3 A#1 G1" } } }
timeline: [{ bars: 2, layers: { v1: a } }]
end: { hold_beats: 2, release: true }
```

### Example: CIA2 digis

Every sample source and schedule, and a digi voice on the timeline.

```yaml
sidsource: 1.7
title: CIA2 volume digis
tempo: 125.31
samples:
  rate: 2500                               # base rate in Hz, 16 to 8000
  defs:
    kick: { kit: kick, dither: shaped }
    snare: { kit: snare, trim: true, gain_db: -2 }
    click: { file: samples/click.u8, file_rate: 8000, dither: tpdf }
    tone: { hex: "13579bdf", loop: true }
    blip: { b64: "ESIzRFVmd4g=" }
    blip2: { base64: "iHdmVUQzIhE=" }
    zap: { synth: { osc: square, freq: 750, to: 110, ms: 110, duty: 0.3, gain: 0.8, env: { a: 2, d: 35, s: 0.5, r: 55 } } }
    chord: { synth: { layers: [{ osc: saw, freq: C4, gain: 0.5 }, { osc: triangle, freq: G4, duty: 0.5 }], lp: 3000, hp: 80, drive: 2, crush: { bits: 6, rate: 2000 } } }
    noise: { synth: { osc: noise, ms: 80, seed: 7, crush: 4 } }
    va: { synth: { formant: a, notes: "C4:120 r:60" } }
    ve: { synth: { formant: e, ms: 100 } }
    vi: { synth: { formant: i, ms: 100 } }
    vo: { synth: { formant: o, ms: 100 } }
    vu: { synth: { formant: u, ms: 100, osc: sine } }
  voices:                                  # schedules (samples.triggers takes the same entries)
    - sid: sid1
      pattern: { steps: "k...s.k.s...", map: { k: kick, s: snare }, from_bar: 1, to_bar: 1, every: 1 }
    - { sample: zap, bar: 2, beat: 1.5, pitch: 12 }
    - { sample: tone, at_beat: [{ bar: 2, beat: 3 }, 10.5], length_beats: 0.5 }
  triggers:
    - { sample: click, at: [200, 225] }       # zero-based player calls
    - { sample: va, at_beat: [13] }
voices:
  - { id: d1, digi: sid1, patterns: { hits: { length: 1, drums: { kit: { b: "sample:blip", c: "sample:blip2", n: "sample:noise", e: "sample:ve", i: "sample:vi", o: "sample:vo", u: "sample:vu", h: "sample:chord" }, steps: "bcnheiou" } } } }
timeline:
  - { bars: 4, layers: {} }                # the schedules under samples play here
  - { bars: 2, layers: { d1: hits } }      # a digi voice on the timeline, like a drum voice
```

### Example: Ultimate Audio sampler

Files, kits and synthesised samples, key zones, envelopes, choke groups and per-note pan.

```yaml
sidsource: 1.7
title: Ultimate Audio sampler
tempo: 125.31
sampler:
  target: u64e2                            # c64u (default), u64e2, u64, u2plus, u2, u2plusl
  bank: { base: 0x100000, load: external } # external: the program that runs the music loads the bank into the REU
  max_cents: 8
  defs:
    click: { file: samples/click.u8, file_rate: 8000, bits: 16, normalize: true, trim: { start_ms: 0, end_ms: 80 }, root: C6, dither: none }
    snare: { kit: snare, rate: 16000 }
    clap: { kit: clap, rate: 16000, trim: true }
    tom: { kit: tom, rate: 16000, root: G3 }
    zap: { kit: zap, rate: 16000, dither: tpdf }
    hat: { kit: hat, rate: 16000 }
    low: { synth: { osc: saw, freq: 110, ms: 400, gain: 0.5 }, rate: 11025, root: A2, loop: { start: 1000, end: 3000 } }
    high: { synth: { osc: square, freq: 440, ms: 400, gain: 0.5 }, rate: 22050, root: A4, loop: true }
  instruments:
    keys: { zones: [{ sample: low, lo: C0, hi: B3 }, { sample: high, lo: C4, hi: B7 }], volume: 28, release: play_out, env: { a: 5, d: 100, s: 0.6, r: 200 } }
    tick: { sample: click, volume: 20, pan: 12, release: stop, transpose: -12, cut_ms: 5, choke: perc }
    tom: { sample: tom, choke: perc }
voices:
  - { id: u1, sampler: [0, 1], patterns: { hits: { length: 0.5, drums: { kit: { s: "sample:snare", c: "sample:clap", z: "sample:zap", t: "sample:tom", h: "sample:hat" }, steps: "s.c.z.ch" } } } }
  - { id: u2, sampler: 2, instrument: sample:keys, patterns: { tune: { groove: [{ note: A2, len: 1 }, { note: E5, len: 1, vol: 40, pan: { from: 2, to: 13 } }, { note: C3, len: 2, level: 10, accented: true }] } } }
  - { id: u3, sampler: 3, instrument: sample:tick, patterns: { t: { length: 1, groove: "C6 C6 G6 C6" } } }
timeline: [{ bars: 1, layers: { u1: hits, u2: tune, u3: t } }]
```

### Example: asset library

A library file, saved as `my-drums.yaml`:

```yaml
sidsource: 1.7
library:
  name: my-drums
  version: 1.2.0
  licence: CC0-1.0
  provenance: { author: A. Composer, source: original, created: 2026-11-27 }
tables:
  wavetable:
    crack: { steps: [{ wave: noise, note: C6 }, { gate: false }] }
instruments:
  snare: { waveform: noise, adsr: [0, 6, 0, 0], wavetable: { use: crack } }
  kick: { waveform: pulse, adsr: [0, 8, 0, 0], wavetable: [{ wave: tri, note: E3 }, { wave: tri, note: G#1, frames: 4 }, { gate: false }] }
patterns:
  beat: { length: 0.5, bars: 1, drums: { kit: { k: kick, s: snare }, steps: "k.s.k.s." } }
effects:
  pew: { priority: 8, steps: [{ freq: 2400, wave: pulse, adsr: [0, 0, 15, 6] }, { gate: false, wait: 3 }] }
```

A score that imports it from the same directory:

```yaml
sidsource: 1.7
title: A score with a library
tempo: 125.31
imports:
  - { as: drums, from: ./my-drums.yaml, version: "^1.2.0", sha256: "182a0f0b96e8e3e491aef97cb4808c849c2847e57b7a0817cb2b0983ca9a96d6", effects: [pew] }
instruments:
  bass: { waveform: saw, adsr: [0, 6, 10, 2] }
voices:
  - { id: 1, instrument: bass, patterns: { b: { length: 1, groove: "C2 G1 A#1 F1" } } }
  - { id: 3, instrument: drums.snare, patterns: { fill: { length: 0.5, groove: "C3 C3 C3@drums.kick C3" } } }
timeline:
  - { bars: 2, layers: { v1: b, v3: drums.beat } }
  - { bars: 1, layers: { v1: b, v3: fill } }
```

## Playable examples

**c64bridge.** Open the [composition index](c64://sound/examples) and use the names with `c64_sound` `play_preset`. <!-- A:SWV-280 -->
The result includes the resource URI and a short summary. Set `includeScore: true` to include the YAML in the result. <!-- A:SWV-281 -->
Each original YAML except `fuer_elise` (a legacy arrangement) has `Techniques` and `Learn` header comments, and most also have a `Form` outline. <!-- A:SWV-282 -->
`wall_of_sid` has nine SIDs: it plays on an Ultimate with `configure: true` and a fitted SID in socket 1, and on VICE 3.11 or later without `configure`. <!-- A:SWV-283 -->

The `sidsource examples` command below is the command line equivalent.

`sidsource examples` lists the bundled scores; `sidsource examples <name>` prints one and `-o <dir>` writes it. Each score
names its techniques in its header.

- Start with [`chiptune_drive`](c64://sound/examples/chiptune_drive), [`ambient_filter`](c64://sound/examples/ambient_filter) or [`funk_bass`](c64://sound/examples/funk_bass).
- [`acid_line`](c64://sound/examples/acid_line) (filter accents), [`arp_ballad`](c64://sound/examples/arp_ballad) (chord arpeggios and PWM), [`drum_and_bass`](c64://sound/examples/drum_and_bass) (multispeed breakbeats),
  [`digi_groove`](c64://sound/examples/digi_groove) (CIA2 samples).
- [`metal_sync`](c64://sound/examples/metal_sync) (sync, ring and bends), [`chamber_waltz`](c64://sound/examples/chamber_waltz) (3/4 counterpoint), [`title_fanfare`](c64://sound/examples/title_fanfare) (filtered brass and a held
  cadence).
- [`game_songs`](c64://sound/examples/game_songs) (three songs in one player).
- [`stereo_echo`](c64://sound/examples/stereo_echo) (panning), [`ultisid_orchestra`](c64://sound/examples/ultisid_orchestra) (24 voices), [`wall_of_sid`](c64://sound/examples/wall_of_sid) (27 voices on nine SIDs; needs the SID
  addresses configured on the device and a SID in socket 1).

## Authoring and validation

The JSON Schema [sidsource.schema.json](sidsource.schema.json) gives editors completion and validation. The compiler
applies further checks that a schema cannot express: note ranges after transposition, minimum note lengths, bar
groups, budgets and memory. For VS Code with the YAML extension:

```json
{
  "yaml.schemas": {
    "https://raw.githubusercontent.com/chrisgleissner/c64bridge/refs/heads/main/data/sound/sidsource.schema.json": "*.sidsource.yaml"
  }
}
```

`sidsource format` writes a score in canonical form; `sidsource diff`, `merge` and `transform` are described in
`doc/authoring.md` of the sidsource repository.

## Generating and completing scores

**c64bridge.** `c64_sound` with `op: generate` composes a piece with composer 2 and plays it once. The piece is the score that `c64_sidsource` `op: compose` writes for the default profile of the style, with form, harmony and melody chosen by the seed. The call returns a short summary and the resource URI for a bundled example in the chosen style. <!-- A:SWV-286 -->
Set `includeScore: true` to receive the generated SIDSource source and lead timeline. <!-- A:SWV-253 -->
Like `play_preset`, it loads the song as a PRG with its own player, which replaces the program in memory. <!-- A:SWV-254 -->
The styles are `chiptune` (130 BPM), `ambient` (80 BPM) and `funk` (105 BPM). Their default composer profiles are `chip-aaba-minor`, `soft-aaba-minor` and `funk-vc-dorian`. Use `seed` to reproduce the harmony and melody. <!-- A:SWV-287 -->

`root` sets the tonic and the lead register, and `system` sets the score timing to PAL or NTSC. By default, timing follows the machine. <!-- A:SWV-288 -->

`op: generate` and `op: compose` both use composer 2. `op: compose` writes the score without playing it and also accepts `profile` and `cycleBudget`. <!-- A:SWV-289 -->

The next paragraph describes the command line.

`sidsource generate --profile <name> --seed <n>` (library: `generateSidSource`) writes a complete score from a profile, a
data record that fixes tempo, metre, form, voice layout, instruments and groove; the profiles are listed in
`data/compose/profiles.md` of the sidsource package. The same profile and seed give the same score.

`sidsource complete <score> --op continue|harmonise|accompany|fill-section` (library: `completeScore`) adds a
continuation, a harmony voice, bass and percussion, or a missing section to a score that has a `timeline` and no
`songs`. It never rewrites material that plays; unless `--no-verify` is given it compares the SID writes of the
original voices before and after and refuses a change.
