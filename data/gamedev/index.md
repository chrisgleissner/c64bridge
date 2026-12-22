# C64 Game Development: Entry Point

**Summary:** Start here when asked to develop a C64 game. Pick a target (MODERN = Ultimate devices, default; AUTHENTIC = stock PAL/NTSC C64), read the genre section that the reading plan names, and start; read another section when you write the part that it covers. Then iterate with the dev loop below.
Code recipes are in the resources named in the task table below; Ultimate-only facts live in `c64://ultimate/*` and are not repeated here.
**Read when:** the task is "write/port/extend a game" in any language, before reading anything else.

## Target decision
Default MODERN. Switch to AUTHENTIC if the request says authentic, stock, real C64, original hardware, VICE-compatible, cartridge/disk release for any C64, or "no turbo/REU".
State the chosen target in your first reply.

| | MODERN (C64U and the Ultimate 64 family: U64, Elite, Elite II) | AUTHENTIC (stock C64, VICE) |
|---|---|---|
| CPU | turbo through `$D031` when `Turbo Control` is the registers mode (`U64 Turbo Registers` on the Ultimate 64, `C64U Turbo Registers` on the C64 Ultimate) or `TurboEnable Bit`; the item exists in the U64-family firmware only; probe, never assume (techniques section 10) | 1 MHz, count cycles | <!-- A:GDEV-544 -->
| RAM | 64 KB + REU of 128 KB to 16 MB when `RAM Expansion Unit` = `Enabled` (item `REU Size`) | 64 KB (+ REU only if asked) | <!-- A:GDEV-545 -->
| Loading | PRG, D64, CRT, UCI file load, REU preload (`REU Preload` = `Enabled`) | PRG/D64/CRT, KERNAL or fastloader | <!-- A:GDEV-546 -->
| SID | one SID at `$D400`; further SIDs need address settings such as `SID Socket 1 Address` and `UltiSID 1 Address` (`c64://ultimate/multisid`) | one SID at `$D400` | <!-- A:GDEV-547 -->
| Extras | UCI, runtime palette and Upic (software hi-colour) | none | <!-- A:GDEV-548 -->
| Forbidden | assuming any feature without detection and fallback message | `$D030/$D031`, UCI, REU, SIDs above `$D400`, turbo-timed loops |
| Test | VICE (logic, REU only) then hardware | VICE `x64sc`, then hardware at 1 MHz |
A U2 family cartridge (U2, U2+, U2+L) is not a MODERN target: it has no `Turbo Control` item and no U64 palette or SID settings, because the firmware code for them (`u64_config.cc`) is built only for the U64 family. <!-- A:GDEV-549 -->
The firmware code for UCI and the REU is built for the U2 family and the U64 family alike; whether a given cartridge has the hardware for a REU is not verified here, so check `c64://ultimate/hardware` and `c64://ultimate/uci` for the device before using them. <!-- A:GDEV-550 -->
A stock-C64 version of a MODERN design: drop the detection and `.cfg`, budget 17,783 cycles per PAL frame with a text screen and eight double-height sprites (`c64://gamedev/architecture` section 3; fewer with more or taller sprites; measured at 1 MHz on an Ultimate 64 Elite, firmware 3.15a, and for PAL in VICE; a stock C64 and the C64U were not measured) and 15,222 on NTSC (U64 only), one SID, no REU (levels from disk or RAM, `c64://gamedev/architecture` template A or D), 1 MHz timing, test in VICE. <!-- A:GDEV-514 A:GDEV-789 -->

## Reading plan
Before you start, read only the first document of the row, the section of the genre. Read the others when you write the part that they cover, one section at a time: a `#` names the useful sections by number or title, and a long document without `#` answers with the names of its sections. The section of the genre has a stock C64 track and a modern track; use the modern one unless the target decision above chose AUTHENTIC. `c64://gamedev/genres` explains the tracks and budget terms and helps when the genre is unclear.

