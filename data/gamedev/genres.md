# C64 Game Genres: Tracks, Budget Terms, Routing

**Summary:** Genre guide entry point. It states what the two tracks (modern Ultimate, the default, and stock C64) change for every genre, defines the cycle-budget terms the genre sections use, and routes each genre to its section in `c64://gamedev/genres-action` or `c64://gamedev/genres-world`.
**Read when:** the game type is known; then read only the section of that genre. Frame loop, memory templates and the target decision: `c64://gamedev/architecture`, `c64://gamedev/index`. Code recipes: `c64://gamedev/techniques`.

Each genre section lists: reference games (classic and recent, each technique claim with a public source in the registry), screen, sprites, collision, data, input, sound, memory, a PAL cycle budget for the stock track, what the modern track changes, and pitfalls. Statements without a game name are design advice, not claims about a game. C64-Wiki is a community wiki (a secondary source); a reconstruction or analysis by a third party is named as such.

## 1. Two tracks
| | Stock C64 (AUTHENTIC in `c64://gamedev/index`) | Modern Ultimate (MODERN: C64U, U64 family; default) |
|---|---|---|
| CPU | 1 MHz; every budget line below must fit | turbo up to 48 MHz (U64) or 64 MHz (C64U, Elite II) after detection (`c64://gamedev/techniques` section 10); game speed still follows the frame count (`c64://gamedev/architecture` section 1) | <!-- A:GDEV-544 A:GDEV-124 A:GDEV-705 -->
| Data | 64 KB; levels from disk with a fastloader, or a cartridge | REU of up to 16 MB: whole worlds, precomputed tables, sprite and charset banks, swapped code (`c64://ultimate/reu`) | <!-- A:GDEV-545 -->
| Loading | 1541 with an IRQ loader while the game runs | UCI file loads and REU preload from USB or SD (`c64://ultimate/uci`, `c64://ultimate/streaming`) | <!-- A:GDEV-546 -->
| Sound | one SID, 3 voices | several SIDs (`c64://ultimate/multisid`), sampled audio from the REU (`c64://ultimate/streaming`) | <!-- A:GDEV-547 -->
| Graphics | VIC-II modes | VIC-II modes, runtime palette, Upic pictures (`c64://ultimate/upic`) | <!-- A:GDEV-548 -->
| Network | none without an add-on (RR-Net, 64NIC+ or WiC64, `c64://gamedev/genres-world` section 7) | UCI sockets, port 64 (`c64://ultimate/networking`) | <!-- A:GDEV-548 -->
| Release | PRG, D64 or CRT for any C64 | PRG with a sidecar `.cfg`, and a 1 MHz path or a clear message where a feature is missing |

What stays on 1 MHz timing in turbo:
- The VIC-II raster and the CIA timers keep C64 timing at every speed (measured), so raster IRQs and code that waits on `$D012` keep working. <!-- A:GDEV-515 -->
- Cycle-counted code (stable-raster delays, splits written at a fixed cycle, open side borders, FLD and VSP, digi playback timed by loops, fastloader transfer loops) runs too fast under turbo. <!-- A:ULT-059 -->
  Drop to 1 MHz around such code with `lda #0 / sta $d031` and restore the speed afterwards, or replace the delay loop by a raster wait. <!-- A:ULT-052 -->
  The `$D031` write works only when `Turbo Control` is the registers mode (`C64U Turbo Registers`, `U64 Turbo Registers`) or `TurboEnable Bit`, set by hand. The machine profile of the game-development skill (step 9) sets `Manual`, where `CPU Speed` applies, `$D031` reads `$FF` and no program can force 1 MHz: a game with cycle-counted code does not use that profile's turbo. <!-- A:GDEV-638 A:ULT-029 A:ULT-030 A:ULT-031 -->
- `$D031` bit 7 removes the bad-line and sprite stalls, so code that counts on those stalls changes its timing with that bit set. <!-- A:ULT-047 -->
- After a start the core keeps 1 MHz for a few seconds (`c64://ultimate/hardware`). <!-- A:ULT-060 -->
- An REU transfer halts the CPU, and an interrupt due during it runs after its end. With the screen blanked, a 1,000-byte fetch holds the CPU for about 16, 8 and 5 PAL raster lines at 1, 2 and 3 MHz (1, 2 and about 3 bytes per PHI2 tick, before setup overhead); with the screen on it is slower (`c64://ultimate/reu`). Start a transfer where no raster IRQ is due for that long (for example in the lower border before the frame-start IRQ), or split it. <!-- A:REU-060 A:REU-061 A:REU-064 A:GDEV-788 -->

