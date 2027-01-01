# Music and sound jobs

The steps for every job with music and sound except writing a new tune, which the skill `c64://skills/sid-music` has in one call. Read one section.

## Play any music file

To play a file or score the user has, execute `c64_sound` with `op: "play"` and `inputPath` (or `sidsource`).
It detects SIDSource, SID, MIDI, MusicXML, MOD, tracker and notation files and PRG. <!-- A:SWV-001 -->
Other formats are converted for the machine's clock, the score and PRG are saved, and the PRG is started. <!-- A:SWV-002 -->
A PRG runs as it is. On `c64u` and `u2` a SID file plays unchanged through the firmware player. <!-- A:SWV-003 -->
Report `summary`, every loss and warning, and the saved paths.
`approximate: true` means a reconstruction (a SID file on VICE) or a partial importer (ABC, JCH, SID Factory II, CheeseCutter): say so with `warnings`. <!-- A:SWV-004 -->
For a SID file on VICE set `durationSeconds` for more than the first 30 s. <!-- A:SWV-005 -->
If the tune is an RSID that plays samples, they are missing on VICE; recover them as in the archivist walkthrough, step 6. <!-- A:SWV-304 -->
Pass `from` only when detection fails. <!-- A:SWV-006 -->
Pass `configure: true` for more than three voices on an Ultimate. <!-- A:SWV-007 -->
Edit the saved score with `op: "transform"` or `op: "retarget"` and play it again.

## Execution

1. For a quick demo, execute `c64_sound` with `op: "play_preset"`; use `chiptune_drive` by default and keep `fuer_elise` available when explicitly requested. <!-- A:SWV-010 -->
2. If a legacy preset identifier reaches this workflow, normalize it to `fuer_elise` before playback. The tool does this itself. <!-- A:SWV-011 -->
3. For custom music, read `c64://sound/sidsource/quick` and compose in the latest SIDSOURCE version; read a chapter of the specification, for example `c64://sound/sidsource/spec#instruments`, only for details the quick card lacks. <!-- A:SWV-012 -->
   Pick a style from `c64://sound/examples` and read its score.
   Use `acid_line` for a resonant bass, `arp_ballad` for a lyrical PWM lead, `drum_and_bass` for a wavetable break kit at speed 2, `digi_groove` for samples, `metal_sync` for sync and ring, `chamber_waltz` for 3/4, and `title_fanfare` for brass. <!-- A:SWV-013 -->
   Use `stereo_echo` and `ultisid_orchestra` for multiple SIDs. <!-- A:SWV-014 -->
   `wall_of_sid` has nine SIDs: on an Ultimate it needs `configure: true` and a fitted socket SID; on VICE it needs 3.11 or later. <!-- A:SWV-015 -->
   Use the `drums` pattern with `lib:kick`, `lib:snare` and `lib:hat` for breaks. Share that voice with `lib:filter_bass` in grooves. Use `lib:chip_arp_major` or `lib:chip_arp_minor` for harmony on one voice. <!-- A:SWV-016 -->
4. Vibrato, legato, ring modulation and sync: `#sound-design`.
5. Use `c64_sound` with `op: "generate"`, `op: "compile_play"`, or `op: "pipeline"` as appropriate. <!-- A:SWV-018 -->
6. Use `.github/skills/basic-program/SKILL.md` only when the user explicitly wants BASIC-driven playback.

## Metre

Choose the metre and the feel before the notes; straight eighths in 4/4 are one choice among many.

| Music | Setting |
| --- | --- |
| jig, shanty, lullaby, 6/8 march | `meter: "6/8"`; a bar is 3 quarter notes, and `tempo` counts quarter notes: 120 felt beats per minute are `tempo: 180` | <!-- A:TOOL-996e -->
| waltz, minuet | `meter: "3/4"` |
| blues, swing, shuffle | `swing: 0.62` to `0.67` with `swing_unit: 0.5` for eighths |
| driving action, techno | 4/4 with sixteenths in the bass |

