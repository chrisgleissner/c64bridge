---
name: sid-music
description: Use when music or sound for the SID is to be made, played, converted or checked, such as a tune as a program or for a game, sound effects, SID, MIDI or tracker files.
---

## A new tune: one call

Write only the score. `c64_sidsource` makes the whole program: a player with your tune that runs from an interrupt after RUN, while BASIC comes back with READY. <!-- A:SWV-312 -->

`c64_sidsource {op:"compile", output:"prg", outputPath:"song.prg", loop:true, sidsource:"<score>"}`

```yaml
sidsource: 1.8
title: Harbour Lights
tempo: 150
kit: { k: lib:kick, s: lib:snare }
instruments:
  lead: { waveform: pulse, adsr: [1, 6, 10, 5], vibrato: { depth: 0.12, rate: 5, delay: 16 }, pulsetable: { loop: 1, steps: [{ set: 0.3 }, { add: 20, frames: 40 }, { add: -20, frames: 40 }] } }
  bass: { waveform: saw, adsr: [0, 7, 8, 2] }
  strum: { waveform: pulse, adsr: [0, 5, 6, 3], legato: true, wavetable: [{ note: chord, frames: 2 }] }
voices:
  - { id: 1, instrument: lead, patterns: { m: { length: 0.5, groove: "D5 ~ B4 G4 A4 B4 ~ - | C5 B4 A4 ~ F#4 ~ D4 -" }, n: { length: 0.5, groove: "G5 F#5 E5 ~ B4 ~ E5 ~ | D5 ~ C5 A4 B4 ~ ~ -" } } }
  - { id: 2, instrument: strum, patterns: { c: { length: 1, groove: "G3:M G3:M C4:M D4:M" }, d: { length: 1, groove: "E3:m E3:m A3:m D4:M" } } }
  - { id: 3, instrument: bass, patterns: { b: { length: 0.5, groove: "k G1 s G1 k C2 s D2" }, e: { length: 0.5, groove: "k E1 s E1 k A1 s D2" } } }
sections:
  intro: { bars: 2, level: mp, layers: { v2: c, v3: b } }
  verse: { bars: 8, layers: { v1: m, v2: c, v3: b } }
  chorus: { bars: 4, layers: { v1: n, v2: d, v3: e } }
timeline: [intro, verse, chorus, "verse+2", chorus]
```

- `tempo` in beats per minute; `length` in beats for each entry of `groove`; `|` ends a bar; `-` rest, `~` holds the note, `/G4` glides, `k s h` are drums of the `kit`. Chords on one voice: `Am@arp E7@arp`, `@arp` as it stands. `C5@bell`: one note with another instrument. Drums can share a voice with the bass.
- Write your own melody and at least two patterns a voice; `sections` name the patterns that sound together, `timeline` puts them in order. `"m*2 n"` plays m twice, then n; `"m+12"` an octave higher.
- The answer has the length, sections, loudness, CPU cycles, faults and how the program behaves. <!-- A:TOOL-996b --> Correct faults in one more call, same `outputPath`. <!-- A:TOOL-996a --> Then it is finished: no check, trace or render.
- Other formats: `output:"sid"`, or `output:"game"` with `origin:"$1000"` and `assembler:"64tass"` for a player with an include file for your own program.
- More (slides, filter, wave tables, echo; `sids: [{ model: 8580 }]`): `c64_rag {op:"docs", q:"c64://sound/sidsource/quick"}`. Start and hear it: `c64_sound {op:"play", inputPath:"song.prg"}`.

## Other jobs

Read one section, for example `c64_rag {op:"docs", q:"c64://sound/jobs#play-any-music-file"}`.

| Job | Section |
| --- | --- |
| play a file of the user (SID, MIDI, MOD, tracker, notation) | `#play-any-music-file` |
| presets, styles, generated tunes | `#execution` |
| vibrato, sync, ring modulation, filter | `#sound-design` |
| convert, render to WAV, extend, change, compare, recover a score | `#offline-operations` |
| Workflow: compose, compile, deploy, capture, verify | `#workflow-compose-compile-deploy-capture-verify` |
| walkthrough for a musician | `#walkthrough-musician-bring-a-song-hear-it-on-the-sid` |
| walkthrough for a game: effects, cycles, include file | `#walkthrough-game-developer-music-effects-cycle-budget-assembler-include` |
| walkthrough for an archivist | `#walkthrough-archivist-identify-preserve-listen-to-a-sid-file` |
| check a recording | `#validation` |
| volume, silence, rights | `#safety` |
| when a step fails | `#escalation` |

A player that you write yourself, because the user wants one: `c64_program` with `op: "run_and_check"`, `path` and `frames` measures tempo, key, the notes of each voice, the repeat and the CPU time. <!-- A:SWV-311 -->
