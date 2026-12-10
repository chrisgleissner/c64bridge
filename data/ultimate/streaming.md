# Ultimate Streaming: Sampled Audio and Pictures from USB/SD

**Summary:** The device, not the 6510, moves sampled audio and pictures: the Ultimate Audio sampler plays raw signed PCM from REU memory, and UCI LOAD_REU fills the REU from a USB or SD file without the C64 touching the bytes. Covers the sampler data format, rate choice, a ring buffer for audio longer than the free REU, Upic picture files, animation files, and scheduling the single UCI command channel in one frame. `c64_sound` `convert_sample` and `c64_graphics` `convert_upic` write the sampler and picture layouts (`data/ultimate/converters.md`); no converter writes the ring or animation files. <!-- A:STRM-019 -->
**Read when:** a program plays sampled music or speech on an Ultimate, plays audio longer than the REU, or loads full-screen pictures or animation from USB/SD during a demo or game.

Sources: public firmware GideonZ/1541ultimate (master `8094c1661`, 2026-12-03; paths relative to it; release 3.15a = tag `v3.15a`) and the measurements in c64://ultimate/hardware, c64://ultimate/reu, c64://ultimate/upic, c64://ultimate/networking. The file layouts below are design rules derived from firmware facts, except the public `.upic` v1.3 layout (c64://ultimate/upic). "Not verified on hardware" marks statements from source reading or planning.

## Requirements and setup