| Game type | Read |
|---|---|
| Single-screen arcade, maze | `c64://gamedev/genres-action#1`, `c64://gamedev/architecture`, `c64://gamedev/techniques#1,4,5,6`, `c64://graphics/sprite-charset/best-practices#sprite-workflow,character-set`; to copy from: `c64://gamedev/exemplar` |
| Platformer | `c64://gamedev/genres-action#2`, `c64://gamedev/architecture`, `c64://gamedev/techniques#1,2,3,4,5,6`, `c64://graphics/vic/spec`. MODERN adds `c64://ultimate/hardware#turbo`, `c64://ultimate/reu` (levels), `c64://ultimate/multisid` (music on several SIDs) |
| Shoot-'em-up, run-and-gun | as for a platformer, with `c64://gamedev/genres-action#3` or `c64://gamedev/genres-action#4` |
| Beat-'em-up or fighting, sports, racing, rhythm | `c64://gamedev/genres-action#5`, `#6`, `#7` or `#8`, `c64://gamedev/architecture`, `c64://gamedev/techniques#1,2,3,5,6` |
| Puzzle / board / card | `c64://gamedev/genres-world#1`, `c64://gamedev/architecture#1,2,4,5`, `c64://gamedev/techniques#5,7`, `c64://graphics/sprite-charset/best-practices#character-set` |
| Action-adventure, metroidvania, strategy, 3D | `c64://gamedev/genres-world#2`, `#5` or `#6`, `c64://gamedev/architecture`, `c64://gamedev/techniques#3,9,11,12` |
| RPG / adventure, lots of data | `c64://gamedev/genres-world#3` or `#4`, `c64://gamedev/architecture`, `c64://gamedev/toolchain#4,7` (packaging, REU image), `c64://gamedev/tools#5` (loaders, crunchers), `c64://ultimate/reu`, `c64://ultimate/uci#registers,exchange,detection,target-1-and-2` |
| Hi-colour Upic game | `c64://ultimate/upic`, `c64://ultimate/hardware#turbo,detecting-an-ultimate`, `c64://ultimate/reu`, `c64://gamedev/architecture`, `c64://gamedev/toolchain#4,7`; no hardware sprites. Pictures or animation loaded from storage: `c64://ultimate/streaming` |
| Music/sound-heavy | `c64://gamedev/genres-action#8`, `c64://gamedev/techniques#6`, `c64://gamedev/workflow#4`, `c64://sound/sid/spec`; MODERN adds `c64://ultimate/multisid`, and `c64://ultimate/streaming` for sampled audio |
| Networked / multiplayer game | `c64://gamedev/genres-world#7`, `c64://ultimate/networking`, `c64://ultimate/uci#registers,exchange,detection,target-3`, `c64://gamedev/architecture#1,2,3` |

## Task finder
| Task | Where |
|---|---|
| Frame loop that plays the same at 1 MHz and turbo; cycle budget per frame | architecture sections 1 and 3 |
| Detect and enable turbo; speed probe | techniques section 10, `c64://ultimate/hardware` |
| Detect REU and its size; load a level from REU to `$4000` | `c64://ultimate/reu` (Recipes, Size detection) |
| Raster IRQ chain, raster timing, stable raster, open top/bottom border | techniques section 1 |
| Open side border, FLI | techniques section 13 (with "Stable raster" of section 1) |
| Sprite multiplexer, collision, scrolling, input | techniques sections 2, 4, 3, 5 |
| Music and SFX, several SIDs, NTSC speed | techniques section 6, `c64://ultimate/multisid` |
| Memory map, VIC bank, safe zero page | architecture sections 4 and 5 |
| Bitmap, multicolour text and bitmap setup, pixel address | techniques section 11 |
| 8/16-bit multiply and divide routines | techniques section 12 |
| Build, `.cfg`, REU image, crunch, D64 with several files, CRT | toolchain |
| Load and save files (levels, high scores), next part from disk | `c64://drive/spec#files-in-a-program` |
| Typed line, two-word parser, print a number, copy, compare | `c64://assembly/recipes` |
| Pick a compiler, UCI library, loader, cruncher, asset tool, music tool, test tool, host CLI | `c64://gamedev/tools` |
| C compilers: zero page, calling convention, linker config, startup (cc65, Oscar64, llvm-mos) | toolchain section 1 |
| Two-player game over the network, high-score upload | `c64://ultimate/networking` |
| Stream PCM or pictures from USB/SD | `c64://ultimate/streaming` |
| Design by genre: screen, sprites, data, budget, stock and modern track, reference games | `c64://gamedev/genres` |
| Real code to study, licences | references |
| Explaining a crash on hardware (`c64_debug diagnose`) | `c64://gamedev/crash-record` |
| Scenario tests, unit tests, cycle measurement, sound calls, device setup: exact arguments | `c64://gamedev/workflow` |
| A complete working game to copy from: project manifest, two-zone sprite split, frame loop, music, scenarios | `c64://gamedev/exemplar` |

