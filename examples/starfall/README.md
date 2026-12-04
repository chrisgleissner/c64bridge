# Starfall: reference game exemplar

**Summary:** a complete, small single-screen shooter for a stock C64 (PAL and NTSC), written in 6502 assembly for this project. It shows one way to put the c64bridge game-development pieces together: a `c64project.json` build with the built-in assembler, up to 16 sprites through a fixed two-zone raster split, a scrolling star field, music and sound effects from a SIDWave game build, a title screen and a high score, the test hook, the crash record and frame-synced scenarios.
**Read when:** you write a new game and want a working project to copy the structure from, or you need an example of a raster split, a frame loop, the test hook or scenarios that pass on VICE.

It is not a library and not a general sprite multiplexer. Copy what you need and change it.

## Files <!-- A:GDEV-650 -->

Each file is also the resource `c64://gamedev/exemplar/<path>`, for example `c64://gamedev/exemplar/src/main.asm`. These resources are not in `resources/list`; read them by URI.

| Path | Content |
|---|---|
| `c64project.json` | project manifest: toolchain `builtin`, segments, VIC bank, scenarios |
| `src/main.asm` | start-up, raster interrupts, main loop, game logic, sprite shapes, variables |
| `src/shift.asm` | star field row copy into the back screen, in two parts |
| `src/testhook.asm` | test hook, version 1 (`c64://gamedev/test-hook`), generated from that resource |
| `src/crash.asm` | BRK and NMI handlers that fill the crash record (`c64://gamedev/crash-record`) |
| `music/starfall.sidwave.yaml` | music score with three sound effects |
| `music/starfall.inc` | SIDWave game build of the score (player at `$1900`), ACME syntax |
| `scenarios/start.json`, `play.json`, `gameover.json`, `soak.json` | `c64_test` timelines for PAL and NTSC |
| `scenarios/frames-pal.json`, `frames-ntsc.json` | picture hashes at fixed frames, one file per video standard |

To work on a copy, write the files into a new directory with the same layout, then build it there.

`src/testhook.asm` is the include block of `c64://gamedev/test-hook`, written by `node scripts/sync-exemplar-testhook.mjs` in the c64bridge repository; a test fails when the two differ. <!-- A:GDEV-651 -->

## Game

- Control port 2. Left and right move the ship 3 pixels per frame; each new press of fire shoots (at most 3 bullets on screen). <!-- A:GDEV-652 -->
- A wave is 6 enemies that move left and right as a group and drop bombs. A hit scores 10 points. When a wave is cleared, the next wave starts at the next level (up to level 9): the group moves faster and bombs fall more often. <!-- A:GDEV-653 -->
- 3 lives. After a hit by a bomb the ship blinks for 90 frames and cannot be hit. With no lives left, "game over" shows for 150 frames, then the title screen. The high score is kept until the machine is reset. <!-- A:GDEV-654 -->
- States in `state`: 0 title, 1 play, 2 game over. <!-- A:GDEV-655 -->

## Build

```
c64_project { op: "build", dir: "<project directory>" }
```

The build needs no external tool. It writes `build/starfall.prg` (8.6 KB; start with `RUN`: the BASIC line `10 SYS 2061` at `$0801` is followed by a jump over the sprite shapes) and `build/starfall.labels` (VICE label format, for `symbolsFile`). <!-- A:GDEV-656 -->

| Segment | Range | Used | Content |
|---|---|---|---|
| `stub` | `$0801-$083F` | 15 bytes | BASIC line and `JMP start` | <!-- A:GDEV-657 -->
| `sprites` | `$0840-$097F` | 320 bytes | 5 shapes, blocks `$21-$25` (`SPR_BASE` = `$0840/64`) | <!-- A:GDEV-657 -->
| `code` | `$0980-$18FF` | 3,758 bytes (210 free) | code, tables, variables | <!-- A:GDEV-657 -->
| `music` | `$1900-$2B0A` | 4.2 KB + variables | SIDWave player and data; `$2991-$2B0A` are its variables | <!-- A:GDEV-657 -->
| `screen_b` | `$3000-$33FF` | 0 (run time) | second screen of the star field | <!-- A:GDEV-657 -->
| `charset` | `$3800-$3FFF` | 0 (run time) | character set with the star glyphs | <!-- A:GDEV-657 -->

