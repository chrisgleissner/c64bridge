# Ultimate Streaming: Sampled Audio and Pictures from USB/SD

**Summary:** Sampled audio and full-screen pictures on an Ultimate are moved by the device, not by the 6510. The Ultimate Audio sampler plays raw signed PCM straight from REU memory, and the UCI command LOAD_REU fills the REU from a file on USB or SD without the C64 touching the bytes. This file gives the sampler data format, how to pick a rate, a ring buffer for audio longer than the free REU, the layout of picture files for Upic, rules for animation files, and how to schedule the single UCI command channel in one frame. `c64_sound` `convert_sample` and `c64_graphics` `convert_upic` write the sampler and picture layouts (`data/ultimate/converters.md`); no converter writes the ring or animation files described here. <!-- A:STRM-019 -->
**Read when:** a program plays sampled music or speech on an Ultimate, plays audio longer than the REU, or loads full-screen pictures or animation from USB/SD during a demo or game.

Sources: public firmware GideonZ/1541ultimate (master `8094c1661`, 2026-12-03; paths are relative to it; release 3.15a is the tag `v3.15a`) and the measurements in c64://ultimate/hardware, c64://ultimate/reu, c64://ultimate/upic and c64://ultimate/networking. Nothing here is copied from a third-party program; the file layouts below are design rules derived from firmware facts, except the public `.upic` v1.3 layout, which is described in c64://ultimate/upic. "Not verified on hardware" marks statements from reading the source or from planning.

## Requirements and setup

