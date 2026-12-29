# Pulse Guard: the SIDSource showcase

A small vertical shooter for the PAL Commodore 64 with an original soundtrack and sound effects. The whole sound of
the game is one text file, [`pulse_guard.yaml`](pulse_guard.yaml): five songs and nine effects with priorities,
compiled by `sidsource compile --target game` and called from 6502 code.

Shoot the drones, catch the green energy cells to restore your shield, and defeat the Iron Moth at the end of each
wave. Later waves are harder; the difficulty stops rising at wave 6. Joystick in port 2.

| File | Content |
| --- | --- |
| `pulse_guard.yaml` | The score: songs `title`, `flight`, `boss`, `clear`, `gameover` and the effects |
| `pulse_guard.asm` | The game (ACME syntax, assembled by `6502-toolkit`) |
| `art.txt` | Sprites and title lettering as text |
| `build.mjs` | Builds `out/pulse_guard.prg` |
| `render.mjs` | Renders the audio clips and the conversion before/after pairs |
| `verify.mjs` | Plays the game in headless VICE and checks it |
| `record.mjs` | Records the video from VICE |
| `convert/` | An original MIDI file and ProTracker module for the conversion demo, and the script that writes them |

## Build and run

The scripts use the `sidsource` and `6502-toolkit` packages that C64 Bridge depends on. In a checkout of this <!-- A:GDEV-690 -->
repository, with Node.js 24 or later:

```sh
npm ci
node examples/pulse-guard/build.mjs
x64sc -autostart examples/pulse-guard/out/pulse_guard.prg
```

`SIDSOURCE_DIR` selects the `sidsource` folder of a built checkout instead of the installed package.

`render.mjs`, `verify.mjs` and `record.mjs` also need `ffmpeg` (with `libopenmpt` for the module in `render.mjs`).
Rendering uses `libsidplayfp-wasm`, which C64 Bridge installs. The last two need `x64sc` and `Xvfb` (tested on Linux
with VICE 3.10). None of the three plays sound on the host: VICE records to a file or to its dummy device. Their output
goes to `examples/pulse-guard/out/` (`SHOWCASE_DIR` overrides it).

## How the game calls the music

The build places the player at `$4000` and writes its symbols for the assembler (`sidsource_init`, `sidsource_play`,
`sidsource_sfx`, `sidsource_fx_explode`, ...).

- One raster interrupt per frame calls `sidsource_play`. When the main program has asked for another song, the same
  interrupt calls `sidsource_init` with the song number instead, so the two calls never overlap.
- The main program starts effects with `lda #sidsource_fx_shot : ldy #$ff : jsr sidsource_sfx`. <!-- A:GDEV-697 -->
- The score lists the voices each effect may use, and the player picks one of them: the lowest-numbered free one.
  Shots, hits, bombs and pickups use the chord voice (2). Explosions and damage use the bass voice (1) or the chord
  voice, the boss alarm the chord or the lead voice, the start sound the lead voice (3), and the final blast any of the
  three. When none is free, a higher priority replaces a lower one. The music continues underneath at its current
  position.

## Player cost

Measured for the committed score (PAL, one call per frame, 19656 cycles per frame):

| Measurement | Cycles per play call |
| --- | ---: |
| Average, SIDSource emulator, all songs | 2245 | <!-- A:GDEV-691 -->
| Worst, SIDSource emulator, music only | 5392 (27 % of a frame) | <!-- A:GDEV-691 -->
| Worst, SIDSource emulator, with an effect started on every call | 5507 | <!-- A:GDEV-691 -->
| Static upper bound reported by the compiler | 7729 | <!-- A:GDEV-691 -->
| Longest call seen in VICE over 191 s of play (CIA 2 timer, includes video DMA) | 5383 | <!-- A:GDEV-692 -->

A `sidsource_sfx` call costs at most 395 cycles. The player and the data of all five songs and nine effects take 14 925 <!-- A:GDEV-693 -->
bytes at `$4000`-`$7A4C`, plus 413 bytes of RAM behind them. The game code and its data take 4748 bytes, and the whole
PRG is 29 262 bytes.

## Verification

`verify.mjs` plays 9600 frames (191 s) in VICE 3.10 through the emulated joystick. In the last run: <!-- A:GDEV-692 -->

- every state was reached (title, wave, warning, boss, boss destroyed, wave cleared, ship destroyed, game over), and a <!-- A:GDEV-692 -->
  second game started from the title;
- the frame interrupt ran in every frame (a CIA 1 timer started by the script counted as many frames as interrupts); <!-- A:GDEV-692 -->
  the main loop took longer than one frame 3 times;
- the sound recording was audible in every state (-26 to -20 dBFS RMS) with no clipped sample; <!-- A:GDEV-692 -->
- in a second run with silent songs, the game requested all nine effects, and for each effect the median level in the <!-- A:GDEV-692 -->
  100 ms after a request was above -40 dBFS (the quietest, the start sound, -38 dBFS).

The script's player dodges and shoots without pause, which is not how a person plays. The difficulty has not been
tested with people. The game is written for PAL. `verify.mjs` runs in VICE only. On an Ultimate 64 Elite (3.15a, build ea0ec543) <!-- A:GDEV-694 -->
the title screen, the title song (the player's RAM advances) and the start of a game by injected joystick fire were
checked by memory reads; the game was not played further, its sound effects were not checked and nobody listened to it.

## The soundtrack

| Song | Title | Style |
| ---: | --- | --- |
| 0 | Deep Field | Atmospheric, 94 BPM, E minor: filtered bass swells, broken chords, a singing lead; three eight-bar parts | <!-- A:GDEV-695 -->
| 1 | Pulse Guard | Driving, 150 BPM, A minor: bass and drums on one voice, chord arpeggios, theme, variation, bridge, break | <!-- A:GDEV-695 -->
| 2 | Iron Moth | Boss fight, 7/8 at 150 BPM, E Phrygian: saw bass riff, drum break, sixteenth-note variation | <!-- A:GDEV-695 -->
| 3, 4 | jingles | Wave cleared, game over | <!-- A:GDEV-695 -->

## Conversion demo

`convert/harbour_lights.mid` (flute, plucked bass arpeggio, drums) and `convert/tin_robot.mod` (four channels) are
original pieces written by `convert/make-sources.mjs`. `render.mjs` converts both with `sidsource convert` and renders
the source and the result. Every conversion reports what it lost (these losses were not re-run for this documentation: not verified):

| Source | Reported by `sidsource convert` |
| --- | --- |
| MIDI | 1 drum hit dropped (a simultaneous hit has priority); drum velocity is not imported (not verified) | <!-- A:GDEV-696 -->
| MOD | channel 4 (72 notes) dropped because one SID has three voices; 52 set-volume effects approximated; samples replaced by SID waveforms and envelopes (not verified) | <!-- A:GDEV-696 -->

## Licence

All music, code and artwork in this folder were made for this example and are covered by the licence of this repository
(GPL-2.0-only, see [`LICENSE`](../../LICENSE)). No third-party music, player, driver, sample or sound font is included.
The built PRG also contains the SIDSource player, which the `sidsource` package licenses with its Player Exception, and it
copies the character set from the C64's ROM when it starts.