Not in the PRG: screen A at `$0400`, screen B at `$3000`, the character set at `$3800` (start-up copies the ROM characters 0-63 there and adds the star glyphs 64-71 at `$3A00`), the crash record at `$CFF0`. The code segment has 210 bytes free before the music at `$1900`; more code needs the music moved up (rebuild `music/starfall.inc` with `c64_sound` `compile`, `output: "game"`, a new `origin` and `assembler: "acme"`, then change the segments). VIC bank 0; the sprite shapes are below `$1000`, outside the character ROM image at `$1000-$1FFF`. The main program uses zero page `$F5-$FA`, which the KERNAL keyboard scan would also use (`$F5/$F6` is its decode pointer); that is safe here only because the CIA interrupts are off and no keyboard scan runs. The interrupts use none of it, and the music player saves and restores `$FB-$FE`. <!-- A:GDEV-658 -->

## Raster plan

Three raster interrupts per frame, chained through the KERNAL vector `$0314`; each ends through `$EA81`. The CIA interrupts are off, so the KERNAL does not scan the keyboard.

| Interrupt | Line | Work |
|---|---|---|
| `irq_a` | 30 | load the 8 hardware sprites from the zone 1 tables `s1_*` of the shown half | <!-- A:GDEV-659 -->
| `irq_b` | 121 | load the same 8 sprites from the zone 2 tables `s2_*` of the same half, then call the music player | <!-- A:GDEV-659 -->
| `irq_c` | 251 | frame clock `th_tick` (label `frame_tick`), star glyph update, screen flip, watchdog, frame flag | <!-- A:GDEV-659 -->

- Each interrupt first acknowledges the raster interrupt (`$D019`), clears the decimal flag with `CLD` (the score code runs with `SED`, and the KERNAL entry does not clear it), and programs the next line and vector. Then it does its work. An interrupt that runs late therefore delays the next one instead of losing it. <!-- A:GDEV-660 -->
- All three lines are below 256, so bit 7 of `$D011` stays 0, and all exist on PAL (312 lines) and NTSC (263 or 262 lines). <!-- A:GDEV-661 -->
- Zones: an object with Y up to 108 is in zone 1, an object with Y 136 or more is in zone 2. Every sprite shape uses only its first 12 lines; lines 13 to 21 of each 64-byte shape block are empty (`main.asm`, segment `sprites`). A sprite at Y 108 keeps its DMA on until cycle 16 of line 129 (Y + 21, the rule of `c64://gamedev/techniques` section 2), so its registers are rewritten at line 121 while DMA is still on. This is safe only because the lines of the old shape that are still fetched after line 121 are empty and the new pointer's remaining lines show nothing. A shape with content below its line 12 would break this reuse. An object with Y 109-135 is invisible but active: it moves and collides; the barrier on screen rows 9 and 10 (lines 123-138) covers only part of the band: a sprite with Y 109-135 would show in lines 110-147, and the barrier covers 16 of those 38 lines. <!-- A:GDEV-662 -->
- A zone holds at most 8 sprites. `build_zones` fills the zones from object 15 down to object 0, so the enemies (objects 6-11) get a sprite before the bombs (4-5) and bullets (1-3). The player is object 0. <!-- A:GDEV-663 -->
- The sprite loads are unrolled, with no loop, so they are short.
- No register changes in the middle of a line, so the interrupts need no stable-raster code. The measured entry jitter is 7 to 9 cycles. <!-- A:GDEV-664 -->
- Bad lines (Y scroll 3: lines 51, 59, ... 243) that overlap `irq_b`: line 123 falls inside the zone 2 load (line 121 to about line 129.5); lines 131, 139, 147 and 155 fall inside the music call (about line 129.5 to 160.8). The measured cycles below include them and the sprite DMA. <!-- A:GDEV-665 -->

## Frame loop

`irq_c` sets `frame_flag`. The main loop waits for it, then:

1. `build_zones` writes the hidden half of the shadow tables (`back`, 0 or 8) from the object state, and the main loop makes that half the shown one (`shown`, `zones_ready`). `irq_a` latches `shown` in `latched`, and `irq_b` uses `latched`, so both zones come from the same frame and no interrupt reads a half-written table.
2. `th_poll` (input) and `game_update` compute the object state that the next frame's `build_zones` shows. The sprites therefore show the input one frame later than the game state.
3. In star phases 6 and 7, one part of the star field copy.