What keeps a tune of a minute interesting:

- Grace notes: a neighbour note, one or two semitones above or below, just before a long or accented note: `{B4}A4`, `{B4 C5}D5`. One or two a bar in folk, baroque and lead melodies; none in calm pads.
- Two melodies in harmony: in one part, often the middle, the chord voice leaves its chords and plays the rhythm of the melody a third or a sixth lower, with notes of the chord. Or it answers in the gaps.
- Another sound for the melody in the second part, and a fill of the drums at its end.

```yaml
sidsource: 1.8
title: The Crooked Mast
tempo: 188
meter: "6/8"
kit: { k: lib:kick, s: lib:snare, h: lib:hat }
instruments:
  fiddle: { waveform: saw, adsr: [0, 8, 9, 3], vibrato: { depth: 0.12, rate: 5, delay: 14 } }
  whistle: { waveform: triangle, adsr: [1, 5, 12, 5], vibrato: { depth: 0.15, rate: 5, delay: 12 } }
  strum: { waveform: pulse, adsr: [0, 5, 4, 2], wavetable: [{ note: chord, frames: 2 }] }
  bass: { waveform: pulse, adsr: [0, 7, 8, 2] }
voices:
  - id: 1
    instrument: fiddle
    patterns:
      a: { length: 0.5, groove: "D5 ~ F5 {Bb5}A5 ~ F5 | {A5}G5 E5 C5 {F5}E5 ~ C5 | D5 E5 F5 {Bb5}A5 G5 F5 | {F5}E5 ~ C#5 {E5}D5 ~ -" }
      b: { length: 0.5, groove: "A5@whistle ~ ~ F5@whistle ~ G5@whistle | A5@whistle ~ C6@whistle G5@whistle ~ ~ | F5@whistle ~ G5@whistle F5@whistle E5@whistle D5@whistle | E5@whistle ~ ~ A4@whistle ~ -" }
  - id: 2
    instrument: strum
    patterns:
      c: { length: 0.5, groove: "- D4:m D4:m - D4:m D4:m | - C4:M C4:M - C4:M C4:M | - D4:m D4:m - D4:m D4:m | - A3:M A3:M - D4:m D4:m" }
      second: { length: 0.5, groove: "F5@fiddle ~ ~ D5@fiddle ~ E5@fiddle | F5@fiddle ~ A5@fiddle E5@fiddle ~ ~ | D5@fiddle ~ E5@fiddle D5@fiddle C5@fiddle A4@fiddle | C#5@fiddle ~ ~ E4@fiddle ~ -" }
  - id: 3
    instrument: bass
    patterns:
      d: { length: 0.5, groove: "k&D2 ~ h s&A2 ~ h | k&C2 ~ h s&G2 ~ h | k&D2 ~ h s&A2 ~ h | k&A1 ~ h s&D2 s s" }
sections:
  tune: { bars: 8, level: mf, layers: { v1: a, v2: c, v3: d } }
  answer: { bars: 8, layers: { v1: b, v2: second, v3: d } }
timeline: [tune, answer, tune]
```

## Sound design

Give a PWM lead delayed vibrato and use `portamento` with `legato` for connected phrases. Leave room for hard restart on fresh attacks.
Before writing a ring-modulated or synced instrument, read "Pitched Ring Modulation" in `c64://sound/sid/best-practices` and `source_note` in `c64://sound/sidsource/spec#instruments`: a pitched ring note needs a harmonic source pitch and a free source channel.
Check the resolved arrangement and table state, and inspect a full render's spectrum and harmony.
Keep filter ownership and all three voices in mind. A tune needs no filter sweep; where the user wants one, move the cutoff slowly and by little.
`lib:bell_ring` and `lib:sync_lead` remain useful for deliberately inharmonic sound design; choose their source notes intentionally. Use octave jumps for variation and a delayed copy when a spare voice is available.

## Offline operations

