# Changelog

## 1.12.0 - 2027-01-01

### Breaking Changes

- `c64_sound record_analyze` and `analyze` on VICE record the sound that VICE computes; before, they recorded the microphone of the computer
- `c64_sound analyze` and `record_analyze` refuse an `expectedSidSource` that cannot be read; before, they gave a verdict without a comparison
- list requests with an unknown cursor are refused with error -32602
- `c64_graphics render_bitmap` matches colours by perceived distance instead of the distance of the red, green and blue values, and against the screen colours of the active backend unless `palette` names others, so the same call can give another picture

### Features

- `c64_graphics convert_sprites` and `convert_tiles` draw finished pictures by name: `draw: "snail, angry dragon, key #7"`. The server has about 580 subjects, among them 211 sprites and 66 background tiles drawn in C64 pixels, and repeating materials such as grass, water and brick. The answer names in `missing` what it lacks
- Movements by name, such as `anim: "right: walk @8fps; left: right flip"`, for finished pictures and for your own drawings, at 1 to 60 pictures per second. The include file has the data and the routine that plays them, also for several objects at once
- Drawings as SVG, also animated, as rows of colour digits or as the picture of an image generator become sprites, tiles, fonts, PETSCII screens and bitmaps, with a preview in the answer
- Figures of several sprites, up to 192x210 pixels, and large opponents made of characters with sprite parts, each with the code that places and animates them
- `c64_sidsource compile` turns a score into a C64 program in one call
- SIDSource 0.19.0: seven new example songs, and the language specification says in which player call notes, tables, slides and tempo changes take effect. Many corrections of the player; some scores compile to other bytes than before
- `c64_graphics` help starts with the calls that do most jobs
- a Codex client gets short server instructions, because it repeats them in the description of every tool
- the server instructions name the first call for music and for pictures
- `c64_program run_and_check` reports the music of a program: tempo, key, notes and range of each voice, long rests, and the time after which the tune starts again
- `c64_graphics render_bitmap` has the modes `afli` (hires) and `fli` (multicolour), with new screen colours on every raster line, and takes one when it is measurably closer to the picture; a viewer program shows it on PAL and NTSC and keeps the CPU busy. In `afli` two sprites with pixels of their own draw the three left columns, where the VIC-II cannot read screen colours
- `c64_graphics render_bitmap` with `diffusion` searches the colours of cells and lines together with their pixels against the error that is left after a small blur, in all four modes, and `quality` says whether another call can get closer
- `c64_graphics render_bitmap` converts any picture with the colours that fit each cell best, chooses hires or multicolor and the background itself, and writes a runnable PRG with `outputPath: "name.prg"`
- `c64_graphics capture_frame` writes the picture to a file with `outputPath`, and `area: "screen"` gives exactly the 320x200 pixels of the screen (VICE)
- `c64_sound record_analyze` and `analyze` work on VICE: they record the sound that VICE computes, without audio hardware or PortAudio, up to 120 s, and `outputPath` keeps the WAV file. `sid_silent` checks run on VICE too.
- `c64_program run_and_check` shows the text of the screen when the program ended at the BASIC prompt, and a step that waits for `READY.` counts as done then
- `c64_program run_js` has `disassemble(a, n)`, which lists code in memory with its labels, also after a program has unpacked itself
- `c64_sound record_analyze` and `analyze` list at most 12 notes, marked as uncertain, when there is no verdict on the pitch, and say how many were found
- `c64_rag` answers how to set the border and background colour

### Bug Fixes

- `run_and_check` with `cases` no longer cuts a transfer of the 1541 short. Before, its look at the machine could end one, so that a correct program failed with a part of its file, or a disk command was lost, more often in long transfers
- a VICE resource that is refused is answered with what to use instead
- `run_js` and `run_and_check` start every run at the same cycle. Before, `compare` could report differences between two equal programs that read a timer or the jiffy clock
- a VICE that ended between two calls is reported, and its labels are dropped. Before, it was started again without a word, and the next call read an empty machine
- an answer that does not come from an Ultimate, such as the page of a router, or that lists errors, is a failure. Before, memory writes, configuration changes and resets reported success
- `c64_config snapshot` and `restore` are complete again on VICE 3.10
- `c64_stream status` reports a device that refuses or does not answer
- errors of a device name the next step: network password, address, or a call that was cut off
- a checkpoint that stops the CPU while a program is loaded is named with what to do; a cancelled `create_checkpoint` removes its checkpoint
- `c64_vice` snapshots: a missing or foreign file and a folder that cannot be written are named
- `c64_program batch_run` gives the reason of a failure and the number of programs that did not run
- `run_and_check` and `run_js` accept `location: "host"` and `verify: true` from `run_prg`, which describe what they do anyway
- a signal that ends the server cancels its running calls, so that the server and VICE end sooner

## 1.11.0 - 2026-12-27

### Features

- streams over Wi-Fi: `capture_frame`, `capture_sequence`, `record`, `record_analyze` and `c64_stream` work without an Ethernet cable. `auto`, the default, uses Ethernet when it is free and reaches this computer, and Wi-Fi otherwise. This needs firmware with the Wi-Fi streams of GideonZ/1541ultimate#1223, which is in no firmware release yet. With older firmware, streams use Ethernet as before
- `capture_frame` takes a screenshot without a stream when the firmware has `machine:screenshot`, and uses the Ethernet stream otherwise
- a stream that another program receives is not interrupted when the firmware lists its streams. The error names the receiver; `C64BRIDGE_STREAM_TAKEOVER=1` replaces it
- sound is used only when its sender and format are known, so a packet in another format cannot become loud noise

## 1.10.0 - 2026-12-26

### Features

- VICE plays scores with up to ten SIDs, up from eight. This needs VICE 3.11; an older VICE gets an error that names the version it needs
- `output: sid` writes scores with more than three SIDs, up to ten, as SID files of version 5, the format of HVSC 86. SIDs move to addresses that the format allows, and a warning names everything that the file cannot hold. The Ultimate cannot play these files yet, so play such a score with `output: prg`
- the Docker image has VICE 3.11, and the built-in knowledge on VICE is checked against it
- sidsource 0.15.0 and libsidplayfp-wasm 1.3.0: version 5 files and tunes for the FM chip can be read, rendered and traced

### Bug Fixes

- with VICE 3.11, the debugger names the sources of interrupts again, and a program recovers from a CPU jam

## 1.9.1 - 2026-12-23

### Features

- sidsource 0.14.1 with SIDSource 1.8: samples next to three voices (`samples` with `method: oscillator` or `volume_fast`), chord notes such as `C4:m7`, `extends` for instruments, ramps, exact write timing and two SIDs. Scores of version 1.7 give the same output as before
- `c64_sidsource reconstruct` with `audible: true` recovers a score that aims at the sound of a SID file, samples included. `c64_sidsource compare` with `audible: true` calculates from hearing thresholds how much of a replica sounds different from the original, and where; the result was not checked with listeners. Both report progress, can be cancelled and run as tasks
- a score with `samples` can be compiled and played with `output: sid`; the file is an RSID, which needs a complete C64 or its emulation
- samples that a tune plays on a later SID are recovered on that SID. When a tune plays samples in two places, `unsupported` in the result of `reconstruct` names the ones that the score does not contain
- imports: SID Factory II drivers 12 to 16 and CheeseCutter stereo files. Exports: up to six voices on two SIDs for GoatTracker, SID-Wizard and CheeseCutter
- `c64_sidsource sample_render` renders at up to 10,000 Hz, the highest rate of `volume_fast`
- `c64_program run_js` calls single routines: `call("label", {a, x, y})` runs one and gives its registers and its exact number of cycles, so a routine can be checked with many inputs, and against an older version with `compare`, without a test program in assembly

### Bug Fixes

- tool list and help say what `c64_program run_js` is for: the JavaScript is a test that runs on the host and plays and reads the C64 program. `run_and_check` is described as the test for crashes and hangs
- playback: a player with `volume_fast` or `oscillator` samples keeps the CPU and ignores the KERNAL vectors, so silencing or replacing it resets the machine, and the result of the playback says so in advance
- `c64_sound play` of an RSID on VICE warns that its samples are missing and names the way to recover them
- `c64_sidsource convert` accepts an inline score given as an object
- VICE without warp mode keeps its sound: since 1.9.0 the fast boot ran it at a speed at which its SID emulation stops for good, so `-sounddev pulse` was silent and recordings were empty

## 1.9.0 - 2026-12-23

### Breaking Changes