## Resource table (KB, bytes/1000 of the served text, rounded up to 0.1; a test keeps them within 5 %)
| URI | Content | KB |
|---|---|---|
| `c64://gamedev/index` | this page | 13.0 |
| `c64://gamedev/architecture` | frame loop, state machine, cycle budgets, VIC bank, safe zero page, memory-map templates | 17.0 |
| `c64://gamedev/techniques` | raster IRQ and timing, stable raster, open borders, multiplexer, scrolling, collision, input, music, RNG, PAL/NTSC, start-up checks, bitmap modes, multiply/divide, text scroller, side border, FLI | 39.5 |
| `c64://gamedev/toolchain` | assemblers, a complete C program, C compiler runtimes (zero page, calling convention, linker, startup), build, crunchers, test loop, D64, CRT (8 KB and banked), `.cfg` and REU image | 29.9 |
| `c64://gamedev/references` | projects and games to learn from, licences | 14.0 |
| `c64://gamedev/tools` | one default tool per job: assembler, C, UCI library, host CLI, loader, cruncher, assets, tests; licence consequences | 16.1 |
| `c64://gamedev/crash-record` | 16-byte crash block for hardware diagnosis, BRK/NMI/watchdog handlers, fixture | 9.7 |
| `c64://gamedev/test-hook` | test-hook contract and include for `c64_test` scenarios | 15.6 |
| `c64://gamedev/workflow` | calls and arguments to debug, measure, test, lint, add sound, set up a device | 14.1 |
| `c64://gamedev/exemplar` | Starfall reference game: design, memory map, raster plan with measured PAL/NTSC headroom, scenarios; files at `c64://gamedev/exemplar/<path>` | 14.5 |
| `c64://gamedev/genres` | genre entry: stock and modern tracks, 1 MHz timing under turbo, budget terms, genre router | 8.9 |
| `c64://gamedev/genres-action` | arcade, platformer, shoot-'em-up, run-and-gun, fighting, sports, racing, rhythm | 18.9 |
| `c64://gamedev/genres-world` | puzzle, action-adventure, RPG, adventure, strategy, 3D, multiplayer | 16.8 |
| `c64://ultimate/hardware` | turbo, SIDs, video, detection, config | 40.0 |
| `c64://ultimate/leds` | keyboard and case lights of the C64U | 10.5 |
| `c64://ultimate/networking` | UCI sockets, port 64 DMA service, modem emulation, measured latency, peer, relay and host-fed recipes | 21.8 |
| `c64://ultimate/streaming` | sampler PCM format, rates, REU ring buffer, Upic picture files, animation rules, per-frame scheduling | 9.9 |
| `c64://ultimate/multisid` | 8-10 SIDs: limit, address map, split, mixer, LOAD_CONFIG, detection | 15.9 |
| `c64://ultimate/reu` | REU registers, recipes, loading paths, streaming | 21.2 |
| `c64://ultimate/uci` | UCI commands, DOS, safe use in a game | 39.4 |
| `c64://ultimate/upic` | Upic technique, framebuffer, palette, limits | 16.8 |
| `c64://ultimate/bench` | benchmark programs and method (measured figures: hardware, reu, architecture) | 13.4 |
| `c64://graphics/vic/spec` | VIC-II registers, banks, bad lines, timing | 22.7 |
| `c64://graphics/sprite-charset/best-practices` | sprites, charsets, tool use | 13.8 |
| `c64://memory/map`, `c64://memory/zero-page-and-workspace` | address map; low memory: free zero page, KERNAL vectors and flags | 14.9, 18.4 |
| `c64://io/cia/spec`, `c64://io/spec` | CIA timers, keyboard/joystick; I/O area overview | 12.7, 6.9 |
| `c64://sound/sid/spec`, `.../file-format`, `.../best-practices` | SID registers, PSID header, note tables | 11.3, 8.2, 9.9 |
| `c64://assembly/6510-spec` | opcodes, cycles, addressing | 27.7 |
| `c64://vice/binary-monitor-spec` | wire protocol, only for maintainers of a VICE client | 37.9 |
| `c64://drive/spec` | tested code for files, status, directory, next part; DOS commands and errors, disk layout | 18.5 |
| `c64://assembly/recipes` | text input, numbers, fill, copy, compare, two-word parser | 4.8 |
| `c64://kernal/rom-routines` | KERNAL entry points and what they return | 28.5 |

## Dev loop with c64bridge
1. Choose backend: `c64_select_backend` (`vice` for fast logic/debug, `c64u` for turbo, UCI, Upic, real timing, REU preload).
2. Small code: `c64_program` `upload_run_asm` (built-in assembler: ca65, 64tass, ACME and Kick Assembler spellings of data, fill, align, `.if`, `.include`, `.incbin`, macro and repeat directives; `.segment` is accepted, but there is no linker, and segment ranges are checked only by `c64_project`; `data/assembly/assembly-spec.md`). Projects: `c64_project` `toolchain: "64tass"` (`builtin` when no external assembler is installed); tools and libraries: `c64://gamedev/tools`; then `c64_program` `run_prg` (`location: "host"` uploads a PRG from the host; `location: "device"` runs one on device storage; VICE takes host paths) or `run_crt`. <!-- A:TCH-019 -->
3. Verify: `c64_memory` `read_screen`, `wait_for_text`, `read`; `c64_graphics` `capture_frame` (`format: "png"`) for screenshots; `c64_input` `joystick`/`key` to drive the game.
4. Test: `c64_test` `run_scenario` runs frame-synced input and assertions (sprite position, memory, screen text, picture hash) keyed by frame number on VICE and, with the test hook, in exact mode on the C64U/U64 (the hardware exact mode is not run on a device yet); `record` stores played input as a timeline file and `replay` runs it; give the game the test hook (`c64://gamedev/test-hook`).
5. Debug: breakpoints and stepping on VICE only: `c64_debug` `create_checkpoint` (breakpoint), `wait_for_state`, `get_registers`, `step`; when something is wrong, start with `diagnose` and the symptom table in `c64://skills/memory-debug`. `diagnose` and `profile_border` also work on hardware (`c64://gamedev/crash-record`).
6. Hardware-only checks: turbo, UCI, Upic, SID layout, REU timing (VICE REU DMA timing differs from the Ultimate), real raster stability. Do not accept VICE timing for modern targets. <!-- A:TCH-033 A:REU-070 -->
7. Capture a frame after every hardware run.