These `c64_sidsource` operations work on host files and do not play anything; `c64_sound` plays. <!-- A:SWV-020 -->
Give the score as `inputPath` or inline as `sidsource`.
A `key` at the top of a score is ignored with a warning, and an entry of `sids` may leave out `id` and, for the first SID, `address`; `model` may be a number. <!-- A:TOOL-996c --> An `instrument` of a pattern counts for all its notes, `Am` and `E7` in a row of chord names are chords (`Am@arp`), `pulse` is the pulse width, a drum may be described in the `kit`, and a drum letter from `a` to `g` is replaced by a free one. <!-- A:TOOL-996d -->
Without `outputPath` an operation writes a new file below `artifacts/sidsource/` (a score with `imports`: next to its input file) and returns its path; an existing file is replaced only with `overwrite: true`. <!-- A:SWV-021 -->
`includeScore: true` also returns the written score.

| Task | Operations |
| --- | --- |
| Find out what a file is | `op: "inspect"`; `op: "formats"` lists what can be read and written | <!-- A:SWV-040 -->
| Convert between formats | `op: "convert"` with `to` or an `outputPath` extension; read `losses`, add `verify: true` for note metrics, `strict: true` to refuse lost content | <!-- A:SWV-024 -->
| Check a score | `op: "validate"`, `op: "lint"`, `op: "format"` | <!-- A:SWV-041 -->
| Write or extend a score | `op: "compose"`; `op: "complete"` with `action` continue, harmonise, accompany or fill-section | <!-- A:SWV-042 -->
| Change a score | `op: "transform"` with `action`; `op: "retarget"` for clock, SID model, SID count or budgets | <!-- A:SWV-043 -->
| Compile | `op: "compile"` with `output` prg, sid or game | <!-- A:SWV-044 -->
| Render audio | `op: "render"` to WAV: the mix, `action: "stems"` for one file per voice of a score (a SID file is refused: use `solo` per voice), `action: "solo"` or `"mute"` with `voice` (for a SID file this is diagnostic audio from a reconstruction); a SID file renders 30 s unless `durationSeconds` is set | <!-- A:SWV-022 -->
| Reuse sounds | `op: "extract_instruments"` from a score or SID file writes a library; import it as the result field `use` shows | <!-- A:SWV-045 -->
| Maintain a collection | `op: "sid_info"` for header, song lengths, STIL and player; `op: "sid_edit"` with `action` header (`fields`) or songlength (`durations`, `hvscDir`) writes a copy | <!-- A:SWV-046 -->
| Preserve a tune | `op: "preserve"` with a SID file writes a bundle with score, report and manifest; `action: "verify"` checks one. Report the verdict unchanged; `includeOriginal` only with `rightsPermitted: true`, when the user states the rights | <!-- A:SWV-023 -->
| Study music | `op: "analyze_music"`, `op: "compare"`; `op: "sid_info"` with `hvscDir` for song lengths and STIL notes | <!-- A:SWV-047 -->
| Recover a score (experimental) | `op: "reconstruct"` from a SID file, a VICE dump or a siddump table: an approximate score with a verdict | <!-- A:SWV-048 -->

`c64_sound` `op: "analyze"` is different from `analyze_music`: it judges recorded audio. <!-- A:SWV-025 -->
It gives a pitch verdict for music with one voice at a time. For several voices at once it says that it cannot decide: render the score with `action: "stems"` and analyze each file. <!-- A:SWV-297 -->
It measures the tempo only with `expectedSidSource`; without the score it reports the rate of note starts. <!-- A:SWV-298 -->
Reading a SID file, rendering WAV and verification trace the tune on an emulated SID, so give long tunes a `durationSeconds` horizon.
`convert`, `reconstruct`, `render`, `analyze_music` and `compare` can run as background tasks (`c64_system` `start_task` with `name`, `operation: "c64_sidsource.render"` and its `arguments`, then `op: "task_result"` with `name` and `waitMs`). <!-- A:SWV-026 -->
Rendering can take close to the length of the audio for each output file, so use a task for stems or songs over 30 s when the client limits the duration of a call.
Results with `approximate: true` (SID and register trace recovery, ABC, JCH, SID Factory II and CheeseCutter import) must be reported as approximate.
Writing SID Factory II or CheeseCutter needs a driver file of the user: pass it to `op: "convert"` as `driverPath` (an existing song of that format or its player binary). <!-- A:SWV-027 -->

