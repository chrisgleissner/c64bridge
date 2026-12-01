# Starfall: reference game exemplar

**Summary:** a complete, small single-screen shooter for a stock C64 (PAL and NTSC), written in 6502 assembly for this project. It shows one way to put the c64bridge game-development pieces together: a `c64project.json` build with the built-in assembler, up to 16 sprites through a fixed two-zone raster split, a scrolling star field, music and sound effects from a SIDWave game build, a title screen and a high score, the test hook, the crash record and frame-synced scenarios.
**Read when:** you write a new game and want a working project to copy the structure from, or you need an example of a raster split, a frame loop, the test hook or scenarios that pass on VICE.

It is not a library and not a general sprite multiplexer. Copy what you need and change it.

## Files

Each file is also the resource `c64://gamedev/exemplar/<path>`, for example `c64://gamedev/exemplar/src/main.asm`. These resources are not in `resources/list`; read them by URI.

| Path | Content |
|---|---|
| `c64project.json` | project manifest: toolchain `builtin`, segments, VIC bank, scenarios |
| `src/main.asm` | start-up, raster interrupts, main loop, game logic, sprite shapes, variables |
| `src/shift.asm` | star field row copy into the back screen, in two parts |
| `src/testhook.asm` | test hook, version 1 (`c64://gamedev/test-hook`) |
| `src/crash.asm` | BRK and NMI handlers that fill the crash record (`c64://gamedev/crash-record`) |
| `music/starfall.sidwave.yaml` | music score with three sound effects |
| `music/starfall.inc` | SIDWave game build of the score (player at `$4000`), ACME syntax |
| `scenarios/start.json`, `play.json`, `gameover.json`, `soak.json` | `c64_test` timelines |

To work on a copy, write the files into a new directory with the same layout, then build it there.

## Game

- Control port 2. Left and right move the ship 3 pixels per frame; each new press of fire shoots (at most 3 bullets on screen).
- A wave is 6 enemies that move left and right as a group and drop bombs. A hit scores 10 points. When a wave is cleared, the next wave starts at the next level (up to level 9): the group moves faster and bombs fall more often.
- 3 lives. After a hit by a bomb the ship blinks for 90 frames and cannot be hit. With no lives left, "game over" shows for 150 frames, then the title screen. The high score is kept until the machine is reset.
- States in `state`: 0 title, 1 play, 2 game over.

## Build

```
c64_project { op: "build", dir: "<project directory>" }
```

The build needs no external tool. It writes `build/starfall.prg` (start with `RUN`: a BASIC line `10 SYS 2061` is at `$0801`) and `build/starfall.labels` (VICE label format, for `symbolsFile`).

| Segment | Range | Used | Content |
|---|---|---|---|
| `code` | `$0801-$1FFF` | about 3.1 KB | BASIC line, code, tables, variables |
| `sprites` | `$2000-$27FF` | 320 bytes | 5 shapes, blocks `$80-$84` |
| `music` | `$4000-$520A` | 4.2 KB + variables | SIDWave player and data; `$5091-$520A` are its variables |

Not in the PRG: the character set at `$2800` (start-up copies the ROM characters 0-63 there and adds the star glyphs 64-71 at `$2A00`), screen A at `$0400`, screen B at `$3000`, the crash record at `$CFF0`. VIC bank 0. The program uses zero page `$F7-$FA`; the music player saves and restores `$FB-$FE`. The gaps between segments are part of the PRG as zero bytes (the build warns about them).

## Raster plan

Three raster interrupts per frame, chained through the KERNAL vector `$0314`; each ends through `$EA81`. The CIA interrupts are off, so the KERNAL does not scan the keyboard.

| Interrupt | Line | Work |
|---|---|---|
| `irq_a` | 30 | load the 8 hardware sprites from the zone 1 table `s1_*` |
| `irq_b` | 121 | load the same 8 sprites from the zone 2 table `s2_*`, then call the music player |
| `irq_c` | 251 | frame clock `th_tick` (label `frame_tick`), star glyph update, screen flip, watchdog, frame flag |

- Each interrupt first acknowledges the raster interrupt (`$D019`) and programs the next line and vector, then does its work. An interrupt that runs late therefore delays the next one instead of losing it.
- All three lines are below 256, so bit 7 of `$D011` stays 0, and all exist on PAL (312 lines) and NTSC (263 or 262 lines).
- Zones: an object with Y up to 108 is in zone 1, an object with Y 136 or more is in zone 2. Every sprite shape uses only its first 12 lines, so a zone 1 sprite has finished by line 121 and its registers can be reused. Objects with Y 109-135 are not shown; the barrier on screen rows 9 and 10 covers that band.
- A zone holds at most 8 sprites. `build_zones` fills the zones from object 15 down to object 0, so the enemies (objects 6-11) get a sprite before the bombs (4-5) and bullets (1-3). The player is object 0.
- No register changes in the middle of a line, so the interrupts need no stable-raster code. The measured entry jitter is 7 to 9 cycles.
- Bad lines (Y scroll 3: lines 51, 59, ... 243) fall inside `irq_b`'s window at lines 123 and 131. The measured cycles below include them and the sprite DMA.

## Frame loop