## 2. Budget terms (PAL, 1 MHz) <!-- A:GDEV-711 -->
| Term | Cycles | Basis |
|---|---|---|
| `frame` | 19,656 | 63 cycles x 312 lines (NTSC 65 x 263 = 17,095) |
| `badlines` | 1,081 | text or bitmap screen, 25 bad lines: whole-frame cost measured at 1 MHz on the U64 and C64U bench (`c64://gamedev/architecture` section 3; each bad line stops the CPU for 40-43 cycles) | <!-- A:GDEV-512 -->
| `dma(NxH)` | 2·N·H + 3·⌈N/8⌉·H | N sprites of H lines in bands of up to 8 on the same lines: 2 cycles per sprite and line, plus a 3-cycle BA lead per band and line (Bauer 3.8.1); `dma(8x21)` = 399 |
| `mux(N)` | 173·N - 733 (N > 8) | multiplexer of `c64://gamedev/techniques` section 2 with the IRQ handler of section 1, run on a 6502 model: 691 for the frame-start IRQ that places 8 sprites, 173 for each IRQ that places one more, 133 for the last. Not included: the sort (main loop, part of `logic`); for a sprite less than 3 lines after the previous one, a busy wait of up to 3 raster lines instead of an IRQ; the longer entry through the KERNAL (`$0314`) |
| `scroll(K)` | 8,640 / K | shift 24 rows of screen RAM (960 bytes at 9 cycles) into the hidden screen, spread over K frames |
| `colour(R)` | 360·R | shift or rewrite R rows of colour RAM (40 bytes at 9 cycles), all in the frame of the screen swap: colour RAM exists once, so it cannot be prepared in advance; `colour(24)` = 8,640, more than the 7,056 cycles of the 112 non-display PAL lines, so the shift runs behind the beam (each row after the raster has passed it) or is split at a raster line (techniques section 3) |
| `flip(K)` | 9,000 / K | write a 1,000-byte room into the hidden screen (at least 9 cycles per byte), spread over K frames; its colour RAM is `colour(25)` in the swap frame |
| `bmclear(K)` | 41,003 / K | clear an 8,000-byte bitmap with 40 `sta abs,x` per pass (stride 200, X from 200 down to 1; 127 bytes of code), over K frames; a `sta abs` per byte (4 cycles) would need 24,000 bytes of code |
Terms divided by K are rounded up. The genre sections write each stock budget as one line, `frame - costs = logic`, for the worst frame (the frame of the screen swap where there is one); a test recomputes every term from the formulas above and checks each line.
Every other term (`music`, `road`) is an allocation: measure it and keep it under the allocation. For `music` use the SIDWave game build's `cycles.estimatedWorst` (estimated upper bound of a play call) times the play calls per frame; `cycles.worst` is only the highest measured value. `c64_debug` `profile_frame` and `profile_border` measure routines. <!-- A:GDEV-636 A:GDEV-615 A:GDEV-616 -->
- NTSC (6567R8): subtract 2,561 (19,656 - 17,095) from the `logic` result of every line, or budget for NTSC and let PAL idle. <!-- A:GDEV-712 -->
- Modern track: the 48 MHz setting gives 836,375 CPU cycles per PAL frame with the screen on and 8 sprites, the 64 MHz setting 1,121,520 (measured). The CPU work outside `logic` of every stock budget line (all terms except `frame`, `badlines` and `dma`, which the measured frame already contains) is at most 16,719 cycles, 2.0 % of the 48 MHz frame. <!-- A:GDEV-516 A:GDEV-705 A:GDEV-713 -->
  At turbo, I/O reads are slower than RAM (colour RAM not measured, `c64://ultimate/hardware`) and a wait for a raster line lasts as long as at 1 MHz. Turbo removes the CPU limit; what remains are the 1 MHz raster positions above, 8 sprites per raster line and one colour RAM. <!-- A:ULT-057 A:GDEV-036 A:GDEV-048 -->
- Multiplexer ceiling under the placement code and sort-stage check of `c64://gamedev/techniques` section 2: the 8 writes of a row take up to 1,247 cycles (about 20 lines), so full rows of 8 need 41 lines between rows (5 rows, 40 sprites; rows 24 lines apart keep 36 of 64). Placing each sprite at the first line the check allows, after a first row of 8 at Y 50, keeps 60 sprites, the last at Y 227. The VIC alone allows reuse from Y + 21 (techniques section 2); sprite DMA is not included, and engines show far fewer because of CPU time. <!-- A:GDEV-714 -->

## 3. Genre router
| Genre | Section | Also read |
|---|---|---|
| Single-screen arcade, maze | `c64://gamedev/genres-action` 1 | `c64://gamedev/exemplar` (Starfall) |
| Platformer (flip-screen, scrolling) | `genres-action` 2 | techniques 3 (scrolling), 4 (collision) |
| Shoot-'em-up (horizontal, vertical) | `genres-action` 3 | techniques 2 (multiplexer), 3 |
| Run-and-gun, action platformer | `genres-action` 4 | techniques 2, 3, 9 (compression) |
| Beat-'em-up, fighting | `genres-action` 5 | techniques 2, 5 (input) |
| Sports | `genres-action` 6 | techniques 2, 5 |
| Racing (pseudo-3D road, top-down) | `genres-action` 7 | techniques 1 (raster IRQ), 3 |
| Rhythm, music | `genres-action` 8 | techniques 6, `c64://ultimate/multisid`, `c64://ultimate/streaming` |
| Puzzle (falling block, cave) | `c64://gamedev/genres-world` 1 | techniques 4, 7 (random numbers) |
| Action-adventure (flip-screen, metroidvania) | `genres-world` 2 | architecture template A, techniques 3, 9 |
| RPG | `genres-world` 3 | architecture template D, `c64://ultimate/reu` |
| Adventure (text parser, graphic) | `genres-world` 4 | architecture template D, techniques 11 (bitmap) |
| Strategy, simulation | `genres-world` 5 | architecture section 2 (state machine) |
| 3D (wireframe, filled vector, raycaster) | `genres-world` 6 | techniques 11, 12 (bitmap, multiply) |
| Multiplayer (same machine, 4 players, network) | `genres-world` 7 | `c64://ultimate/networking` |
