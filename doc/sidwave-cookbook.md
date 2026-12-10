# SIDWave prompt cookbook

Six prompts for an AI client with C64 Bridge connected. Each ends in something you can hear. Paste a prompt as it is and replace the file names with your own. The two files that the musician prompts name are original pieces in the [showcase example](https://github.com/chrisgleissner/c64bridge/tree/main/examples/pulse-guard/convert).

## Before you start

- Register C64 Bridge with your client as in the [Quick start](../README.md#quick-start), and install VICE.
- Keep your music files in the working directory of the C64 Bridge server (most clients start it in their own working directory; not when that is your home directory or `/`), or add their folder to `C64BRIDGE_ALLOWED_DIRS`. C64 Bridge reads and writes files there, in `~/.c64bridge`, in the state directory and in the temp directory only, unless `C64BRIDGE_ALLOWED_DIRS` adds more. A folder whose path has a component starting with a dot (for example `~/work/.music`) is refused unless `C64BRIDGE_ALLOW_HIDDEN_PATHS=1` ([details](hardening-behavior.md)). <!-- A:SWV-100 -->
- **To hear VICE,** set `VICE_ARGS=-sounddev pulse` (Linux) in the server environment in the default visible mode, where warp is off. A headless VICE (`VICE_VISIBLE=false`) runs with warp on unless `VICE_WARP=false`, and does not play in real time. A VICE that C64 Bridge starts has no audio output otherwise. For other systems, use the name of a VICE sound driver of your install. The WAV files below play in any audio player and need no sound setting. <!-- A:SWV-101 -->
- **On hardware,** replace "in VICE" with "on c64u" in a prompt; `c64u` is also the backend name for an Ultimate 64. Prompts 1 and 3 were also run on an Ultimate 64 Elite, see [Verification on an Ultimate 64](#verification-on-an-ultimate-64). <!-- A:SWV-102 A:SWV-136 -->
- As a planning figure (not measured here), allow about as long as the audio for each output file when rendering a WAV. A client with a short call timeout needs the background task described in the `sid-music` skill. <!-- A:SWV-103 -->

The client follows the [`sid-music` skill](../.github/skills/sid-music/SKILL.md), which has walkthroughs for musicians, game developers and archivists.

## Musicians

### 1. Hear your song on the SID

> In VICE: play my MIDI file harbour_lights.mid on the C64's SID and tell me what was lost in the conversion.

You get the song playing in VICE, a list of what the conversion lost with counts, an editable SIDWave score and a PRG. The same prompt works with MusicXML, ProTracker modules, ABC and the other formats that `c64_sound` `formats` marks as readable. <!-- A:SWV-104 -->

### 2. Stems and a transposed version

> Render my module tin_robot.mod to WAV as the SID plays it: the full mix and one file per voice. Then transpose it up two semitones, render that version too and play it in VICE.

You get a mix, three voice files, a converted score, a transposed score and its WAV. A four-channel module loses one channel on a single SID, and the loss list names it and counts its notes. <!-- A:SWV-105 -->

## Game developers

### 3. Title music with sound effects in your game

> Compose chiptune title music for my game and add a jump sound and a coin sound. Build it for $8000 as a 64tass include with at most 8000 cycles per play call, tell me the measured worst case, and run it in VICE in a test program that plays the coin sound when I press fire.

You get the score with two effects, a self-contained source include with the entry points `sidwave_init`, `sidwave_play` and `sidwave_sfx`, the binary, a symbol file, the memory and zero page the build uses, the measured cycles per play call, and the test program running. The coin sound takes one voice for a few frames while the music continues. <!-- A:SWV-106 -->

### 4. A level loop within a frame budget

> Compose a funk loop for level 2 of my game with at most 6000 cycles per frame. Build it for $8000 as an ACME include, render it to WAV, run it in VICE from a test program that uses the include, and tell me the measured worst case and the memory it needs.

You get the score, the include, a WAV, the test program running and the figures. The build is refused if the measured play call exceeds the limit. <!-- A:SWV-107 -->

## Retro and AI enthusiasts

### 5. A new SID tune without a C64

> I do not own a C64. Compose a new ambient tune, tell me its key and form, render it to WAV, check the WAV against the score, and play it in VICE.

You get a score, its key, metre and form, a WAV, a pitch check of the rendered audio and the tune playing in VICE. The audio check analyzes the mixed signal and does not separate voices; it is a sanity check, not a comparison of every note. <!-- A:SWV-108 -->

### 6. Open up an old SID file

> I found old_tune.sid. Tell me who wrote it and what it needs, make a preservation bundle and verify it, render each of its three voices to its own WAV, and play it in VICE.

You get the header facts, a preservation bundle (recovered score, report and manifest) with its verification, three voice files and the tune playing. SID reconstruction is experimental: the recovered score is approximate and carries a verdict that says how far it matches. The voice files come from that score and are diagnostic audio, not stems of the original player. On VICE the playback is the reconstruction of the first 30 seconds; on a C64 Ultimate or U2 the original file plays. <!-- A:SWV-109 -->

## Verification run on VICE

All six prompts were run on 2026-11-27 through the MCP server with VICE 3.10 (PAL), by an agent that made the tool calls described in the prompts and skills. VICE wrote its SID register writes to a file (`-sounddev dump`). "Notes match" means that, for each voice, the note frequencies VICE received are the same, in the same order, as an offline trace of the score. WAV levels are RMS relative to full scale.

| Prompt | Produced | SID output check |
| --- | --- | --- |
| 1 | 36.9 s loop, 3 voices; 1 loss (one drum hit dropped); score and PRG | Notes match over the first 15 s: 52, 26 and 52 notes | <!-- A:SWV-120 -->
| 2 | 39 s mix, 3 stems of 38.4 s, 39 s transposed mix; channel 4 (72 notes) dropped | Non-silent WAVs (RMS 0.022 to 0.048); transposed playback matches over 8 s: 26, 1 and 36 notes | <!-- A:SWV-121 -->
| 3 | 59.1 s of music, 2 effects; player at $8000-$99D1, variables $99D2-$9B47, zero page $FB-$FE; worst play call 4547 cycles measured, 5893 upper bound (a different seed from the Ultimate 64 run, so the sizes differ by a few bytes) | Voices 1 and 3 match over 15 s (63 and 9 notes); the coin effect appears on voice 2 once for each of two fire presses | <!-- A:SWV-122 -->
| 4 | 82.3 s loop in E dorian; player at $8000-$9AC9, variables to $9C0C; worst play call 4277 cycles measured, 4738 upper bound; 83 s WAV | Notes match over 10 s: 31, 10 and 1 notes; WAV RMS 0.049 | <!-- A:SWV-123 -->
| 5 | D minor, 80 BPM, 32 bars AABA, 96 s loop; 97 s WAV; reported pitch deviation 11.4 cents | Notes match over 12 s: 16, 8 and 1 notes; WAV RMS 0.059 | <!-- A:SWV-124 -->
| 6 | Bundle of 3 files, verification passed, verdict "not strictly exact" over 180 s; three 30 s voice files | Playback of the reconstruction matches the score the SID file was built from over 8 s: 34, 35 and 6 notes; voice WAVs RMS 0.030 to 0.045 | <!-- A:SWV-125 -->

The input files of prompts 1, 2 and 6 were written for this test. The input of prompt 6 was compiled by SIDWave itself, so it does not show how well reconstruction works on tunes made with other players.

## Verification on an Ultimate 64

Run on 2026-12-10 on an Ultimate 64 Elite with firmware 3.15a (build ea0ec5432, core 1.50, FPGA 126) in PAL mode, by the HIL case `sidwave-playback`, which starts the music the way the `play` operation does (backend `c64u`, which also names an Ultimate 64). An UltiSID answered at `$D400`; both SID sockets were disabled. The case restored the configuration.

Nobody listened to the machine and no audio was recorded in this run. The checks read memory over the REST API:

- **Player state matches** means that the RAM of the music player, read in one REST request, equals an offline 6502 emulation of the same program after a whole number of play calls, or, when the read stopped the CPU inside a play call, after one of the stores of that call. Eight snapshots 1.2 s apart give the call rate from the times of the first and last request, with up to one call of uncertainty at each end (consecutive calls can leave the same state), to within ±0.5 calls per second at 50 calls per second; the interval contained the PAL frame rate of 50.12 per second in every run. <!-- A:SWV-130 -->
- **Voice 3 activity** means that the readback registers `$D41B` and `$D41C` changed while the music played. The SID has no readback for voices 1 and 2. <!-- A:SID-023 --> <!-- A:SWV-131 -->

| Run | Check | Result |
| --- | --- | --- |
| `play` with a MIDI file (the chiptune preset exported to MIDI), the module `tin_robot.mod` and the chiptune preset as a SIDWave score | PRG in RAM equals the saved PRG outside the bytes the player writes; `$0314` points to the SIDWave interrupt handler; player state matches in every snapshot; voice 3 activity | Passed for all three; a two-voice conversion of `harbour_lights.mid` showed no voice 3 activity (control) | <!-- A:SWV-132 -->
| `play` with a SID file built from the chiptune preset (the original file, played by the firmware) | The firmware's SID player shows title, author, song 1 / 1 and a play time that advances; the file's data is in RAM; player state matches; voice 3 activity | Passed | <!-- A:SWV-133 -->
| `play` with a five-song SID compiled from the showcase score, `song: 3` | SID player shows song 3 / 5; player state matches song 3 and does not match song 4; voice 3 activity | Passed | <!-- A:SWV-134 -->
| Prompt 1, `harbour_lights.mid` | 36.9 s loop, 3 voices, 1 loss (one drum hit dropped), as on VICE; PRG, interrupt and player state checks; voice 3 activity | Passed | <!-- A:SWV-135 -->
| Prompt 3 with the chiptune preset (seed 3) and the effects `jump` and `pickup`, built for `$8000`, in a test program that starts `pickup` when fire is pressed | Player at `$8000`-`$9845`, variables `$9846`-`$99D1`; the compiler reports a worst play call of 4491 cycles with effects in its emulator, upper bound 6829 (cycles were not measured on the Ultimate). The program calls the player twice per frame. Player state matches in every snapshot before a press and after each of two fire presses injected with `machine:input` (the call of `c64_input`), with `pickup` started at the play call that the program logged for the press | Passed | <!-- A:SWV-136 -->
| The [Pulse Guard](../examples/pulse-guard/README.md) PRG | Title screen text `PRESS FIRE TO START`; the game's interrupt installed and its frame counter advancing; title song player state matches (the title intro changes few bytes, so several call counts give the same state); injected fire on port 2 changes the game from the title to play and draws the status lines `SCORE` and `WAVE`; voice 3 activity in the title song and, within 20 s of the press, in the flight song (its first sections have no lead) | Passed; the game was not played further and its sound effects were not checked | <!-- A:SWV-137 -->

Not verified: prompts 2, 4, 5 and 6 as written (the SID file runs above cover playing an original SID, with files that SIDWave built, not tunes made with other players); a C64 Ultimate or a U2 cartridge; a physical SID chip; NTSC; `configure: true` and scores with several SIDs; audio capture; the `sidwave play --target u64` command line. <!-- A:SWV-139 -->