| Need | Detail |
|---|---|
| Command Interface | `Command Interface` = Enabled (c64://ultimate/uci) | <!-- A:UCI-009 -->
| REU | `RAM Expansion Unit` = Enabled and `REU Size` = 16 MB for the largest ring | <!-- A:STRM-020 -->
| Sampler | `Map Ultimate Audio $DF20-DFFF` = Enabled (default Disabled). The sampler is an optional part of the FPGA build (c64://ultimate/hardware). Host-side probe: `PUT runners:modplay` with a nonexistent `file` path: 501 = no sampler in the FPGA, 404 = sampler present (the sampler check precedes the file load). Never probe with an existing module or a POST body: with a sampler that overwrites the REU and starts the player | <!-- A:SMP-037 -->
| Turbo | `Turbo Control` in registers mode, for programs that draw with the CPU (Upic) | <!-- A:ULT-030 -->

Ship a sidecar `.cfg` with the program for these items (rules and limits: c64://gamedev/toolchain, section 7). At start, check every item and print the missing setting by name on the text screen (c64://ultimate/upic, Detection and fallback).

## Sampler data format

- Signed PCM, no header; 8-bit centre at 0, 16-bit little-endian (`fpga/io/sampler/vhdl_source/sampler2.vhd:172-198,218-227`). <!-- A:SMP-016 -->
  Mono, or left and right interleaved sample by sample (interleaving not verified on hardware, c64://ultimate/hardware). <!-- A:SMP-018 -->
- Rate = 6,250,000 / (divider + 1 + f x k) Hz; f = 1 (8-bit) or 2 (16-bit); k = 3/4 on the U64, 1/2 on the C64U (other targets and evidence: c64://ultimate/hardware, sampler). <!-- A:SMP-025 -->
  On the C64U 6.25 MHz / (divider + 1) is 0.13 % (8-bit, divider 391) to 0.78 % (16-bit, divider 128) too high (issue 265). <!-- A:SMP-027 -->
  On the U64 the error is larger (16-bit, divider 128: 1.16 %); on both it grows at smaller dividers (from the formula). <!-- A:SMP-058 -->

| Divider | U64, 8-bit | U64, 16-bit | C64U, 8-bit | C64U, 16-bit | <!-- A:SMP-038 -->
|---|---|---|---|---|
| 283 | 21,949 Hz | 21,891 Hz | 21,968 Hz | 21,930 Hz |
| 141 | 43,783 Hz | 43,554 Hz | 43,860 Hz | 43,706 Hz |
| 120 | 51,335 Hz | 51,020 Hz | 51,440 Hz | 51,230 Hz |

- Table computed from the formula; measurements on U64 Elite build `ea0ec543` (reports 3.15a) and C64U 1.2.1 (2026-12-03, all four columns, dividers 128 to 1000) agree within 0.04 tick per sample (c64://ultimate/hardware). <!-- A:SMP-039 -->
- Choose the rate from the divider for the target, then resample on the host to that rate (`c64_sound` `convert_sample` does this, `data/ultimate/converters.md`). <!-- A:SMP-040 -->
- Bytes per second: rate x bytes per sample x channels. 8-bit mono at divider 283 on the U64 = 21.9 KB/s; 16-bit stereo at divider 120 on the C64U = 204.9 KB/s. <!-- A:SMP-041 -->
- Start address 26 bits (REU begins at `$1000000`), length 24 bits: one voice plays up to 16 MB per run. <!-- A:SMP-042 -->
- Keep rate, loop points and length in the program or a manifest next to the file, not in the PCM file. <!-- A:STRM-021 -->

## Why raw, sampler-ready files

The C64 never reads the samples: LOAD_REU moves file bytes into the REU unchanged and the sampler plays them in place, so a header or conversion step would cost CPU time or a second copy. <!-- A:STRM-022 -->

Pad each file with silence to a multiple of 65,536 bytes, because:

- LOAD_REU in firmware master since the merge of 2026-11-10 (commit `4ba445001`, PR 1069, dated 2026-11-07; not in release 3.15a or bench build `ea0ec543` of 2026-11-09) moves data in 64 KB slices (`software/filemanager/dos.cc:259-294`, `software/components/sliced_transfer.h:27-61`); release 3.15a reads the whole length in one call. <!-- A:STRM-023 -->
- An REU DMA length of 0 means 64 KB (c64://ultimate/reu).
- A ring of whole 64 KB banks makes every refill one command with no partial tail; slice k is at offset `k x $10000`. <!-- A:STRM-024 -->

## Ring buffer for audio longer than the free REU

Design from source; the recipe is not verified on hardware. <!-- A:STRM-025 -->

1. Open the file on DOS instance 2 (target `02`), so instance 1 stays free for picture loads. Keep it open for the whole run.
2. Reserve a ring of N x 64 KB in the REU (N at least 4 so a refill can finish).
3. Preload the ring, start a voice (or an interleaved voice pair) with repeat A at the ring start and repeat B at the ring end.
4. While it plays, refill the part already played with one LOAD_REU of the next slice (`02 21 <addr:32> <len:32>`, length `$10000`). <!-- A:STRM-026 -->
   LOAD_REU reads from the file's current position, no seek; length 0 loads 0 bytes; a range past the 16 MB REU is cut and answers `02,REQUEST TRUNCATED` (`software/filemanager/dos.cc:18,259-294` in master, `254-285` in `v3.15a`). To restart a file, issue FILE_SEEK `02 06 <pos:32>` first. <!-- A:STRM-027 -->
5. The sampler has no position register; the program must track how far the voice has read:
   - time-based: count time from the sample rate with a CIA timer or the frame counter and refill one full slice later than strictly needed; or
   - interrupt-based: two non-repeating voices (or voice pairs) in turn, each raising its end-of-sample interrupt (control bit 2, clear at `+$1F`); the handler refills the buffer that just ended and restarts it after the other. No position read-back needed. That the interrupt reaches the 6510 is read from the VHDL; not verified on hardware. <!-- A:SMP-015 -->
6. Budget: 16-bit stereo at divider 120 on the C64U (51,230 Hz) = 204.9 KB/s, about 3.1 slices of 64 KB per second. <!-- A:SMP-041 -->
   Each refill costs one UCI command (about 1.1 ms fixed, c64://ultimate/networking) plus the firmware's file read time. Not verified on hardware: the sustained USB and SD rate while the sampler plays, and whether the C64 is halted during LOAD_REU on firmware 3.15a and C64 Ultimate 1.2.1. <!-- A:STRM-028 -->
7. Files that fit in the free REU (16 MB minus other REU data) need no ring: load once at a scene change. <!-- A:STRM-029 -->

Network alternative: a host writes into the same ring with port 64 `FF07` frames (at most 65,532 data bytes per frame, so a 64 KB slice needs two; c64://ultimate/networking). The host paces the data; the program guards the race with a flag byte.

## Picture files for Upic

Buffer (c64://ultimate/upic): 384x256 pixels, 192 byte columns of 256 bytes, low nibble the even pixel, 49,152 bytes; palette 16 RGB entries (48 bytes).

- Prefer the public `.upic` v1.3 layout (c64://ultimate/upic: 256-byte header, palette at `$D0`, bitmap at `$100`). The bitmap starts on a page boundary: FILE_SEEK to `$100`, move the bitmap with one LOAD_REU into the REU or one READ_DATA into hidden columns, then read the 48 palette bytes separately.
- Slide show: concatenate fixed-size pictures on the host into one container file; picture k starts at `k x file size`, so no index table and every load is one command of known length. The container is a project convention, not a `.upic` feature. <!-- A:STRM-030 -->
- Apply the palette after the bitmap is in place, under a fade or a black frame: UCI `04 52` takes the whole palette (message length 50). A blocking write takes about 0.15 to 5 ms on an idle device, up to about 10 ms under a REST load of about 65-70 requests per second (c64://ultimate/upic); on exit send `04 54`.
- Older firmware answers `21,UNKNOWN COMMAND` to `04 51`-`04 54` (c64://ultimate/uci). Store with the picture a 16-entry map from palette index to nearest standard C64 colour and remap the nibbles once at load, so the picture still shows. Host-side design; not verified on hardware. <!-- A:STRM-031 -->

## Animation files

Access pattern: many small frames read in order, each covering a screen region. Keep animations in their own files, not in picture files.

- No format is defined yet (a converter and format are planned). Suggested layout: a frame table (offset, region rectangle in byte columns and rows, length), then frames padded to 256 bytes, the whole file padded to a multiple of 65,536 bytes. <!-- A:STRM-032 -->
- Budget (measured, c64://ultimate/upic): an REU-to-RAM fetch stalls the CPU at about 4.3 bytes per microsecond at 64 MHz, so a 12 KB region costs about 2.9 ms and must happen outside the displayed rows. One 256-byte column per frame ran 500 frames without glitches on the C64 Ultimate.
- Data rate = frame bytes x frame rate; check it against the refill budget above when audio streams at the same time.

## Scheduling one frame

One UCI command is in flight at a time; the same channel serves audio refill, picture load and palette change. <!-- A:STRM-033 -->

- Priority: audio refill, then palette, then picture.
- Push each command once, poll its status once per frame; never wait inside the displayed part of a Upic frame. <!-- A:STRM-034 -->
- REU DMA only in free time (c64://ultimate/reu); host REST memory reads glitch Upic frames (c64://ultimate/upic).
- For several queued steps keep a small state machine (c64://ultimate/upic, Game architecture on Upic).

## MOD player

The firmware MOD player (REU offset 0 plus the sampler, REST `runners:modplay`) is in c64://ultimate/hardware and c64://ultimate/reu, not in the recipes above.

## Not verified

| Claim | What would settle it |
|---|---|
| Stereo interleave: start offset of the right voice and pan pairing | play a known L,R buffer on U64 and capture it (`c64_sound` `capture_samples`) | <!-- A:SMP-018 -->
| End-of-sample interrupt reaches the 6510 and clears at `+$1F` | interrupt counter on U64 | <!-- A:SMP-015 -->
| Sustained USB and SD LOAD_REU rate while a 204.9 KB/s voice pair plays | ring recipe run on U64, measuring refill time | <!-- A:STRM-028 -->
| C64 halted during LOAD_REU on firmware 3.15a and C64 Ultimate 1.2.1 | cycle counter during LOAD_REU | <!-- A:STRM-028 -->
| Repeat-B equal to length with repeat off | single-voice test on U64 | <!-- A:SMP-019 -->
| Standard-colour fallback map for pictures | run a picture on firmware without `04 51` | <!-- A:STRM-031 -->