## Workflow: compose, compile, deploy, capture, verify

1. Select the backend with `c64_select_backend`. Execute `c64_sidsource` with `op: "compose"` (`style`, `seed`; the clock defaults to the machine) and `includeScore: true`, or write the score yourself. <!-- A:SWV-030 -->
2. Execute `c64_sidsource` with `op: "validate"`, then `op: "lint"`, and fix the findings.
3. Execute `c64_sidsource` with `op: "compile"` and `forDevice: true`. Resolve every warning about the clock, SID model or SID map. <!-- A:SWV-031 -->
   For a clock or model mismatch use `op: "retarget"` with `forDevice: true`; it does not read the SID count, so pass `sids` for that. <!-- A:SWV-032 -->
4. Deploy with `c64_sound` `op: "compile_play"` (or `op: "pipeline"`), passing the score as `sidsource`. Use `configure: true` for scores with several SIDs on an Ultimate. <!-- A:SWV-033 -->
5. Capture and verify:
   - Ultimate (`c64u`): `c64_sound` `op: "record_analyze"` with `durationSeconds` and `expectedSidSource` records the audio stream. <!-- A:SWV-034 -->
   - VICE: the same call records the sound that the emulator computes, with no audio hardware; `durationSeconds` counts C64 time and takes up to 120, and `outputPath` keeps the WAV for the user to hear. VICE must run on this computer and must not be paused. <!-- A:SWV-310 -->
   - Only for a list of the SID register writes, the operator starts the server with `VICE_ARGS="-sounddev dump -soundarg <file>.dump -soundrecdev wav -soundrecarg <file>.wav -limitcycles 20000000"` and `VICE_WARP=false` (`.dump` lists SID writes; without `-soundarg` VICE writes `vicesnd.sid` in its working directory). The server adds `-sounddev dummy`; behind it, `-soundrecdev wav` alone records audio on VICE 3.11 and writes an empty WAV header on VICE 3.10. Warp mode (also `-autostart` loading) records no audio. The file is complete when VICE ends. <!-- A:SWV-036 -->
   - Then run `c64_sound` `op: "analyze"` with `wavPath`, or compare the note starts of a dump with `c64_sidsource` `op: "convert"` `to: "vice-dump"` of the same score. <!-- A:SWV-037 -->
   - Without a capture, say that playback was started and not verified.

A VICE that c64bridge starts has no audio output unless `VICE_ARGS` or the `args` of the `vice` profile name a sound device (Linux: `-sounddev pulse`). Say so when the user expects to hear it, and offer `op: "render"`. <!-- A:SWV-038 -->

## Walkthrough: musician (bring a song, hear it on the SID)