`irq_c` sets `frame_flag`. The main loop waits for it, then runs `th_poll` (input), `game_update` and `build_zones`. `build_zones` writes the shadow tables that `irq_a` and `irq_b` read in the next frame; it must finish before line 30.

The star field: each star is a character 64-71 whose single dot moves down one pixel row per frame (the glyph rows change in `irq_c`). Every 8 frames all star rows move down one character row. The main loop copies the shifted rows into the hidden screen in two parts (`shift_*_1` in phase 6, `shift_*_2` in phase 7), and `irq_c` shows that screen in phase 0. With the whole copy in one frame, the main loop took up to 18,749 cycles of wall time in that frame on NTSC, more than the NTSC frame of 17,095 cycles; with two parts it takes up to 13,074.

## Test hook, crash record, watchdog

- `th_tick` runs once per frame in `irq_c`; `th_poll` reads `$DC00`/`$DC01`, or the input tape when the host sets `th_mode`. The game reads only `th_joy`.
- `$0316` (BRK) and `$0318` (NMI) point to the crash handlers. The RESTORE key also causes an NMI, so it stops the game with reason 2.
- Watchdog: the main loop increments `cr_heartbeat` once per frame. When `irq_c` sees no change for 100 frames, it writes reason 3 with the interrupted PC and halts.
- Start-up clears the crash record. `c64_debug diagnose` decodes it.

## Scenarios

Run each timeline with frame clock `{ label: "frame_tick" }` and the build outputs as `program: { prgPath, symbolsFile }`. `c64_test` `matrix` with `axes: { videoStandard: ["PAL", "NTSC"] }` runs both standards.

| Scenario | Frames | Checks |
|---|---|---|
| `start` | 301 | title text, state 0, no sprites, SID voice active, no crash, watchdog quiet |
| `play` | 196 | fire starts the game; 30 frames left move the ship from X 172 to 82; fire starts bullet 1; 100 frames right stop at X 320 |
| `gameover` | 1771 | with no input the ship loses 3 lives; "game over", then the title, then a new game with 3 lives |
| `soak` | 3000 | moving and shooting for 60 s (PAL): level 9 reached, score of at least 100, no crash record, watchdog counter at most 1 |

The scenarios use the labels `frame_tick`, `state`, `lives`, `level`, `ox_lo`, `ox_hi`, `bullet1`, `sc1`, `cr_stall` and `crash_record`. Screen text is compared in lower case: the character set at `$2800` sets bit 1 of `$D018`, which `screenText` reads as the lower-case set.

Results on VICE 3.10 (`x64sc`), PAL and NTSC: all four pass. Two changes were checked to make them fail: with `th_poll` reading `#$FF` instead of `$DC00`, `play` fails at frame 30 (state 0, title text still shown); with a `BRK` before `new_wave`, `soak` fails at frame 370 because the frame clock stops.

## Measured raster headroom

`c64_debug` `profile_frame` on VICE 3.10, 600 frames of play at level 1, cycles from the interrupt label to the end label (`irq_a_end`, `irq_b_music`, `irq_b_end`, `irq_c_end`; `main_work` to `zones_done` and `main_done`). The end line adds about 45 cycles for the interrupt entry and the KERNAL handler. PAL has 63 cycles per line and 19,656 per frame; NTSC (6567R8) 65 and 17,095.

| Work | Cycles PAL (max) | Cycles NTSC (max) | Ends at line PAL / NTSC | Deadline | Headroom PAL / NTSC |
|---|---|---|---|---|---|
| `irq_a` zone 1 load | 457 | 457 | 38.0 / 37.7 | line 50 (top of the display) | 12.0 / 12.3 lines |
| `irq_b` zone 2 load | 662 | 660 | 132.2 / 131.8 | line 136 (first zone 2 Y) | 3.8 / 4.2 lines |
| `irq_b` with music | 2,588 | 2,592 | 162.8 / 161.6 | line 251 (`irq_c`) | 88 / 89 lines |
| `irq_c` | 531 | 532 | 260.1 / 259.9 | line 30 of the next frame | 82 / 33 lines |
| main loop to `zones_done` | 1,571 | 1,571 | about 285 / 284 (line 21 of the next NTSC frame) | line 30 | about 57 / 9 lines |
| main loop, frame with a shift part (wall time with `irq_a` and `irq_b`) | 10,004 | 13,074 | | next `irq_c` | about 9,100 / 3,400 cycles |

The music player's worst case measured by SIDWave is 2,258 cycles per call; its estimated upper bound is 3,595. With the music in `irq_b`, even the upper bound ends near line 189 on PAL and 187 on NTSC, well before line 251.

Before the music moved from `irq_c` to `irq_b`, `irq_c` took up to 2,313 cycles and ended at line 24 of the next NTSC frame: 6 lines before `irq_a`.

## Limits

- The tightest deadlines are the zone 2 load (about 4 lines) and, on NTSC, `build_zones` before line 30 (about 9 lines). More game logic before `build_zones` on NTSC needs double-buffered shadow tables.
- A zone with more than 8 objects drops the lowest-numbered ones for that frame.
- Scenarios pass on VICE. Exact-mode runs on the U64 are pending.