`build_zones` runs first because it must finish before `irq_a` at line 30, and it then does not depend on how long the game logic takes. With `build_zones` after the game logic, the main loop missed line 30 in 3.5 % of NTSC frames in the soak scenario (105 of 3,000 frames). `race_count` counts the frames in which `irq_a` found no new tables; every scenario asserts that it is 0. <!-- A:GDEV-666 -->

The star field: each star is a character 64-71 whose single dot moves down one pixel row per frame (the glyph rows change in `irq_c`). Every 8 frames all star rows move down one character row. The main loop copies the shifted rows into the hidden screen in two parts (`shift_*_1` in phase 6, `shift_*_2` in phase 7), and `irq_c` shows that screen in phase 0 by switching `$D018`. With the whole copy in one frame, the main loop took up to 18,749 cycles of wall time in that frame on NTSC, more than the NTSC frame of 17,095 cycles. <!-- A:GDEV-667 -->

## Test hook, crash record, watchdog

- `th_tick` runs once per frame in `irq_c`, after `irq_c` has programmed the next interrupt (`irq_a` at line 30, far from line 251 as the test hook requires). `th_poll` reads `$DC00`/`$DC01`, or the input tape when the host sets `th_mode`. The game reads only `th_joy`. Start-up writes `$FF` to `$DC00`, so no keyboard column is pulled low while the joystick is read. <!-- A:GDEV-668 -->
- When a host halts the game at `th_halt` (exact mode on hardware, not run on a device), `th_tick` spins inside `irq_c`; after the release it waits for the raster line of the halt and acknowledges the raster interrupt that latched meanwhile, so the chain goes on with `irq_a`. <!-- A:GDEV-669 -->
- `$0316` (BRK) and `$0318` (NMI) point to the crash handlers, which start with `CLD`. The RESTORE key causes an NMI, <!-- A:GDEV-670 --> so it stops the game with reason 2. <!-- A:GDEV-706 -->
- Watchdog: the main loop increments `cr_heartbeat` once per frame. When `irq_c` sees no change for 100 frames, it writes reason 3 with the interrupted PC and halts. <!-- A:GDEV-671 -->
- Start-up does not write the test-hook variables (`th_frame`, `th_mode`, `th_joy`, ...): in exact mode the host sets them after loading the program and before starting it. <!-- A:GDEV-672 -->
- Start-up does not clear the crash record, so `c64_debug diagnose` can read a record written before a reset. In a scenario a crash stops the frame clock, so the run fails at that frame. <!-- A:GDEV-673 -->

## Scenarios

Run each timeline with frame clock `{ label: "frame_tick" }` and `program: { project: "<project directory>" }` (the build outputs), or `program: { prgPath, symbolsFile }`. On the C64U/U64 (exact mode) also pass `tapeAddress: 49152` (`$C000`, free in this game) with `prgPath`: the default tape address after the end of the PRG is `$2B00`, where the music player's variables (`$2991-$2B0A`) would overwrite the tape. With `program.project` the default tape goes after the highest segment end instead (`$4100`); for this reason the manifest declares screen B (`$3000-$33FF`) and the character set (`$3800-$3FFF`) as segments, although the PRG does not contain them. `c64_test` `matrix` with `axes: { videoStandard: ["PAL", "NTSC"] }` runs both standards; run `frames-pal.json` with `["PAL"]` and `frames-ntsc.json` with `["NTSC"]`. <!-- A:GDEV-674 -->

| Scenario | Frames | Checks |
|---|---|---|
| `start` | 301 | title text, state 0, no sprites, SID voice active, watchdog quiet | <!-- A:GDEV-675 A:GDEV-704 -->
| `play` | 209 | fire starts the game; zone 1 holds the 6 enemies and zone 2 the ship; 30 frames left move the ship from X 172 to 82; fire starts bullet 1; 100 frames right stop at X 320; the shown screen (`front`, `$D018`) flips between frames 200 and 208 | <!-- A:GDEV-675 A:GDEV-704 -->
| `gameover` | 1771 | with no input the ship loses 3 lives; "game over", then the title, then a new game with 3 lives | <!-- A:GDEV-675 A:GDEV-704 -->
| `soak` | 3000 | moving and shooting for 60 s (PAL): level 9 reached, score of at least 100, watchdog counter at most 1 | <!-- A:GDEV-675 A:GDEV-704 -->
| `frames-pal`, `frames-ntsc` | 401 | picture hashes at frames 100, 101 and 400 of a game | <!-- A:GDEV-675 A:GDEV-704 -->