1. Select the backend with `c64_select_backend`. The user's files must be in the folder the server runs in (or another allowed directory).
2. Execute `c64_sound` with `op: "play"` and `inputPath`. Report `summary`, every entry of `losses` and `warnings`, and the saved score and PRG paths. <!-- A:SWV-050 -->
3. To get WAV audio of the song, execute `c64_sidsource` with `op: "render"` and the same `inputPath` (`outputPath` ending in `.wav`), then `action: "stems"` with `outputDir` for one WAV per voice. Report the conversion losses of the result. <!-- A:SWV-051 -->
4. To change the music, execute `c64_sidsource` with `op: "convert"` and `to: "sidsource"` (or use the score `play` saved), then `op: "transform"` (`transpose` with `semitones`, `set_tempo` with `bpm`) or `op: "complete"` (`continue` with `bars`; `accompany` with `bass` or `drums` writes only to a voice that does not play yet). Each call writes a new score: pass its `outputPath` on, then `op: "render"` it, and play it with `c64_sound` `op: "play"`. <!-- A:SWV-052 -->
5. The importer keeps three voices per SID. For a module with more channels, `sids` in `op: "play"` and `op: "convert"` imports onto that many SIDs (a loss message that names `--sids` means this argument); playing more than one SID needs a machine or VICE set up for them (`configure: true` on an Ultimate). `voices` only lowers the number of voices kept. <!-- A:SWV-053 -->
6. A MIDI, MusicXML or ABC import uses the coarsest grid that holds every note start: 1/4 beat, or 1/3, 1/6, 1/8, 1/12, 1/16 or 1/24 beat for triplets and short notes. <!-- A:TOOL-992 -->
   For a recorded performance no such grid exists: the notes move to 1/4 beat, and a loss gives their number and the largest move. Set `grid` (in beats, for example `0.083333` for 1/12) in `op: "play"` or `op: "convert"` when a finer one sounds better. <!-- A:TOOL-993 -->
   A rounded triplet value such as `0.083333` or `0.333` means the exact fraction. <!-- A:TOOL-993b -->
   A MIDI or MusicXML tempo outside 30 to 220 BPM is limited to that range, and the loss `midi.tempo.clamped` or `musicxml.tempo.clamped` says so. A score may have up to 900 BPM, so write a faster `tempo` into it. <!-- A:TOOL-993c -->

## Walkthrough: game developer (music, effects, cycle budget, assembler include)

1. Execute `c64_sidsource` with `op: "compose"` (`style`, `seed`, `cycleBudget`, `outputPath`), or write a score with `songs`. <!-- A:SWV-060 -->
2. For sound effects, edit the score file: add top-level `effects`. Read `c64://sound/sidsource/spec#effects`; the index of an effect is its position. Voice 2 (the arpeggio in composed scores) is usually the one to give up: <!-- A:SWV-295 -->

```yaml
effects:
  coin:
    priority: 8
    voices: [2]
    steps:
      - { freq: B5, wave: pulse, pulse: 0.25, adsr: [0, 0, 15, 6], wait: 4 }
      - { freq: E6, wait: 10 }
      - { gate: false, wait: 6 }
```

3. Execute `c64_sidsource` with `op: "validate"`, `op: "lint"`, then `op: "compile"` with `output: "game"`, `origin` (page-aligned free memory, for example `32768`), `outputDir`, `assembler` (`64tass`, `acme`, `kickass` or `ca65`) for one self-contained source include, `symbols` for symbol files, `relocation: true` for the bytes that change when the build moves by pages, and `maxCycles` to refuse a build whose play call is too slow. The `kickass` include has not been verified with KickAssembler. <!-- A:SWV-062 -->
4. Check the budget: `cycles.worst` (and `cycles.withEffects`) against the raster time the game leaves (multiply play-call cycles by `contract.playCallsPerFrame`, per song `contract.songs[].playCallsPerFrame`), and `contract.memory` and `contract.zeroPage` against its memory map. To meet a budget execute `op: "retarget"` with `budgetCycles` or `budgetBytes`; `allowChanges: true` permits lossy steps, which must be reported. A `verdict` of `infeasible` means the written score does not fit: compose again with `cycleBudget`, or simplify it. <!-- A:SWV-063 -->
   Follow `callRules` of the result. One call per frame gives the tempo only on the score's own standard: on NTSC a PAL score then runs 19 % fast, on PAL an NTSC score 16 % slow. <!-- A:SWV-299 -->
   Wrap `init` in `SEI`/`CLI` always, also for a song change: a `play` call from an interrupt inside `init` can corrupt the new song. <!-- A:SWV-300 -->
   Start a raster handler that calls the player with `cld`: `play` adds in the caller's decimal mode, and an interrupt between `SED` and `CLD` keeps it set. <!-- A:SWV-301 -->
   With `playCallsPerFrame` above 1 space the calls evenly over the frame; for 2 calls use two raster lines 156 apart on PAL. Back to back, the steps between frames are lost. <!-- A:SWV-302 -->
   After `stop` do not call `play` until the next `init`, for example in a pause or on a game-over screen: `play` continues the song and turns the volume on again, in some songs only seconds later. Let the raster handler skip the call while a flag is set. <!-- A:SWV-303 -->
   To hear one effect first, execute `c64_sound` with `op: "audition_sfx"` and `sfxPreset` (`shot`, `explosion`, `pickup`, `jump`, `hit`, `power_up`, `menu_blip` or `game_over`), or with a score that has `effects` (`sidsource` or `inputPath`; `effect` is the index, `voice` 1 to 3). It builds one PRG with the player and a small wrapper that calls the `sfx` entry once after a few frames, starts it on the active backend and reads the outcome back: `triggered` is true only when the player accepted the call. `gameBuildCyclesPerSfxCall` is the game build's measured worst `sfx` call. The player keeps running until reset or the next program; a score's own music plays with its effect. With `includeScore: true` the result has the score as `sidsource`: copy its `effects` entry into your score to use a preset. <!-- A:SWV-064 -->