| Need | Detail |
|---|---|
| Command Interface | `Command Interface` = Enabled (c64://ultimate/uci) | <!-- A:UCI-009 -->
| REU | `RAM Expansion Unit` = Enabled and `REU Size` = 16 MB for the largest ring | <!-- A:STRM-020 -->
| Sampler | `Map Ultimate Audio $DF20-DFFF` = Enabled (default Disabled). The sampler is an optional part of the FPGA build (c64://ultimate/hardware); a host-side probe is `PUT runners:modplay` with a `file` path that does not exist: 501 means the FPGA has no sampler, 404 means a sampler is present (the sampler check comes before the file load). Never probe with an existing module or a POST body: on a device with a sampler that overwrites the REU and starts the player | <!-- A:SMP-037 -->
| Turbo | `Turbo Control` in registers mode, for programs that draw with the CPU (Upic) | <!-- A:ULT-030 -->

Ship a sidecar `.cfg` with the program for these items (rules and limits: c64://gamedev/toolchain, section 7; do not repeat them here). At start, check every item on the text screen and print the missing setting by name, as described in c64://ultimate/upic, Detection and fallback.

## Sampler data format

- Signed PCM, no header. 8-bit samples have their centre at 0, 16-bit samples are little-endian (`fpga/io/sampler/vhdl_source/sampler2.vhd:172-198,218-227`). <!-- A:SMP-016 -->
  Mono, or left and right interleaved sample by sample (interleaving: not verified on hardware, see c64://ultimate/hardware). <!-- A:SMP-018 -->
- Rate = 6,250,000 / (divider + 1 + f x k) Hz, with f = 1 for 8-bit and 2 for 16-bit data and k = 3/4 on the U64 and 1/2 on the C64U (other targets and the evidence: c64://ultimate/hardware, sampler). <!-- A:SMP-025 -->
  On the C64U 6.25 MHz / (divider + 1) is 0.13 % (8-bit, divider 391) to 0.78 % (16-bit, divider 128) too high (issue 265). <!-- A:SMP-027 -->
  On the U64 the error is larger (16-bit, divider 128: 1.16 %), and on both it grows at smaller dividers (from the formula above). <!-- A:SMP-058 -->

| Divider | U64, 8-bit | U64, 16-bit | C64U, 8-bit | C64U, 16-bit | <!-- A:SMP-038 -->
|---|---|---|---|---|
| 283 | 21,949 Hz | 21,891 Hz | 21,968 Hz | 21,930 Hz |
| 141 | 43,783 Hz | 43,554 Hz | 43,860 Hz | 43,706 Hz |
| 120 | 51,335 Hz | 51,020 Hz | 51,440 Hz | 51,230 Hz |

- The table is computed from the formula; measurements on a U64 Elite build `ea0ec543` (reports 3.15a) and a C64U 1.2.1 (2026-12-03, all four columns at dividers 128 to 1000) agree with it within 0.04 tick per sample (c64://ultimate/hardware). <!-- A:SMP-039 -->
- Choose the rate from the divider for the target, then resample on the host to that rate, not the other way round (`c64_sound` `convert_sample` does this, `data/ultimate/converters.md`). <!-- A:SMP-040 -->
- Bytes per second: rate x bytes per sample x channels. 8-bit mono at divider 283 on the U64 = 21.9 KB/s; 16-bit stereo at divider 120 on the C64U = 204.9 KB/s. <!-- A:SMP-041 -->
- Start address is 26 bits (REU memory begins at `$1000000`), length 24 bits, so one voice plays up to 16 MB per run. <!-- A:SMP-042 -->
- Keep the rate, loop points and length in the program or in a small manifest next to the file, not inside the PCM file. <!-- A:STRM-021 -->

## Why raw, sampler-ready files

The C64 never reads the samples. DOS LOAD_REU moves file bytes into the REU unchanged and the sampler plays them in place, so a header or a conversion step in the player would cost CPU time or a second copy. <!-- A:STRM-022 -->

Pad each file with silence to a multiple of 65,536 bytes. The reasons come from the firmware:

- LOAD_REU in firmware master since the merge of 2026-11-10 (commit `4ba445001`, PR 1069; commit dated 2026-11-07; not in release 3.15a and not in the bench build `ea0ec543` of 2026-11-09) moves data in 64 KB slices (`software/filemanager/dos.cc:259-294`, `software/components/sliced_transfer.h:27-61`); release 3.15a reads the whole length in one call. <!-- A:STRM-023 -->
- An REU DMA length of 0 means 64 KB (c64://ultimate/reu).
- A ring made of whole 64 KB banks lets every refill be one command with no partial tail, and the offset of slice k is `k x $10000`. <!-- A:STRM-024 -->

## Ring buffer for audio longer than the free REU

Design from the source; the whole recipe is not verified on hardware. <!-- A:STRM-025 -->

1. Open the file on DOS instance 2 (target `02`), so instance 1 stays free for picture loads. Keep it open for the whole run.
2. Reserve a ring of N x 64 KB in the REU (N of at least 4 so a refill has time to finish).
3. Preload the ring, start a voice (or an interleaved voice pair) with repeat A at the ring start and repeat B at the ring end.
4. While it plays, refill the part already played with one LOAD_REU of the next slice (`02 21 <addr:32> <len:32>`, length `$10000`). <!-- A:STRM-026 -->
   LOAD_REU reads from the file's current position and does not seek; a length of 0 loads 0 bytes; a range past the 16 MB REU is cut and answers `02,REQUEST TRUNCATED` (`software/filemanager/dos.cc:18,259-294` in master, `254-285` in `v3.15a`). To restart a file, issue FILE_SEEK `02 06 <pos:32>` first. <!-- A:STRM-027 -->
5. The sampler has no position register, so the program has to know how far the voice has read:
   - time-based: count time from the sample rate with a CIA timer or the frame counter and refill one full slice later than strictly needed; or
   - interrupt-based: use two non-repeating voices (or voice pairs) in turn. Each raises its end-of-sample interrupt (control bit 2, clear at `+$1F`); the handler refills the buffer that just ended and starts it again after the other. This needs no position read-back. Whether the end-of-sample interrupt reaches the 6510 is read from the VHDL; not verified on hardware. <!-- A:SMP-015 -->
6. Budget example: 16-bit stereo at divider 120 on the C64U (51,230 Hz) is 204.9 KB/s, about 3.1 slices of 64 KB per second. <!-- A:SMP-041 -->
   Each refill costs one UCI command (a small command costs about 1.7 ms, c64://ultimate/networking) plus the time the firmware needs to read the file. The sustained USB and SD rate while the sampler plays, and whether the C64 is halted during LOAD_REU on firmware 3.15a and C64 Ultimate 1.2.1, are not verified on hardware. <!-- A:STRM-028 -->
7. Files that fit in the free REU (up to 16 MB minus other REU data) need no ring: load them once at a scene change. <!-- A:STRM-029 -->

Receiving audio over the network instead: a host can write into the same ring with port 64 `FF07` frames (at most 65,532 data bytes per frame, so a 64 KB slice needs two frames; c64://ultimate/networking). The host paces the data and the program guards against the race with a flag byte.

## Picture files for Upic

c64://ultimate/upic describes the renderer and the picture buffer: 384x256 pixels, 192 byte columns of 256 bytes, low nibble the even pixel, 49,152 bytes, with a palette of 16 RGB entries (48 bytes).

- Prefer the public `.upic` v1.3 layout described in c64://ultimate/upic (256-byte header, palette at offset `$D0`, bitmap at `$100`). The bitmap starts on a page boundary, so the program can seek to `$100` (FILE_SEEK) and move the bitmap with one LOAD_REU into the REU or one READ_DATA into hidden columns, then read the 48 palette bytes separately.
- Fixed-size pictures make a slide show simple: picture k starts at `k x file size` in one container file (a plain concatenation made by the host), so no index table is needed and every load is one command of known length. Such a container is a project convention, not a `.upic` feature. <!-- A:STRM-030 -->
- Apply the palette after the bitmap is in place, under a fade or a black frame: UCI `04 52` takes the whole palette (message length 50). A blocking palette write takes about 0.15 to 5 ms on an idle device and up to about 10 ms under a REST load of about 65-70 requests per second (c64://ultimate/upic); on exit send `04 54`.
- Older firmware answers `21,UNKNOWN COMMAND` to `04 51`-`04 54` (c64://ultimate/uci). Store a 16-entry map from each palette index to the nearest standard C64 colour with the picture, and remap the nibbles once at load time, so the picture still shows on that firmware. The map is a host-side design; not verified on hardware. <!-- A:STRM-031 -->

## Animation files

Animation has a different access pattern from pictures: many small frames read in order, each covering a region of the screen. Keep animations in their own files, separate from picture files.

- No format is defined yet; a converter and a format are planned. A reasonable layout: a frame table (offset, region rectangle in byte columns and rows, length), then frames padded to 256 bytes, the whole file padded to a multiple of 65,536 bytes. <!-- A:STRM-032 -->
- Budget rules from measured facts (c64://ultimate/upic): an REU-to-RAM fetch stalls the CPU at about 4.3 bytes per microsecond at 64 MHz, so a 12 KB region costs about 2.9 ms and must happen outside the displayed rows. One 256-byte column per frame ran 500 frames without glitches on the C64 Ultimate.
- Data rate = frame bytes x frame rate. Check it against the refill budget above when audio streams at the same time.

## Scheduling one frame

Only one UCI command is in flight at a time and the same channel serves audio refill, picture load and palette change. <!-- A:STRM-033 -->

- Priority: audio refill, then palette, then picture.
- Push each command once and poll its status once per frame; never wait inside the displayed part of a Upic frame. <!-- A:STRM-034 -->
- Use REU DMA only in the free time (c64://ultimate/reu); host REST memory reads glitch Upic frames (c64://ultimate/upic).
- Where several steps are queued, keep a small state machine as in c64://ultimate/upic, Game architecture on Upic.

## MOD player

The firmware MOD player (REU offset 0 plus the sampler, REST `runners:modplay`) is described in c64://ultimate/hardware and c64://ultimate/reu. It is not part of the recipes above.

## Not verified

| Claim | What would settle it |
|---|---|
| Stereo interleave: start offset of the right voice and pan pairing | play a known L,R buffer on U64 and capture it (`c64_sound` `capture_samples`) | <!-- A:SMP-018 -->
| End-of-sample interrupt reaches the 6510 and clears at `+$1F` | interrupt counter on U64 | <!-- A:SMP-015 -->
| Sustained USB and SD LOAD_REU rate while a 204.9 KB/s voice pair plays | ring recipe run on U64, measuring refill time | <!-- A:STRM-028 -->
| C64 halted during LOAD_REU on firmware 3.15a and C64 Ultimate 1.2.1 | cycle counter during LOAD_REU | <!-- A:STRM-028 -->
| Repeat-B equal to length with repeat off | single-voice test on U64 | <!-- A:SMP-019 -->
| Standard-colour fallback map for pictures | run a picture on firmware without `04 51` | <!-- A:STRM-031 -->