Every scenario except the picture-hash ones also asserts `race_count` = 0. The scenarios use the labels `frame_tick`, `state`, `lives`, `level`, `ox_lo`, `ox_hi`, `bullet1`, `n1`, `n2`, `front`, `sc1`, `cr_stall` and `race_count`. Screen text is compared in lower case: the character set at `$3800` sets bit 1 of `$D018`, which `screenText` reads as the lower-case set. <!-- A:GDEV-676 -->

Results on VICE 3.10 (`x64sc`), PAL and NTSC: all six scenarios pass in the run of 2026-12-04 (`test/gd2Exemplar.test.mjs` with `VICE_TEST_TARGET=vice`, which CI does not run). The following mutation results are from the author's run of 2026-12-01 and were not repeated: changes checked to make the scenarios fail: with `th_poll` reading `#$FF` instead of `$DC00`, `play` fails at frame 30 (state 0, title text still shown); with a `BRK` before `new_wave`, `soak` fails at frame 370 because the frame clock stops; with `build_zones` after the game logic, `soak` on NTSC fails on `race_count` (44 at frame 1000). <!-- A:GDEV-677 -->

## Measured raster headroom

`c64_debug` `profile_frame` on VICE 3.10, 600 frames of play at level 1, cycles from the interrupt label to the end label (`irq_a_end`, `irq_b_music`, `irq_b_end`, `irq_c_end`; `main_work` to `zones_done`, `logic_done` and `main_done`). The end line adds about 45 cycles for the interrupt entry and the KERNAL handler. PAL has 63 cycles per line and 19,656 per frame; NTSC (6567R8) 65 and 17,095.

| Work | Cycles PAL (max) | Cycles NTSC (max) | Ends at line PAL / NTSC | Deadline | Headroom PAL / NTSC |
|---|---|---|---|---|---|
| `irq_a` zone 1 load | 358 | 358 | 36.4 / 36.2 | line 50 (top of the display) | 13.6 / 13.8 lines | <!-- A:GDEV-678 -->
| `irq_b` zone 2 load | 489 | 488 | 129.5 / 129.2 | line 136 (first zone 2 Y) | 6.5 / 6.8 lines | <!-- A:GDEV-678 -->
| `irq_b` with music | 2,462 | 2,462 | 160.8 / 159.6 | line 251 (`irq_c`) | 90 / 91 lines | <!-- A:GDEV-678 -->
| `irq_c` | 566 | 566 | 260.7 / 260.4 | line 30 of the next frame | 81 / 33 lines | <!-- A:GDEV-678 -->
| main loop to `zones_done` (`build_zones`) | 865 | 865 | 274.4 / 10.7 of the next frame (273.7 counted from the start of the frame with `irq_c`) | line 30 of the next frame | 68 / 19 lines | <!-- A:GDEV-678 -->
| main loop to `logic_done` | 1,717 | 1,717 | | next `irq_c` | | <!-- A:GDEV-678 -->
| main loop, frame with a shift part (wall time with `irq_a` and `irq_b`) | 9,951 | 12,845 | | next `irq_c` | about 9,100 / 3,700 cycles | <!-- A:GDEV-678 -->

The music player's worst case measured by SIDWave is 2,258 cycles per call; its estimated upper bound is 3,595. With the music in `irq_b`, even the upper bound ends near line 187 on PAL and 185 on NTSC, well before line 251. <!-- A:GDEV-679 -->

## Limits

- The tightest deadline is the zone 2 load (about 6.5 lines). <!-- A:GDEV-680 -->
- A zone with more than 8 objects drops the lowest-numbered ones for that frame. <!-- A:GDEV-681 -->
- The sprites show the input one frame after the game state (see Frame loop).
- The VICE scenario runs are described under Scenarios; no exact-mode run exists on a U64 or C64U yet (not verified). <!-- A:GDEV-682 -->