5. Run it in a test program with `c64_program` `op: "upload_run_asm"`. The built-in assembler reads the `acme` or `64tass` include; give its absolute path. The include defines `sidsource_init`, `sidsource_play`, `sidsource_sfx` and `sidsource_fx_<name>` and sets its own origin, so put it last and the program below the build. This program plays a PAL score at the right tempo on PAL and NTSC and starts the `coin` effect when fire is pressed on joystick 2 (omit those lines for a score without effects): <!-- A:SWV-065 -->

```asm
* = $7F80
start:   sei
         lda #$00          ; song index
         ldx #$FF          ; pitch table of this machine's clock (not the tempo)
         jsr sidsource_init
         lda #$10
         sta held
         lda #$00
         sta phase
frame:   lda #$F8
wait:    cmp $D012
         bne wait
leave:   cmp $D012
         beq leave
         lda $02A6         ; 1 = PAL: one call a frame
         bne tick
         lda phase         ; NTSC: 214 calls in 256 frames keep the tempo of a PAL score
         clc
         adc #214
         sta phase
         bcc input
tick:    jsr sidsource_play  ; once a frame for contract.playCallsPerFrame = 1
input:   lda $DC00         ; joystick 2, bit 4 low: fire
         and #$10
         cmp held
         beq frame
         sta held
         cmp #$00
         bne frame
         lda #sidsource_fx_coin
         ldy #$FF          ; any allowed voice
         jsr sidsource_sfx
         jmp frame
held:    .byte 0
phase:   .byte 0
         .include "/absolute/path/to/title.inc"
```

6. Press fire with `c64_input` `op: "joystick"`, `action: "tap"`, `port: 2`, `controls: ["fire"]`. <!-- A:SWV-066 -->
7. To hear the music without an emulator, `c64_sidsource` `op: "render"` writes it (not the effects) to WAV. <!-- A:SWV-067 -->

## Walkthrough: archivist (identify, preserve, listen to a SID file)