- tool results contain the complete result as short text and no `structuredContent`; `C64BRIDGE_STRUCTURED_CONTENT=1` restores it (#339). A result above 4,000 characters is written to a file, and the answer has an excerpt and the path (`C64BRIDGE_MAX_RESULT_CHARS`) (#342)
- existing files are kept: `c64_config snapshot`, `compile_play`, `memory_dump`, `charset`, `sprites` and `save_memory` refuse them unless `overwrite` is true (#333, #341)
- numbers with a leading zero such as `0400` are refused as ambiguous; `run_prg`, `load_prg` and `run_scenario` refuse source text and name the operation to use (#341)
- `tools/list` has no enumeration of `op` and only the usual arguments; `c64://help/<tool>#<op>` has all of them, and `C64BRIDGE_VERBOSE_SCHEMA=1` returns the complete schemas (#344)

### Features

- `c64_program run_and_check`: builds, starts and plays a program on VICE with inputs, rules per frame (`pilot`) or several `cases` with typed text and disks (full, write-protected, missing). It names crashes, hangs and unmet expectations with label and line, and reports timing, picture and sound as measurements, on PAL and NTSC (#342, #343, #344)
- `c64_program run_js`: runs your own JavaScript with a program on VICE, frame by frame. It reads memory, screen and picture, moves the joystick, stops at labels and compares two versions. The code runs in a separate process without rights for files and other processes (#344)
- `c64_debug trace` shows who reads, writes or runs an address; `c64_debug try_run` calls a routine and restores the machine, disk image included; `c64_memory find_variable` finds where a program keeps a value (#339, #340)
- `c64_disk build_image` builds a PRG, D64 or cartridge (8 KB, 16 KB, Magic Desk) from sources and files; `read_image` lists and extracts files (#339, #340, #341)
- the score operations of `c64_sound` (`compile`, `compose`, `convert`, `render` and 16 more) are in the new tool `c64_sidsource`; calls with the old name still work (#339)
- assembler: every operation that takes a source also takes what an installed 64tass accepts; the built-in assembler knows `.virtual`, `.weak`, `?`, `.cerror` and `.cwarn` (#342, #343)
- `tools/list` is less than half as long as in 1.8.0, and `resources/list` has 40 short entries; long documents and skills answer with their sections, and `#name` reads one (#342, #344)

### Bug Fixes

- backend: a call with several steps stays on the backend on which it began. Before, a switch by another call could send its remaining steps to a real device (#332)
- configuration: a machine profile is refused before the first write when a setting could not be read, so the original values are never lost (#333)
- VICE disks: an image that was rebuilt on the host is no longer overwritten, and saves to a D81 are kept (#339)
- VICE debugger: wrong frame counts, cut-off disk transfers, lost interrupt flags and faults reported in correct programs are corrected (#339, #340, #341)
- calls over HTTP can be cancelled, and background tasks return images and stop reliably (#332)
- `c64_project` starters run, a failed build removes old outputs, and unusual BASIC lines are refused with a reason (#334)
- pictures, sprites and Tiled maps are converted without changed pixels (#335)

### Performance

- on Linux a VICE without a visible window needs no Xvfb and starts in about half the time; a program start on a running VICE takes a fraction of a second; `capture_sequence` and `c64_test` are several times faster (#342)

### Other

- HIL: cases for the new operations, and `--no-flash` for a run that saves no settings to the flash of a device (#344)
- dependencies: axios 1.22, hono 4.13.26 (security advisories) (#342)

## 1.8.0 - 2026-12-12

### Breaking Changes

- `c64_sound generate` composes with sidsource composer 2, which writes a different and longer piece for the same style and seed. It no longer accepts `pattern`, `steps`, `tempoMs`, `waveform` or `preset`; the strict schema rejects them. Use `c64_sound compose` with `profile` for control over the piece
- SIDSource scores must declare `sidsource: 1.7`. sidsource 0.13.0 no longer reads versions 1.0 to 1.6 or headerless `song:` scores

### Features

- `c64_project`: toolchains `ca65` (ca65 and ld65 from cc65, with a generated linker configuration from the manifest segments) and `oscar64` (C), next to `64tass` and `builtin`. External include and embed paths are checked to stay inside the project (#327)
- game development: `c64://gamedev/tools` catalogues tools and libraries for C64 and Ultimate development with one default per job: assembler, C compiler, Ultimate UCI library, host-side Ultimate tools, cruncher, loader, asset converters and test tools (#327)
- sound: the SIDSource quick card (`c64://sound/sidsource/quick`, about 4 KB) is served for language models; the sid-music skill reads it first and the full specification for details

### Bug Fixes

- VICE debugger: breakpoint and watchpoint hits and interrupted steps are reported as they happened; a second stop on continue is kept; checkpoint tracking recovers after a reconnect; debugger inputs are validated before any write (#326)
- RAG: the index tracks its actual inputs, skips unchanged builds, serializes refreshes and keeps the last usable results when a rebuild fails (#326)
- BASIC listings keep adjacent tokens in round trips; VICE monitor frames survive resynchronization; task state survives a suspended writer and PID reuse (#326)

### Other

- dependencies: sidsource 0.13.0. The served SIDSource specification, schema and examples follow it
- HIL: the SIDSource cases play committed SIDSource 1.7 fixture scores; their hardware evidence was re-recorded on the Ultimate 64 Elite

## 1.7.3 - 2026-12-12

### Bug Fixes

- `c64_printer`: jobs always open the printer with a secondary address (0 for the MPS, 1 for Epson), and the bitmap and DLL programs send a form feed before `CLOSE`. Before, a job opened without a secondary address printed nothing until the next job, and with PNG output `CLOSE` alone did not write the page. The form feed defaults on when the Ultimate IEC printer is enabled at device 4
- VICE: `poweroff`, `power_cycle`, `nuclear_reset` and server shutdown send the monitor quit command and give VICE up to 5 s to exit by itself before signalling it, so a file saved just before is written back to the attached disk image (#298, #299)

### Features

- configuration: the Ultimate configuration items c64bridge uses are listed in one place and checked on every Ultimate target; SIDSOURCE setup on a device without the SID mapping or mixer categories names the missing categories (#300)

### Documentation

- every measured statement in the served hardware documents now cites a reproducible HIL run on the Ultimate 64, C64 Ultimate, Ultimate II+L or VICE. About 600 further statements were measured (755 now cite a ledger row, against 159 in 1.7.2), and those found wrong were corrected under new IDs (#272). Among the corrections:
  - U64_SAVEMEM stops the C64 for part of the time;
  - a reset aborts a UCI command in flight only on builds with the reply deferral (1541ultimate PR #1072);
  - the GeoRAM window works only after `machine:reboot`;
  - the C64U 1.2.1 defaults for ACIA mapping (`DE00/NMI`) and the ident service (`Disabled`);
  - the 1 MHz hold after a program start (2.60 s);
  - the UCI log buffer wraps at 508 bytes;
  - the DualSID range split allows `A7` to `A9`;
  - the printer needs a secondary address and a form feed
- statements that need a power cycle, hardware the bench lacks, video capture or a root cause are listed in #322
- the served documents are condensed; the served text is smaller than in 1.7.0

### Other

- HIL: the runner writes back configuration items a failed case left changed (#313); the VICE smoke test connects only to its own monitor (#312)
- HIL: `net-ultimate-link` no longer runs, because repeated modem calls left the listening Ultimate unreachable until a power cycle (GideonZ/1541ultimate#1201)

## 1.7.2 - 2026-12-05

### Documentation

- UCI sockets: the networking guide shows how to wait for data, since firmware master answers `READ_SOCKET` on an empty socket at once while older releases wait first; it also documents `OPEN_UDP_LOCAL` ($0A). Both firmware changes are described from source, not measured
- REST: the specifications served by a C64 Ultimate 1.2.1 and an Ultimate II+L are committed under `doc/c64u/served/` and `doc/u2/served/`; the curated specifications add `GET /v1/machine:heap` and the stream `palette` parameter; the REST resource says how to fetch a device's `openapi.yaml` for a client of one's own
- sound: guidance on pitched ring modulation (bell timbres) in the SID programming best practices
- tool descriptions: `c64_disk mount` names the `unlinked` mode (writes are not saved; not on VICE); `c64_config get` says that an Ultimate returns the allowed choices
- LED behaviour of the C64 Ultimate that was checked by camera is labelled as such (new registry method `manual`)
- new measurements with ledger rows on the Ultimate 64, the C64 Ultimate and the Ultimate II+L: REU, turbo, REST memory routes, video palette (#274), network sockets, MultiSID addressing, UCI file commands and palette timing; the legacy backlog fell from 167 to 99 statements (#272)
- corrections from these measurements, among them REST memory write timing (`PUT` with `data` is much faster than a binary `POST`), the turbo start window and the maximum palette round trip under REST load

### Other

- the mock REST server serves `/openapi.yaml`; its U2 profile no longer offers the Ultimate 64 audio mixer
- HIL: new knowledge cases; the runner restores changed settings when a case fails partway
- tests: two timing races removed (mock server back-off, background task persistence)

## 1.7.1 - 2026-12-05

### Features

- `c64_disk` `mount` on VICE accepts `attachmentMode: "readonly"` (write-protects drive 8, so a BASIC `SAVE` returns DOS error 26 and the image stays unchanged) and `attachmentMode: "readwrite"` (clears the protection); every VICE mount reports `mode: "readonly"` while the protection is set (#280)
- `c64_printer`: every operation reports the Ultimate's printer settings as `printerCheck` (`enabled`, `disabled`, `other_bus_id` or `unavailable`) and warns when the emulated printer is off or not on bus ID 4

### Bug Fixes

- printer jobs no longer hang the C64: `print_text` no longer reads the screen while a job prints. A REST memory read during the transfer can make the KERNAL miss the printer's EOI acknowledgement and wait at `$ED55` forever (#275; firmware side GideonZ/1541ultimate#1120)
- VICE: the launcher and the Docker image create VICE's state directory, without which VICE 3.10 crashed at exit and logged nothing (#278)
- VICE: a mount whose autoload stays at `SEARCHING FOR` for 10 s starts the autostart again (at most 3 attempts) instead of failing after 30 s
- `hardware.md`: `$D0BC` reads `$01` whenever a speed above 1 MHz is selected, in every Turbo Control mode, while SuperCPU detection is enabled; with detection disabled it reads `$FF`. The docs previously tied the `$01` to Manual mode only (#279)

### Documentation

- `knowledge:check` requires a passing ledger row for each target of a measured statement; the legacy backlog can only shrink, and served text carries no provenance remarks (#272, #274)
- new U64 measurements with ledger rows: printer EOI hang (ULT-187), CPU port under REST (REST-136/137), turbo speed at all 16 indices (ULT-053), `$D0BC` (ULT-186) and 18 turbo-timing statements (`turbo-bench`, `turbo-probe`); GDEV-515 corrected to 19,656 ticks per frame at turbo

### Other

- test: MCP-6 counts progress notifications at the client transport (the MCP SDK client drops a notification that arrives in the same chunk as the result)
- HIL: the knowledge runner loads the assembler source directly under Bun

## 1.7.0 - 2026-12-04

### Features

- resource `c64://gamedev/genres` (with `genres-action` and `genres-world`): guidance for 15 game types (arcade and maze, platformers, shoot-'em-ups, run-and-gun, puzzle, racing, sports, beat-'em-ups and fighting, action-adventure, RPG, adventure, strategy and simulation, 3D, rhythm and music, multiplayer), each with a stock-C64 track and a modern C64U/U64 track, frame budgets in cycles, and named classic and recent games where a public source documents the technique; the game-development prompt adds it when a genre is given
- knowledge assertion registry: every factual statement in the served Markdown carries an ID (`<!-- A:DOMAIN-nnn -->`) with a registry row in `doc/knowledge/assertions/*.tsv` (verification method, targets, evidence, date checked); `npm run knowledge:check`, `knowledge:status` and `knowledge:trace` (3,134 assertions)
- `npm run hil:knowledge`: hardware-in-the-loop runner for the knowledge assertions on the C64 Ultimate, the Ultimate 64, an Ultimate II+L in the C64 Ultimate's cartridge port and VICE 3.10, with per-assertion verdicts, configuration snapshot and restore, and provenance-stamped rows in `evidence/ledger.jsonl`

### Bug Fixes

- REST: a TCP connect that does not complete within 2.5 s is abandoned and retried from a new local port (at most 3 attempts), so a request no longer hangs for its whole timeout when the host reuses a local port the device still holds in TIME_WAIT (#273)
- video and audio stream capture: the UDP receive buffer is enlarged (up to the kernel limit), so a busy host no longer drops stream packets that a capture reports as lost frames
- `c64_debug` `diagnose` on the U64: a large memory read that gets no answer is bounded by a watchdog and retried (#269)
- VICE: `VICE_HEADLESS=1` no longer passes `-headless`, which VICE 3.10 does not have; it only skips Xvfb
- VICE monitor mock: snapshots stay in memory instead of overwriting host files; an unknown snapshot name returns an error
- dependency `cross-spawn` 7.1.2 (Dependabot alert 113, GHSA-ghv9-86vm-4v8m)

### Documentation

- corrections from measurement and eight review cycles across the served knowledge, among them: sampler period on the C64U, U64 and U2+L (#265), undecoded `$D400-$D7FF` accesses (#266), the U2 menu-screen selection rule, socket DMA keep-alive, CIA ICR bit 7, the SID voice 3 filter path, the callable CLR entry, the jiffy wait across midnight, REU rates at 1 to 3 MHz, and the `poweroff` restart paths

### Other

- AGENTS.md is a contributor guide (commands, repository map, binding rules, hardware safety); usage guidance stays in the tool descriptions, server instructions, skills and README, and AGENTS.md is no longer in the npm package (#276)
- the Docker image builds VICE with `--disable-arch`, so a cached image runs on every CI runner
- the `knowledge-vice` CI job runs the VICE experiments in an image built from the commit's Dockerfile (VICE 3.10 and 64tass 1.60 from pinned sources)
- test: the `upload_run_basic` `verify: true` metadata test no longer depends on a 30 ms poll window (#270)
- package size budget 2.6 MB packed and 11 MB unpacked (the knowledge embeddings grew)
- dependency `sidsource` ^0.11.0

## 1.6.0 - 2026-12-01

### Features

- `c64_debug` op `profile_frame` (VICE 3.10): stops the running program at a frame clock and attributes the CPU history to routines. Reports cycles per routine per frame (minimum, mean, maximum), the entry jitter of the frame interrupt, the frame period, the frames in which the main loop missed its tick, and frames whose history was too short
- `c64_program` op `lint`: static lint of game assembly (`source` or `path`; `project` follows with `c64_project`). Rules: `page-cross-branch` in `; @timed` blocks, `irq-no-save`, `irq-no-restore`, `irq-no-ack`, `irq-no-rti`, `zp-shared`, `rom-write`, `smc-under-rom`, `sei-no-cli`, `kernal-banked-out`; `cycles: true` adds minimum and maximum cycles per labelled block. No device contact
- `c64_project` ops `init`, `build` and `status`: a game project with a manifest (`c64project.json`: toolchain, sources, named segments with address ranges and byte budgets, VIC bank, `$01` plan) and a ledger (`project.json`). `build` runs the built-in assembler or 64tass (found on `PATH` or through `C64BRIDGE_TOOL_64TASS`; started with a fixed argument list, no shell) and returns diagnostics with file and line, the PRG, a VICE label file and a memory map. The build fails on overlapping segments, a segment over its budget, VIC data outside the VIC bank or in the character ROM shadow, and code under ROM for a `$01` phase. A successful build loads the labels and segments, so `c64_debug` `diagnose` names the segment of the PC
- `c64_test` op `unit`: runs subroutines headlessly on the `6502-toolkit` CPU emulator, with no backend. Each case sets registers, flags and memory, and expects registers, flags and memory, a cycle limit and a stack limit; a failing case names the register, flag or address that differs. Reports the minimum and maximum cycles
- `c64_program` op `upload_run_asm` returns all assembly errors with file, line and a nearest-label suggestion for a misspelt label, and with `listing: true` the listing with cycles per line
- dependency `6502-toolkit` ^0.10.0
- `c64_debug` op `diagnose` runs on the C64U/U64 and U2 family: it pauses the machine, decodes the program's `crash_record` block (new verdicts `recorded_crash` and `no_record`) and resumes; new argument `crashRecord`
- `c64_debug` op `diagnose` on VICE 3.10 lists the last executed instructions from the CPU history (argument `history`); VICE 3.9 reports that the history is not available
- `c64_graphics` op `convert_tiles` (deduplicated charset, tile and map data, character count out of 256, clash report) and `render_bitmap` file output (`outputPath`, `fileFormat` koala or artstudio, `display: false`, `dither`, `clashes`)
- `c64_graphics` ops `convert_sprites` and `convert_font`: offline conversion of a sprite sheet or glyph image into `.bin` data, an assembler include and a preview PNG, with a colour clash report; shared asset model in `src/assets/`
- `c64_sound` op `convert_sample` (WAV to Ultimate Audio sampler PCM and register constants) and `c64_graphics` ops `convert_upic` (image to Upic `.upic`, bitmap, palette) and `convert_led` (LED effect tables for the C64 Ultimate case light and keyboard, not verified on hardware): offline, deterministic; layouts in `data/ultimate/converters.md`; fixture programs in `test/fixtures/gd2/ultimate/`
- `c64_graphics` op `import` reads SpritePad `.spd` (v1), Spritemate `.spm`, CharPad `.ctm` (v5, hires), Tiled `.tmx` (1.x, orthogonal), Petmate `.petmate` (v1 to 3), Koala and Art Studio files into the asset model; `convert_sprites` gains `editor` `spd` or `spm` and `convert_tiles` gains `editor` `ctm`; a file of another version fails and names it
- `c64_graphics` ops `capture_sequence` (1 to 2000 frames to numbered PNG files, `sequence.json`, optional contact sheet and GIF; task-capable) and `compare_frames` (golden image against a file or a fresh capture, with mask and tolerance; reports changed pixels and their bounding box)
- `c64_graphics` op `analyze_motion`: reads a `capture_sequence` directory and reports duplicate frames, frames lost in the video stream (separately), scroll vector with judder frames, tearing rows and per-frame sprite visibility; offline, no backend
- resource `c64://gamedev/crash-record`: the 16-byte crash block, handler contract and an assembler fixture
- resource `c64://gamedev/exemplar`: Starfall (source in `examples/starfall`), a complete single-screen shooter project (`c64project.json`, built-in assembler, two-zone raster split for up to 16 sprites, scrolling star field, SIDSource music and effects, title screen, high score, test hook, crash record) with scenarios that pass on VICE PAL and NTSC and the measured raster headroom per interrupt; its files are `c64://gamedev/exemplar/<path>`
- `c64_test` op `fuzz` (VICE): automated playtesting. Seeded random or scripted joystick input over many runs from a PRG or snapshot; reports crashes (with the `diagnose` verdict), softlocks (the state hash of declared memory ranges unchanged for `softlockFrames` frames while the input changed, reported at the frame where it stopped changing), coverage by label from VICE 3.10 CPU history, the survival-time distribution, and saves every failure (up to `maxFailures`) as a timeline that `run_scenario` replays. Every run starts from a hard reset; `run_scenario` takes `hardReset` (VICE) to replay a failure the same way. Refused on the Ultimate backends
- `c64_test` op `run_scenario` (VICE): frame-synced test scenarios. Joystick and keyboard input, assertions (memory as u8, u16 or BCD by address or label, screen text, sprite position and enable, picture hash) and PNG captures keyed by frame number; the frame clock is a label or a raster line; results list the failing frames with expected and observed values and are identical from run to run
- `c64_test` ops `record` and `replay` (VICE): `record` samples the joystick ports at every frame-clock stop into a timeline file that ends with assertions on the final state (picture hash, and `th_frame` with the test hook); `replay` runs a timeline file
- `c64_test` `run_scenario` and `replay` on the C64U/U64: exact mode with the test hook (input tape written to RAM; the new `th_halt` label makes `th_tick` hold the CPU at each assertion frame, the same point as a VICE frame-clock stop; on release `th_tick` waits for the raster line of the halt and acknowledges the raster interrupt that latched during it, so a halt costs the game no frame of logic) and tolerance mode without it (REST input, `windowFrames`); the result names the mode
- `c64_test` op `run_scenario` argument `server: { kind: "leaderboard", port, bind? }`: a host-side leaderboard and matchmaking server for programs that use UCI TCP sockets; it listens on 127.0.0.1 unless `bind` names an interface address of this host, and the result carries its request log. Fixture program `test/fixtures/gd2/ultimate/uci-leaderboard.asm`, documented in `data/ultimate/testserver.md`
- `c64_test` op `matrix` (VICE): runs one scenario in every combination of `axes` (`videoStandard` PAL/NTSC, `sidModel` 6581/8580, `backend`), reports pass or fail per configuration and, when failures share one axis value, `failsOnlyOn`. With two backends it compares the state and picture of each frame and reports the first divergence. The `c64u` backend is reported as unavailable (pending U64) without contacting a device
- `c64_test` `run_scenario` assertion `audio`: `{ voice?, active?, levelMin?, clicksMax? }`. On VICE it reads the SID registers through the binary monitor (the values the program wrote); on the C64U/U64 the audio stream capture is analysed for active, peak level and isolated clicks (`src/audio/audioAssertion.ts`); `clicksMax` on VICE and `voice` on hardware are rejected with a path before the run
- resource `c64://gamedev/test-hook`: the test-hook contract (frame counter, joystick bytes, input tape) with its assembler include
- the `game-development` skill describes `c64_test` scenarios
- `c64_sound` op `audition_sfx`: plays one game sound effect once on the active backend (a preset or an effect of a score) through a wrapper program, reports from the program's result byte whether the player accepted it, and reports the game build's measured cycles per `sfx` call
- eight sound effect presets as SIDSource score fragments in `data/sound/sfx`: shot, explosion, pickup, jump, hit, power_up, menu_blip, game_over
- machine run profile: `c64_config` ops `apply_profile` (snapshot the affected configuration, apply turbo, REU, Command Interface, SIDs and video standard; returns `snapshotPath`, `applied` and `unsupported`) and `write_cfg` (sidecar `.cfg`); `c64_test` `run_scenario` takes `machine` and restores the configuration after the run, also when it fails; `c64_program` `run_prg` takes `machine`, keeps the profile while the program runs, returns `restoreHandle` for `c64_config restore`, and restores only when the start fails. On VICE the profile maps to resources (`REU`, `REUsize`, `SidStereo`, `Sid<N>AddressStart`, `SidModel`, `MachineVideoStandard`) and lists turbo, Command Interface and the REU image as unsupported
- `c64_config` on VICE accepts and snapshots the resources `REU`, `REUsize`, `SidStereo` and `Sid2AddressStart` to `Sid8AddressStart`; `c64_vice` accepts `REU` and `REUsize` (`REUfilename` stays refused)
- `c64_disk` op `upload` (C64U/U64 and U2 family): copies a host file or folder to the SD card or a USB drive over FTP (`inputPath`, device folder `path`, `overwrite`, default false). It creates missing folders, skips dot-files and symbolic links and lists them in `skipped`, refuses `/Flash`, `/Temp`, disk image paths and the device root, and checks the whole upload against the device listing before it writes anything. Refused on VICE
- `c64_graphics` op `record`: records the screen of a C64U/U64 video stream for a bounded time and writes an animated GIF. It uses a running stream when one exists and starts its own only when none runs and the access mode allows writes
- `c64_stream` op `status`: reports whether a video stream is running, without changing the device
- dependencies `basic-ftp` and `omggif`; `sidsource` ^0.10.0 (SIDSource 1.6: `set` on tie and legato notes, named `tables`, register-unit modulation, `tracks:`, `tempo: { frames, row }`, up to 255 instruments; scores of version 1.0 to 1.5 compile to the same bytes as before)
- resources `c64://ultimate/networking` and `c64://ultimate/streaming`, linked from the game-development files and five skills

### Bug Fixes

- `c64_test` `run_scenario` on the C64U/U64 placed the default input tape right after the PRG, where a program's run-time variables could overwrite it. `program.project` now runs a project's build output, and the default tape then goes after the highest declared segment end; `data/gamedev/test-hook.md` says when to pass `tapeAddress`
- `c64_program` `lint`: the handler of an interrupt vector store is the operand of the last load of the stored register (one `TXA` or `TYA` is followed back to its `LDX` or `LDY`), so a neighbouring vector's handler (for example a BRK handler set just before the NMI vector) is no longer taken for it, and a handler set only through an NMI vector is not asked to acknowledge `$D019`
- `c64_config` ops `load_flash`, `save_flash` and `reset_defaults` run on the U2 family. The platform status listed them as supported there while the backend gate rejected them with "requires backend c64u"
- `c64_debug` op `wait_for_state` with `expectedPC` matches only when the CPU is stopped at that address (a checkpoint, a step or a pause). It previously reported `matched: true` for a running CPU whose sampled PC happened to equal `expectedPC`. A running CPU now times out with `matched: false` and a reason that names the missing stopping checkpoint
- `c64_vice` op `snapshot_save` refuses while a drive is in 1581 mode, and `snapshot_restore` explains binary monitor error `0x8f`. VICE 3.10 writes such a snapshot but cannot restore it (also in plain VICE). The refusal names the drive and mode and suggests 1541 or 1571
- `c64_graphics` ops `render_petscii_text` and `render_petscii_art` return only after the screen holds the picture. They previously returned when the BASIC program had been started, and on hardware the text appeared about 180 ms later. The generated program now sets a marker byte at `$033C` after its last character; the tool clears it before the run and polls it, with a 30 s limit
- `run_prg` and `load_prg` on a U2 explain HTTP 500 "Internal Error": the C64 never started the U2's boot cartridge, usually because the host C64U/U64 has Cartridge Preference set to Auto. The error says to set External on the host; c64bridge changes no host setting
- `c64_graphics` op `capture_frame` on the C64U/U64 listens for a running video stream before it starts one. With frames arriving it sends no stream REST call and does not replace the target of a viewer. The previous behaviour (start a stream to a temporary local port) remains as a fallback and counts as a write for `C64BRIDGE_ACCESS`

### Documentation

- Ultimate knowledge files corrected from the firmware source and measurements on a C64U (1.2.1) and an Ultimate 64 Elite (3.15a): UCI `READ_SOCKET` waits 40 ms when empty, UCI sockets can connect to the device's own address on 1.2.1 and 3.15a (1.1.0 refuses), UCI `WRITE_DATA` of a complete aligned 512-byte sector corrupts data on USB drives (the RAM disk and, from the source, SD cards are not affected), UCI palette commands take about 0.15 to 5 ms, not 12-58 ms, one read of `$10` does not show that the Ultimate Audio sampler is mapped, `palette=1` on `video:start` needs newer firmware than C64U 1.2.1, and the multi-SID ENV3 detection must run at 1 MHz
- all 71 keyboard and 84 case LEDs of the C64U mapped to addresses; Shift Lock is LED 35, not 70
- `CONTRIBUTING.md`, `SECURITY.md` and issue forms; the GitHub Pages project site and the showcase video

### Other

- `tools/list` is limited per operation (at most 450 bytes for a new operation) and in total to 96,000 bytes
- the knowledge embeddings (`data/embeddings_*.json`) are rebuilt from the current documents

## 1.5.1 - 2026-11-28

### Features

- `c64_debug` op `diagnose` (VICE): a crash verdict (`jam`, `pc_outside_code`, `stack_low`, `stuck_pc` or `running`) with PC, registers, vectors, stack return addresses and loaded symbols
- `c64_debug` op `profile_border` (VICE and the C64U/U64 video stream): raster lines, jitter, approximate cycles and overrun per `$D020` marker colour
- the `game-development` skill describes sound effects through the `sidsource` game build: the `sfx` entry, register use, voice selection and the measured cycles for the frame budget

### Bug Fixes

- `c64://platform/status` lists a tool as available on a backend when one of its operations runs there
- `c64_graphics` op `capture_frame` warns when VICE is stopped and several frames show one picture
- the `sid-music` skill states that play-call cycles are multiplied by the play calls per frame


## 1.5.0 - 2026-11-27

### Features

- `c64_sound` op `play`: play any readable music file or SIDSource score on the active backend, with a loss report
- `c64_sound` ops `formats`, `inspect`, `convert`, `validate`, `lint`, `format`, `transform`, `retarget`, `compose` and `complete`: convert, check, write and change SIDSource scores
- `c64_sound` op `compile`: PRG, PSID and game builds with assembler includes, symbol files, relocation tables and a cycle limit
- `c64_sound` ops `render` (mix, stems, solo, mute) and `extract_instruments`
- `c64_sound` op `convert` writes SID Factory II and CheeseCutter files with a driver file of the user (`driverPath`); `play` and `convert` take `sids` to keep more than three channels of a MOD file
- `c64_sound` ops `reconstruct` (experimental), `analyze_music`, `compare`, `sid_info`, `sid_edit` and `preserve`
- `c64_sound` ops `convert`, `reconstruct`, `render`, `analyze_music` and `compare` can run as background tasks
- `c64_sound` labels approximate imports (SID and register trace recovery, ABC, JCH, SID Factory II, CheeseCutter)
- a SIDSource prompt cookbook and walkthroughs for musicians, game developers and archivists in the `sid-music` skill
- Pulse Guard, a showcase game with an original SIDSource soundtrack and conversion demos, in `examples/pulse-guard` (repository only, not in the npm package)
- SIDSource and the 6502 assembler come from the `sidsource` and `6502-toolkit` packages instead of workspace packages; SIDSource scores can use version 1.4 (songs and effects) and 1.5

### Bug Fixes

- resolve SIDSource imports and file samples safely in `compile_play` and `pipeline`
- fix the sidplayfp power-on delay so reference renders are deterministic
- warn that the HTTP transport under Bun does not cancel a call on client disconnect


## 1.4.0 - 2026-11-26

### Features

- support MCP protocol 2026-07-28 through the v2 SDK, and keep serving clients that use earlier protocol versions (69dca8c1)
- publish the workflow skills through the MCP Skills extension (`skills/list`, `skills/get`, `skill://` URIs) (69dca8c1)
- run long tool calls as native MCP tasks (`tasks/get`, `tasks/cancel`), with leases that stop a foreground call or backend switch from interfering with a running task (69dca8c1)
- add `c64_memory` `wait_until`, which waits for a memory value, screen text or, on VICE, a checkpoint hit without halting the CPU (69dca8c1)
- move SIDSOURCE and the 6502 assembler into the workspace packages `sidsource` and `c64-asm6502` (41263934)

### Bug Fixes

- cancel a pre-2026 HTTP tool call when its client disconnects (69dca8c1)
- remove a VICE checkpoint left by a running `wait_until` when the server shuts down (69dca8c1)

### Compatibility

- error paths differ for clients that use a protocol version earlier than 2026-07-28; see "Compatibility: differences for pre-2026 clients" in `doc/hardening-behavior.md` (69dca8c1):
  - an unknown resource answers `-32602` with `data.uri` instead of `-32002`;
  - invalid `tools/call` params answer `-32602` instead of `-32603`;
  - an HTTP request that uses 2026 envelope keys without the `MCP-Protocol-Version` header gets HTTP 400.

## 1.3.3 - 2026-11-21

### Features

- restore Luna SIDSOURCE 1.3 score drafts (4b4b85d6)
- follower voices in SIDSOURCE 1.3 (d100be60)
- vibrato fade-in and per-note vibrato in SIDSOURCE 1.3 (4078be4a)
- SIDSOURCE 1.3 with a metre per section and x/8 time signatures (8417a9a1)
- record a SIDSOURCE song from an Ultimate to WAV and MP3 (05f3364f)
- render full-length MP3/YAML pairs for all 13 public SIDSOURCE examples and attach the verified assets to tagged releases (0c832706)
- render `digi_groove` from its standalone PRG so CIA2 NMI samples are present in the release audio (ac9497cb)

### Bug Fixes

- mix reference renders with the Ultimate 64 pan law (578557b8)
- correct ring-bell source pitches and drum attack staging in the SIDSOURCE examples (d30414f3, 166e6ebc)
- use a pitched harmonic source for generated ambient bells (14d7ca09)

### Compatibility

- preserve generated SIDSOURCE 1.1 PRG/PSID output while preventing missing ring-source events in new generated ambient scores (14d7ca09)

### Refactoring

- move the Ultimate audio stream recorder into a shared module (f38286a7)

### Documentation

- hand over SIDSOURCE 1.3 checkpoint (3ac95e6c)

### Tests

- cover reference renderer panning (83b00d40)
- update SIDSOURCE 1.3 evidence and compatibility (776cd80a)
- clarify record mock pacing (782c78f6)
- record a two-second song in the sidsource-record test (c76913fa)
- pin the PRG bytes of the 1.3.2 examples on frozen copies (e69421a2)

## 1.3.2 - 2026-11-21

### Features

- add SIDSOURCE 1.2: up to 10 SIDs and 30 voices, the layouts ultisid8, ultisid8+socket1 and ultisid8+sockets, and configure: true to set SID addressing and mixer pans on Ultimates and VICE and restore them afterwards
- refuse a 1.2 score above the 1 MHz CPU budget unless it declares cpu: turbo, switch turbo through the U64 Turbo Registers and wait for the end of the 1 MHz hold with a raster probe
  - Correction (2026-12-03): on a C64 Ultimate the Turbo Control value is named `C64U Turbo Registers`; the tool selects whichever value contains `Turbo Registers` (`c64://ultimate/hardware`).
- add echo, unison, centre placement, chord arpeggios, pitch bends across ties, slide_to in tables, hard-restart variants and legato defaults
- add PCM digis played through CIA2 NMIs: samples described with synth:, loaded with file: or given as packed 4-bit b64:, scheduled with kit keys in drum patterns
- add sections and sequences, levels and slewed chip-volume ramps, filter ownership and section filter offsets, cutoffs in Hz, table timing in frames, swing, an end release tail and stream subroutines
- return lint findings and an arrangement report from SIDSOURCE compile operations
- start SIDSOURCE songs on Ultimates without a reset, so recordings no longer begin with the reset tone and drive sounds
- replace the example library with 13 recomposed pieces in different styles, served as play_preset presets and c64://sound/examples resources
- add the hardware-in-the-loop fidelity harness (scripts/sidsource-hil.mjs), the quality review (scripts/sidsource-review.mjs, including a check of the audio before the song start) and SIDSOURCE fuzz tests with a soak mode

### Bug Fixes

- fix the validation, CPU-estimate and size defects found by fuzzing
- write fractional pulse widths the same way on instruments, voices and tables, and raise GATE before the ADSR after a hard restart so attack 0 starts at once
- treat the READY prompt right after a reset as idle BASIC when $3A is $00
- end sustain-0 notes at their envelope length and allow 50 ms of alignment tolerance in the review's dropout check
- close a SID socket's mixer channel while configure switches the socket, which removes a pop of up to 0.72 of full scale
- let the end-of-song tail wait for echo copies of the final notes

### Breaking or behaviour changes

- chiptune_drive, ambient_filter and funk_bass are now SIDSOURCE 1.2 scores; SIDSOURCE 1.0 and 1.1 documents still compile to the same bytes as in 1.3.1
- SIDSOURCE songs on Ultimates are started with SYS instead of after a reset

## 1.3.1 - 2026-11-20

### Features

- add SIDSOURCE 1.1: named instruments and per-note instruments, combined waveforms, ring modulation and hard sync, instrument wavetables, pulse tables and filter tables, portamento and legato, drum patterns, multispeed playback (speed 1-4) and a library of 11 instruments (lib:kick, lib:snare, lib:hat, lib:bass_pluck, lib:filter_bass, lib:lead_pwm, lib:chip_arp_major, lib:chip_arp_minor, lib:bell_ring, lib:sync_lead, lib:pad_slow); SIDSOURCE 1.0 documents compile to the same bytes as in 1.3.0
- add the original presets chiptune_drive (the new default), ambient_filter and funk_bass; fuer_elise stays available
- make music_generate compose a seeded eight-bar song with a chord progression, filtered bass, chip arpeggio, lead with portamento and vibrato, and drums, with the new optional parameters style (chiptune, ambient, funk) and seed
- describe joystick actions, sound checks and the placement of sprite data in the game-development skill

### Bug Fixes

- compare upload_run_asm verify: true against the screen before the program starts, so a program that prints once and loops is no longer reported as having changed nothing
- report verification.measured: false with both causes when SID verification on the u2 profile or VICE cannot measure anything
- set the SID volume to 15 in note_on when it is 0, as after a reset
- include the border in VICE capture_frame
- count configuration items, not categories, in the snapshot itemCount
- report detected_bpm as null instead of a rate of pitch changes when arpeggios or wavetables play
- correct the C64 Ultimate facts: the Turbo Control label C64U Turbo Registers, CPU Speed in registers mode, the 1 MHz hold of up to 4.2 s after a start, the speed probe values, the $00 terminator of a UCI LOAD_CONFIG file name and Badline Timing in registers mode
- fix two test races that hung or failed the mock suite under load

### Breaking or behaviour changes

- music_generate runs its song as a PRG with its own player, like play_preset, so it replaces the program in memory; it previously played notes timed from the host
- play_preset without a preset plays chiptune_drive instead of fuer_elise

## 1.3.0 - 2026-11-20

### Features

- add location "host" to run_prg, load_prg, run_crt and disk mount so host-built files are uploaded to Ultimate hardware
- read VICE, 64tass/ACME and KickAssembler label files through symbolsFile on every backend and return the labels from upload_run_asm
- accept loaded labels as addresses in c64_memory and c64_debug, including set_registers values such as label+n
- resolve .include and .incbin in upload_run_asm through the host-file rules and list assembler warnings and BASIC replacedLines in results
- add c64_vice snapshot_save, snapshot_restore and version, and a bank argument for c64_memory read on VICE
- report CPU state, PC and registers from step, step_return, get_registers and wait_for_state
- list every packaged skill as a c64://skills/<name> resource and send initialize instructions
- send progress notifications every 10 s when the client supplies a progress token
- add c64_system delete_task, task ownership per server process and retention of 200 finished tasks and 200 run directories
- add C64BRIDGE_STATE_DIR and C64BRIDGE_ALLOW_HIDDEN_PATHS, and apply C64BRIDGE_ACCESS to nested batches and tasks
- read the PAL/NTSC default for SID playback from $02A6 and accept filterMode in set_volume
- add the MCP stress and soak harness (npm run test:stress) and an opt-in fault mode in the REST mock
- state every claim in the game-development and Ultimate resources exactly, checked against the 1541ultimate source or measured on an Ultimate 64 Elite; open C64 Ultimate questions are listed under Not verified

### Bug Fixes

- confine host paths to the allowed roots after resolving symlinks and protect configuration files and server state
- reject . and .. segments, control characters and backslashes in configuration names and device file paths
- limit REST bodies to 16 MiB, add a 120 s request deadline and treat a wrong-length memory read as an error
- validate video packets, cap capture sessions and fail an audio capture within 1.5 s when no datagram arrives
- keep secrets out of logs and diagnostics per value, and stop passing C64BRIDGE_* and credential variables to VICE
- stop sending the C64U password to a U2_HOST
- fail the first call after VICE restarted unnoticed instead of returning a fresh machine
- load a PRG on VICE so list_basic sees it, start non-BASIC PRGs with SYS and refuse a PRG that runs past $FFFF
- return from wait_for_state at once when the CPU is stopped away from expectedPC
- send the tool result only after its progress notifications
- exit with code 0 and run shutdown when the client closes stdout, and answer non-POST requests in stateless HTTP mode with 405
- check for finished programs through $CC, report an endless BASIC program as running and shorten waitForReady to about 0.2 s on Ultimate
- refuse Ultimate memory writes past $FFFF and audio captures above 65,536 sample pairs
- reject graphics and charset spans over $D000-$DFFF and gaps across it in assembled PRGs
- keep labels per program and clear them after program starts, resets and backend switches
- stop generated SID sequences when another program, reset or sound operation starts
- print render_petscii_text as data, send printer bitmap rows longer than 255 columns in valid strings and fix the greeting character map
- reject BASIC characters that have no PETSCII mapping and keep listing and tokenising round trips byte-exact
- reject mistyped mnemonics, fix ACME !text, !pet and !scr and check opcodes against ACME, 64tass, ca65 and KickAssembler
- make c64_rag rank with BM25, reject blank queries and leave developer documents out of the index
- keep unchanged modules when an incremental build moves dist/src into dist
- correct the REU decode (no Ultimate product has $DF0C-$DF0F), the UCI TCP connect timeout, the turbo speed probe at 48 MHz and $D031 bit 7 after a reset
  - Correction (2026-12-03): `$DF0C-$DF0F` are absent in the public U2-family top levels (source) and measured absent on the Ultimate 64 Elite (core 1.50) and the C64 Ultimate 1.2.1; the Ultimate 64 Elite II is not verified (`c64://ultimate/reu`).
- run the GitHub Actions workflows on the Node 24 releases of their actions

### Breaking or behaviour changes

- a missing C64BRIDGE_CONFIG file is an error; fix or unset the variable
- redirects are no longer followed; the HTTP status is returned
- U2_HOST no longer uses the C64U password; set U2_PASSWORD or a u2 section
- a missing VICE_BINARY is an error instead of falling back to x64sc
- upload_run_basic and upload_run_asm observe the program only with verify: true
- play_preset and c64_sound pipeline no longer verify by default; pass verify: true for a measurement
- unsupported assembler directives (.scr, .screen, .petscii, .endr, .dw) are errors that name the replacement
- bare numbers such as 0400 are rejected as ambiguous; write $0400 or 1024
- search_memory skips $D000-$DFFF on Ultimate; compare_memory, copy_memory and save_memory refuse ranges that overlap it unless includeIo is true
- set_registers refuses values wider than the register instead of masking them
- run_prg without symbolsFile clears earlier labels on every backend
- read_screen shows graphics screen codes as U+2592
- non-POST requests in stateless --http mode get 405 instead of an event stream

## 1.2.0 - 2026-11-14

### Features

- support c64_system pause and resume on VICE
- keep a persistent VICE monitor session so c64_debug steps and breakpoints survive between calls
- add the VICE soak test (npm run test:vice:soak)
- add the turbo and REU benchmark (npm run bench:turbo) and c64://ultimate/bench with measured values
- add game-development resources (c64://gamedev/index, architecture, techniques, toolchain, references)
- add Ultimate resources (c64://ultimate/hardware, uci, reu, upic, multisid), including C64U LED control
- add the game-development prompt and skill
- add the c64_rag docs operation for the curated specs
- load a VICE PRG in 0.6 s instead of 4.2 s, read the screen and type text on one monitor connection
- shrink tools/list and resources/list and start faster (lazy jimp, date-fns removed)

### Bug Fixes

- resume the CPU after a reset while an explicit pause is held on Ultimate devices
- fail fast while an Ultimate does not answer, report a rejected network password at startup, bypass HTTP proxies
- restore configuration snapshots in the flat form the firmware accepts, sending only changed items
- reject prototype-polluting configuration names and keep configuration passwords out of debug logs
- save to flash on restore with applyToFlash when no RAM changes are needed
- serialise pause acquisition behind the post-reset resume
- stop VICE operations at a checkpoint hit, delete stopping checkpoints before closing the monitor, wait for the stop after step and step_return, send reset while the CPU is still stopped
- keep polling the PC in wait_for_state with expectedPC
- reserve background task names before the first await and abort a start that was replaced while starting
- range-check assembler addresses and operands and BASIC program size, keeping 1.1.0 results for in-range 32-bit expressions
- stop BASIC verification only when BASIC is back in direct mode
- read host files only when they are regular files and expand a leading ~ in host paths
- validate drive ids and report an existing disk image file as a validation error
- clamp wait_for_text intervalMs, run screen patterns under a vm timeout on Node, return partial list_basic lines for a missing terminator
- remove date-fns from bun.lock

## 1.1.0 - 2026-11-12

### Features

- add c64_memory list_basic to list the BASIC program in memory (67ec19c)
- add a dump format with a PETSCII column to c64_memory read (15621e5)
- optionally wait for READY. after reset, reboot and power_cycle (d0f9f97)
- return capture_frame as PNG image blocks and stop sending raw pixels by default (bba6a9e)
- accept a category on c64_config load_flash, save_flash and reset_defaults (99fbe86)
- add c64_disk find_paths and fix the root search pattern (6cb639a)
- enable c64_program load_prg on VICE (e5e25a8)
- name undefined symbols and duplicate labels, add .equ .fill .align .text (3b08ca6)
- add operation effects, C64BRIDGE_ACCESS access modes and MCP tool annotations (7cd1e89)
- omit duplicated per-op schemas from tools/list (e848afe)
- expose per-operation backend support in descriptions, status resource and backend switch result (f941a7d)
- document updates form for c64_config batch_update (4767203)

### Bug Fixes

- override hono to 4.13.16 or later, which fixes five advisories in the MCP SDK's hono dependency
- share one REST request queue per device between the backend and C64Client (7eb9a2f)
- do not take a stale READY. for the new one and bound each screen read in waitForReady (e28e62f)
- pass image blocks from capture_frame through c64_batch (1e2c060)
- keep the encodeDevicePath comment on its function (4dbe7a1)
- end an explicit pause when the machine is reset, rebooted or powered off (c6a4616)
- check the final path of files written inside a resolved output directory (76c9df4)
- release the REST request queue when a request fails before it is sent (b4245b0)
- keep the package smoke test's stdin open for the whole run (5457fb8)
- update bun.lock for the removed fastify dependency (97bfa62)
- narrow package contents, ship skills, drop unused fastify and move octokit to devDependencies (261e6f8)
- run prepack from the scripts block so the package is built before packing (d513cc3)
- limit diagnostics retention and create diagnostics files owner-only (bc9ebec)
- validate the stream target and state the unencrypted UDP destination (b592339)
- correct two published tool examples that did not validate (7842d64)
- verify the loaded program and report unconfirmed execution instead of a crash (db49ddf)
- add autoFix opt-out to upload_run_basic and report rewritten lines (9f83f8a)
- read_screen follows the VIC screen base and character set (4036cfe)
- report truncation in search_memory and compare_memory and count stopped tasks (abe39b5)
- reject unmappable characters and unknown tokens in write_text (7fcbcec)
- validate wait_for_text patterns and bounds and return the screen on timeout (ee63f4e)
- report BASIC line number problems as validation errors (e2dac01)
- parse memory addresses and lengths with one strict parser (f086722)
- disassemble reads enough bytes for instructionCount and shows truncated tails as data (d3ab352)
- reject assembler operands and data that would be truncated (2772039)
- refuse to start VICE when the monitor port is already in use (7568435)
- keep the capture error, require a reachable local address and filter capture packet sources (9e25b8b)
- apply the c64_vice resource policy to c64_config on VICE (578ce99)
- send long keyboard feeds as consecutive monitor commands (bb3c43f)
- time out the VICE monitor connect after 5 seconds (d906b74)
- pair tool pauses across concurrent calls and keep an explicit pause (7ff2de7)
- serialise REST requests to one Ultimate device (597ded3)
- select the c64u or u2 backend when an endpoint variable is set (e7b5e3e)
- probe /v1/version and accept any HTTP response as reachable (2b135b1)
- reject invalid host, port and config file values at startup (b4f562d)
- state that poweroff needs outlet power and automatic startup to recover (e7e6744)
- merged grouped-tool schema accepts every operation's values (9c9850b)
- c64_batch reports failed commands as errors and limits batch size (2ed404f)
- name the public tool and required backends in unsupported-backend errors (9cd11cd)
- report unknown tools and prompts as validation errors listing valid names (ec53cfe)
- include allowed values and bounds in validation error text (4c3bfcd)
- bound background tasks and make their persistence robust (d646e87)
- validate background task operations and keep their results (619430c)
- pin the backend facade for background tasks at start (10de4a0)
- forward termination signals from the launcher to its child (6477a98)
- exit when the client disconnects or a signal arrives (7ee33a8)
- restrict HTTP MCP transport to loopback Host and Origin (e896684)
- serve each HTTP MCP request with its own server and transport (200b152)
- do not echo snapshot file content in config restore parse errors (8fa585b)
- confine host file paths from tool arguments to allowed directories (f7edb1b)

### Documentation

- list the new environment variables in mcp.json and the generated README table (2bc14c0)
- update agent guide, VICE support matrix, env variables and skills from the registry; move stale plan and worklog files (11c89fa)
- add hardening round 2 brief (6c2f160)

### Tests

- wait for the final task writes before checking for temporary files (61aa6fa)
- ignore the leading power-on silence when locating audio note gaps (2c4d546)
- give the wait_for_state match case room under parallel load (c0d13ae)
- stop device tests from relying on the unconfigured c64u fallback (326b862)

### Chores

- stop pull requests pushing the builder image, restrict token permissions and enforce the line coverage threshold (d51d37b)

## 1.0.7 - 2026-11-05

### Bug Fixes

- report tool failures through the shared error helpers (b043a1e)

### Refactoring

- remove unused exported functions (4eb7eea)

### Documentation

- regenerate MCP interface and README for config_get includeSecretValues (6a6d360)
- align server.json and AGENTS.md with registered tools and env (501089b)

## 1.0.6 - 2026-10-15

### Bug Fixes

- drop blank and comment-only lines from the merged coverage report (cfb9d9c)
- round SIDSOURCE vibrato and reject vibrato above the frequency range (a983e8a)
- avoid early VICE mount completion and accept empty disks (bfcfd29)
- show SIDSOURCE compiler warnings and free BASIC memory in tool results (cee8102)
- zero-fill reserved space that overlaps emitted bytes (629db1a)
- detect VICE autoload completion from machine state and keep the record of the first mount (fe0eb36)
- correct SIDSOURCE filter, slide and vibrato ranges, ties across sections and BASIC after the PRG (1787715)
- copy generated README text literally (a74054b)
- make VICE mounts and joystick presses robust and document their side effects (a5ddafd)
- keep an https baseUrl's scheme and path when only the port is overridden (780d7a6)
- zero-fill reserved space that adjoins the emitted bytes (c996b64)
- keep the baseUrl path and send the network password in the startup probe (d7119c6)
- reject notes above the SID range as validation errors before playback (dcd8315)
- silence the SID even when the SIDSOURCE player check cannot read memory (a08854d)
- limit the sid_silent assertion to the C64 Ultimate audio stream (b5c9c5f)
- fold only ASCII letters in REM text (99a859c)
- keep the last backend playing after music_play_preset (91ec58e)
- stop a running SIDSOURCE PRG player when silencing the SID (8100cd5)
- report SIDSOURCE errors as validation errors with their path (543a6e5)
- make SIDSOURCE play the composition it describes (7337731)
- word backend failures neutrally instead of blaming the firmware (533834f)
- drop C128-only key tokens from c64_input (cdc251d)
- store lowercase REM text as PETSCII letters (a4105b7)
- skip a partially written line when reading the diagnostics log (b2b26d6)
- measure audio for the sid_silent batch assertion (9393192)
- report SID notes above the frequency range instead of clamping them (cb234cc)
- allow 35 to 41 tracks for D64 images and report the track count used (a4ec462)
- start assembled programs at their first instruction (a83295c)
- apply < and > to the whole expression in the assembler (6c21055)
- reserve space with .res without emitting bytes (2fe3ec6)
- disassemble and assemble undocumented NOP $F4 as zero page,X (b41d7ff)
- keep the scheme and path of a baseUrl-only Ultimate endpoint (fc6d0e3)
- list only VICE resources that exist and mark unmount as Ultimate-only (6dd10bd)
- drive VICE drives through resources and commands that VICE has (59069c3)
- make VICE joystick input reach the emulated CIA (706aab8)

### Tests

- allow for frame quantisation when matching SIDSOURCE note gaps (add0362)
- ignore sidplayfp's leading silence when locating SIDSOURCE note gaps (e7639ad)
- check that the startup probe reaches a password-protected mock (84a4a7b)
- cover display, verified-write and silence-measurement failure paths (b01a902)
- cover VICE drive operations on the mock and backend failure paths (4a28d14)
- poll for background task completion and the first arpeggio note instead of fixed sleeps (08aaeaa)
- read the write-only SID registers as $00 in the mock, as the Ultimate 64 does (547c1a2)

## 1.0.5 - 2026-10-15

### Bug Fixes

- split printer text by expression length so BASIC lines stay short (f4929b8)
- clear quote mode in PETSCII art and limit multi-word names to braces (2c78e11)
- stop a replaced music_generate sequence promptly without cutting off the next one (eb7d14c)
- accept a READY. prompt that appears during the ASM liveness check (16c4a84)
- point the automatic SYS stub at the first instruction (77e3a9e)
- prefer the enabled drive for bus numbers and allow spaces in task names (e77b1fb)
- keep legacy top-level config fields to configs without profile sections (7eb584d)
- reject malformed numeric PETSCII tokens in write_text instead of parsing a prefix (276a062)
- keep printer text in the printer's character set (eb45113)
- ignore Object.prototype names when mapping VICE drive letters (7c5c800)
- ignore Object.prototype names in named PETSCII and address symbol lookups (187e057)
- share one hex byte parser and detect apostrophe BASIC errors in the runner (b6de728)
- type lowercase letters as PETSCII letters in write_text and key (09df5a3)
- include the bytes in the memory read text result (1ead15b)
- find drive8 by bus number in drive_mount_and_verify (6f9467c)
- match Ultimate firmware drive ids, SID uploads, config paths and config precedence (6a10c27)
- treat a machine-code routine that returns to READY. as success (b5f8626)
- add a SYS stub to machine code assembled at $0801 and enter through it (ac19018)
- reject malformed addresses instead of parsing a numeric prefix (4cc04a6)
- reject inherited object property names as grouped tool operations (68f3eb7)
- read full 64 KB VICE memory, display pixel offset, and 0-based joystick ports (4624cdc)
- store lowercase BASIC string text as PETSCII letters (3065c91)
- avoid blank lines between full-width PETSCII art rows (9aaaa87)
- print reverse-video glyphs in PETSCII art with RVS ON and RVS OFF (b9ccf79)
- correct {heart}, multi-word named PETSCII codes, and screen code decoding (ec644ba)
- tokenize BASIC like the ROM for DATA, ? and line ordering (31ab83b)
- include the underlying cause in tool error text (6cac9de)
- keep internal review documents out of the RAG index (ea35b48)
- accept %-prefixed binary literals in the assembler (bd05706)
- assemble at the load address, reject unsupported indexed modes, and support *, < and > in expressions (9089e28)
- reject bitmap layouts that overlap the character ROM shadow in VIC banks 0 and 2 (8db507e)
- compile top-level SIDSOURCE songs with note data and start each pattern on its first note (e9b8dfd)
- compare all expected bytes and fail on read errors in batch memory assertions (48fbe00)
- switch the drive type in drive_mount_and_verify instead of sending it as the mount mode (bba777a)
- reject background task names that would write outside the task folder (669c26f)
- let the note name override frequencyHz in sid_note_on as documented (144abc3)
- hold the SID gate for the note length in music_generate and clear it only between notes (da98608)
- detect BASIC errors whose names contain an apostrophe when polling (dd549b1)
- accept a $ prefix on each byte group in memory write hex input (64dad08)

### Tests

- parse multipart uploads byte-exactly in the firmware wire test (55e3b8d)
- update coverage tests for the SYS stub and the removed mock bypass (77b16fc)
- model the Ultimate 64 load_prg side effects and reset state in the mock (5dd6ec7)
- assemble the upload_run_asm integration program without a raw $0801 origin (9ef9bab)
- keep the no-config fallback probe off the network (fb8ad24)
- wait for asynchronous events instead of fixed short timeouts in two flaky tests (02fed10)
- remove the C64_TEST_TARGET=mock bypasses from C64Client (a3e099a)
- wait for music_generate playback calls instead of fixed sleeps (d0c7bff)

### Chores

- regenerate MCP interface files (f9ab0ca)

## 1.0.4 - 2026-10-07

### Bug Fixes

- align grouped tool platform gates and metadata with backend support across C64U/U64, U2/U2+/U2+L, and VICE, rejecting unsupported operations before device I/O (769075b)
- enable audio analysis (`record_analyze`, `analyze`) on VICE and U2 through the host audio input (06d1e12)
- wait for scanned npm archives before release verification (12686c3)

## 1.0.3 - 2026-10-07

### Bug Fixes

- retry audio and video stream startup after firmware host resolve errors (dc89bdd)
- analyze the Ultimate audio stream with per-channel offset removal and reliable stereo level and pitch detection (b88b2d6)
- read the firmware System Mode for accurate audio sample rates and report plain sample RMS (9860e51)
- update vulnerable runtime dependencies and synchronize npm and Bun lockfiles (f957831)
- require consistent release metadata and publish the exact tested npm archive from its prepared tag (814c3ed)

## 1.0.2 - 2026-08-07

### Bug Fixes

- resolve open Dependabot dependency alerts (f72973ec)

### Chores

- prepare release 1.0.1 (3eafecc5)

## 1.0.1 - 2026-07-20

### Bug Fixes

- make program-run polling truthful instead of assuming blind success (c0f5b00e)
- address Kilo Code review findings and raise patch coverage above 94% (ad93c5d6)
- restore C64BRIDGE_SKIP_AUTO_START after dynamic import instead of leaving it set process-wide (417ec892)
- use an impossible fixture path so the vice-leak check can't coincidentally pass (ec3b9660)
- make the 'no resolved config' createFacade test independent of real network reachability (59cf5d69)
- stop config-scenario tests from racing on the shared repo-root config file (87226bb0)
- harden C64 Bridge against 35 review findings (HARD01-001..035) (cfb7e4a8)

### Documentation

- add hardening 01-fable handover to the review trail (8b6cdef4)

### Chores

- prepare release 1.0.0 (cd435c85)

## 1.0.0 - 2026-07-14

### Bug Fixes

- skip publication when release exists, use curl to detect GitHub release, normalize repo URL in prepare-release (44f58332)
- skip publication when release already exists; add re-validation dispatch (e30d7fa8)

### Tests

- support native input probe in power cycle fixture (2c124bd1)

### Chores

- prepare release 0.9.3 (fd7c9952)

## 0.9.3 - 2026-07-12

### Highlights

- Added a concise BASIC memory map resource with consistent filesystem-to-resource URI mapping and cross-references alongside the existing KERNAL and full memory map documents.
- Standardised ROM routine resource filenames and paths so `c64://rom-routines/*` URLs map intuitively to matching Markdown files.
- Made VICE prewarming opt-in via `VICE_PREWARM=1` or `vice.prewarm: true`; default startup now keeps VICE lazy until first use.

### Maintenance

- Updated MCP server dependencies to current patch/minor versions and refreshed npm/Bun lockfiles.

## 0.9.2 - 2026-05-08

### Highlights

- Expanded the translation toolchain with a stronger 6510 assembler, BASIC tokenization, full opcode inventory coverage, and disassembly output that can reuse VICE symbols.
- Improved `c64_input` compatibility by flattening its grouped MCP schema and aligning its resource metadata with the current documentation set.

### Fixes

- Hardened memory helpers so malformed hex payloads and address ranges that overflow past `$FFFF` are rejected before reaching the backend.
- Improved coverage-report handling for temporary LCOV output and polished a README reference used in pull request workflows.

## 0.9.1 - 2026-05-07

### Highlights

- Added VICE monitor tooling, including monitor-state queries, continue execution, nuclear reset, and labeled checkpoints.
- Introduced grouped input and display-state workflows for keyboard and joystick control across supported backends.
- Expanded memory and debugging workflows with disassembly, symbol loading, batch execution, and bulk memory operations.

### Fixes

- Improved input handling, memory validation, and VICE backend reset/error-reporting behaviour.
- Fixed tool parameters in README.md

## 0.9.0 - 2026-05-07

### Highlights

- Added Claude Code as a first-class MCP client, including `.mcp.json` configuration and updated setup documentation.
- Improved Claude compatibility by flattening MCP tool schemas and returning structured JSON for memory reads. (Thanks @air)
- Standardised MCP resource paths for more consistent tool and resource discovery.
- Enhanced VICE backend support, documentation, smoke testing, and CI stability.

### Fixes

- Improved child-process output handling and logging.
- Stabilised CI startup checks, matrix validation, and Xvfb usage across platforms.

### Other

- Strengthened MCP schema validation, error handling, executable resolution, and integration test reliability.
- Regenerated README and MCP schemas for the updated tool format.
- Improved Bun integration, port validation, mock server management, and coverage checks.
- Added explicit VICE smoke-test logging.
- Updated ignore rules and minor test expectations.- add explicit vice smoke log step (d4a5442)
- 3rd party version updates

## 0.8.1 - 2026-03-27

- Added automatic publication to https://registry.modelcontextprotocol.io/

## 0.8.0 - 2026-03-26

### Highlights

- Introduced multi-backend runtime (C64U + VICE)
- Added diagnostics logging and performance improvements
- Enhanced test infrastructure, coverage, and CI stability
- Introduced SKILLS

### Fixes

- Fixed test isolation issues and CI memory problems
- Resolved edge-case runtime bugs

### Other

- General refactoring, test improvements, and maintenance

## 0.7.4 - 2026-03-07

### Features

- enhance network security by adding networkPassword support across configurations and clients; update documentation and tests accordingly (eef523d)
- Extended roll-out plan (3c5710e)
- Added Vice smoke test (27834c7)

### Bug Fixes

- update configuration resolution order in documentation and code; ensure repo config is preferred over home config (49a8806)
- update ViceClient to handle string and typed-array data chunks; add corresponding test (a708657)

### Refactoring

- Renamed audio/video data folders to sound/graphics to be consistent with doc folders (4a86a39)

### Documentation

- update configuration section in README for clarity and accuracy; add details on environment variables (0d55473)

### Tests

- add coverage for c64u facade operations with networkPassword support (55f506d)
- relocate binary monitor smoke test (708a816)

### Chores

- update package version and dependencies in package.json and package-lock.json (a1675d7)
- prepare release 0.7.3 (9688578)

### Other

- resolve BM smoke-test merge; switch timing logs to ms; add autostart polling; add doc/plans/vice-support (notes/plan/rollout) (c6d097e)
- Improved Vice binary monitor spec and C64U REST API comparison (6fde781)

## 0.7.3 - 2025-11-01

### Chores

- Improve release workflow (55855e6)
- prepare release 0.7.2 (dc038da)

### Other

- Added Vice docs (59f9d95)

## 0.7.2 - 2025-11-01

### Chores

- Improve release process (55d76a8)
- prepare release 0.7.1 (720871e)

## 0.7.1 - 2025-11-01

- No notable changes in this release.

## 0.7.0 - 2025-11-01

### Features

- Improved LLM tool discovery by consolidating to 12 tools with nested operations
- Upgrade to Node 24

## 0.6.0 - 2025-10-30

### Features

- Expanded ASM crash detection with low-memory, stack, and hardware monitoring plus post-run polling validation.
- Added comprehensive developer guides: sprite and charset workflows, PETSCII style and colour guide, BASIC pitfalls quickref.
- Introduced dynamically generated MCP resources for PETSCII and BASIC references.
- Enhanced RAG system with retrieval diversity, URI mapping, duplicate suppression, and SPDX-based metadata.
- Migrated CI and development tooling to Bun with reproducible Node 20 container workflow.
- Improved program runner outputs, audio generation, and metadata (including PRG and PAL/NTSC tags).
- Added new knowledge resources, developer examples, and improved LLM guidance.

### Bug Fixes

- Updated Docker base to Ubuntu 24.04 and installed Node 20 via `n`.
- Added native build dependencies (build-essential, python3) for Copilot setup.
- Fixed coverage configuration and reporting for Bun.
- Minor test and formatting corrections.

### Refactoring

- Optimized memory access by merging low-memory and screen RAM reads.
- Streamlined test execution and tooling using Bun.

### Documentation

- Reorganized and clarified meta tools, PETSCII, and Copilot documentation.
- Improved PETSCII code accuracy, VIC-II timing notes, and LLM readability.
- Updated rollout documentation for completed phases.
- Clarified Bun and npm compatibility.

### Tests

- Expanded test coverage across knowledge index, PETSCII, sprite workflows, and ASM polling.
- Added structured content and error handling verification.

### Other

- Improved BASIC specification and adjusted coverage targets.

## 0.5.1 - 2025-10-29

### Features

- Modularize meta.ts and add experimental tags (01bc020)
- Implement meta tools phase 1 with comprehensive tests (bc8d1bf)
- Add meta tools module for orchestration (dde23ac)

### Bug Fixes

- Improved docs on MCP server start (58c1bff)
- Use test/tmp folder for tmp test data (bd8d8ae)
- Test no longer tries to create /workspace (695d6a6)

### Refactoring

- Simplify timestamp parsing and formatting (610507e)
- Enhance filesystem tools for container awareness (97f22a5)

### Tests

- Add tests for device, metaModule, and C64Client invalid inputs (2b9c2c5)
- add tests for prompts registry (6578ea2)
- add tests for tools registry (0eed45c)
- hardcode expected MCP resource URIs and enforce min content size (782cf8a)

### Chores

- remove old monolithic meta.ts file (48e13a3)
- exclude coverage reports from git tracking (c53d898)
- sync lockfile after adding date-fns (c6b810d)
- remove tracked .c64bridge tasks.json and ignore state dir (22564b0)

### Other

- use namespaced temp dirs under .tmp-meta-tests/metaModule (82e2904)
- simplify date handling; use Date + date-fns addMilliseconds (536e75a)
- remove backwards-compat code and spec-alignment comments (0b6054c)
- align background task persistence with agent-state-spec (13cd6b7)
- Add agent state spec (31919b0)

## 0.5.0 - 2025-10-26

- No notable changes in this release.

## 0.4.0 - 2025-10-26

### Features

- Migrated to use the MCP SDK
- Improved knowledge base
- Consistent MCP/REST/RAG logs (b7c4172)
- Added chat mode on VS Code
- Improved RAG embeddings (5935f14)

## 0.3.0 - 2025-10-24

### Features

- Use device facade for backend abstraction, e.g. to support Vice(1927ff1)
- Simplify config (d62ab38)
- Add mock backend support and configure c64u base URL (4b3deaa)
- Add devices property to MCP tool options (caf9bbc)

### Bug Fixes

- post-package mcp check (d91e0f4)

### Chores

- Updated embeddings (599bfb5)
- update sample mcp config (154ccfd)
- Build PRs (c637c91)
- Build PRs (5a6cf6d)
- Run CI build on branches (58bb6d1)

## 0.2.5 - 2025-10-24

### Features

- Parallel Docker-based build (172c6d7)

### Chores

- Split package check workflow (240c06f)
- Drop swagger-typescript-api dependency (165ac8b)
- Document mock server helpers (3703cf9)
- Fix package check shell (f2c94ca)
- Harden package verification (a00ac01)
- Renamed GitHub workflow step (47dacb8)

## 0.2.4 - 2025-10-24

### Features

- Add RAG asset copying and runtime resolution (1e4f500)

### Chores

- Remove duplicate sources.csv from package (0e36f23)
- Removed 'post-' prefix from post-package-check.yml (8f700cd)
- add post-package smoke checks (4a15329)

## 0.2.3 - 2025-10-23

### Bug Fixes

- Flexible launcher so npm start works both from source and the published package (3b0ee24)
- load generated client from src during tests (0d78fff)

### Chores

- Remove duplicates from package (f1b9c23)

## 0.2.2 - 2025-10-23

### Chores

- Extend CHANGELOG.md automatically (fc3c5a3)

## 0.2.1 - 2025-10-23

### Added (0.2.1)

- CLI entrypoint `c64bridge` to enable `npx c64bridge` quick start.
- Clear installation paths in README (Quick start with npx, Persistent install with npm, From source).

### Changed (0.2.1)

- Package contents: ensure `mcp.json`, `AGENTS.md`, and `.github/prompts/**` are included in the npm tarball; tighten `files` list.
- Entry point set to `dist/index.js`; README badges refined; section icons adjusted for a more professional look.
- Health check guidance updated to use server `/health` and device `/tools/version`.

### Fixed (0.2.1)

- Post-publish smoke verification: run checks in the installed package directory (avoids false negatives).
- Release badge alignment; documentation touch-ups.

## 0.2.0 - 2025-10-23

### Added (0.2.0)

- Release preparation script (`npm run release:prepare`) to bump versions in `package.json` and `mcp.json` and regenerate `mcp-manifest.json`.
- Auto-generation of `mcp-manifest.json` at build time by scanning `@McpTool` annotations.
- Troubleshooting guide (`doc/troubleshooting-mcp.md`) and expanded documentation for RAG, SID programming, and development workflow.
- RAG discovery pipeline for GitHub sources and refreshed example embeddings.

### Changed (0.2.0)

- README: overhauled highlights, tool descriptions, and structure; relocated Local RAG documentation for clarity.
- Refactor: removed legacy `src/mcpManifest.json` in favor of generated `mcp-manifest.json`; extracted VICE execution into `viceRunner.ts`.

### Tests (0.2.0)

- Verified build emits `dist/mcp-manifest.json` with expected tools; improved mock and real-device testing notes.

## 0.1.0 - 2025-10-22

### Added

- Initial public release of c64bridge MCP server.
- Local RAG subsystem with prebuilt embeddings under `data/`.
- Full tool surface for BASIC/ASM upload, screen/memory access, drives, and SID control.
- Documentation under `doc/`, plus `AGENTS.md`, `.github/prompts/*.prompt.md`, and `data/context/chat.md`.
- GitHub Actions release pipeline and npm packaging configuration.