1. Execute `c64_sidsource` with `op: "sid_info"` for author, subtunes, clock and SID model; add `hvscDir` for song lengths and STIL notes from the user's HVSC copy. <!-- A:SWV-070 -->
2. Execute `c64_sidsource` with `op: "preserve"` (`inputPath`, `outputDir`; this traces the tune and can take a minute), then `op: "preserve"` with `action: "verify"` and the bundle folder. Report the verdict unchanged. `ok: true` means the bundle is intact and reproduces its stored result, not that the score matches the original. The default level reports `A1` as not evaluated because no ROMs are passed. <!-- A:SWV-071 -->
3. To listen, execute `c64_sidsource` with `op: "render"` for the original (`action` mix), and `action: "solo"` with `voice` 1, 2 and 3. Voice audio comes from a reconstructed score and is diagnostic. <!-- A:SWV-072 -->
4. `op: "play"` starts the original SID on `c64u` and `u2`. On `vice` it plays an approximate reconstruction of the first 30 s (`durationSeconds` sets more). <!-- A:SWV-073 -->
5. For an editable score execute `c64_sidsource` with `op: "reconstruct"`, the `song` and a `durationSeconds` horizon. Report the `verdict` and horizon unchanged: `strict_exact` (same register writes at the same calls), `register_state_exact` (same register state, timing of writes differs), `differs` (see `fdiff.differingClasses`) or `recompile_failed` (see `compile.error` and try a shorter horizon). Never call a result exact without that verdict. For a second opinion use `op: "compare"` with `inputPath` the SID, `comparePath` the score and a `level`. <!-- A:SWV-074 -->
6. For a score that aims at the same sound, samples included, instead of the same register writes, use `op: "reconstruct"` with `audible: true`. It takes longer (up to about a minute for 30 s of music), so run it as a task. <!-- A:SWV-305 -->
   Then execute the call in its `next` field, a `compare` with `audible: true`. Its verdict is `identical`, `transparent` (every calculated difference lies below the hearing thresholds) or `audible`, with a score from 0 to 100 and the places that differ most. <!-- A:SWV-306 -->
   Report it as a calculated result that was not checked with listeners, and never say that nobody hears a difference. Correct the score at the named places and compare again; `level: "T0"` compares only the registers and is faster for these repeats.

## Validation

For a 2-4 minute piece, read `c64://sound/sidsource/quick#form-and-dynamics` (details: `c64://sound/sidsource/spec#form,dynamics`): write patterns once, build the form with `sections`, a `timeline` and `loop_to` or `end`, shape dynamics with `level` and `volume`, and fix every `lint` entry and check the `arrangement` lines in the compile result before playing. <!-- A:SWV-296 -->

SIDSource plays samples next to the notes on any C64, from `samples` in the score. Use `method: oscillator`: 8-bit samples through voice 3, while the other voices and the filter stay as they are; the picture is off. <!-- A:SWV-307 -->
Use `method: volume_fast` (4 bits through `$D418`) only when all three voices play notes at the same time as the samples or the picture must stay on, and `method: volume` only when BASIC or another program must go on running. <!-- A:SWV-308 -->
Playback with the first two methods keeps the CPU until the song ends, and stopping it resets the machine. <!-- A:SWV-309 -->
For high-quality sampled audio on an Ultimate use the Ultimate Audio sampler instead: data format, rate choice and a ring buffer for long audio are in `c64://ultimate/streaming`; verify playback with `c64_sound` `op: "capture_samples"`. For 8-SID songs mixed with PCM see `c64://ultimate/multisid` (mixer items `Vol Sampler L` and `Vol Sampler R`). <!-- A:MSID-028 -->

For SIDSOURCE PCM digis, never send more than a few hundred raw samples in tool arguments. Use a procedural `synth:` definition or generate PCM on the host and reference it with `file:`. Reserve inline `b64:` for tiny sounds, with two 4-bit levels per byte, high nibble first. Use `c64_sidsource` with `op: "sample_render"` to preview a definition, then `c64_sound` with `op: "analyze"` and the returned WAV path as `wavPath`. Check the compiler's sample size and CPU report before playback. With the two volume methods a digi changes the master volume for all voices on its SID. <!-- A:SWV-082 -->

1. On `c64u`, prefer `c64_sound` analysis results when verification is enabled.
2. On `vice`, summarize successful playback launch and state clearly when live audio analysis is unavailable.
3. Report the canonical preset or composition path that actually ran.
4. For offline operations, report the output path, every loss, warning and verdict.

## Safety

- Confirm before reset or silence actions that would interrupt an in-progress performance.

## Escalation

- Switch from preset playback to custom composition only when the user requests a different arrangement, instrumentation, or score.
