# Ultimate Converters: Data Layouts of convert_sample, convert_upic and convert_led

**Summary:** Three offline operations (no backend, no device) write data files for Ultimate-only features: `c64_sound` `convert_sample` (WAV to Ultimate Audio sampler PCM), `c64_graphics` `convert_upic` (image to Upic picture data), `c64_graphics` `convert_led` (effect tables for the C64 Ultimate case light and keyboard). Each writes into `outputDir`, refuses existing files unless `overwrite: true`, and gives the same bytes for the same input. Fixture programs `sampler.asm`, `upic.asm`, `led.asm` in `test/fixtures/gd2/ultimate/` read the files; each holds the converter output verbatim. <!-- A:ULT-131 -->
**Read when:** a request converts audio or pictures for an Ultimate, or a program has to read these files.

Register facts: c64://ultimate/hardware (sampler, LEDs), c64://ultimate/upic (picture buffer), data/ultimate/streaming.md (sampler data format). Multi-SID layout is not converted: use `c64_config` `write_cfg` with `sids`.

## convert_sample

Arguments: `inputPath` (WAV), `outputDir`, `name`, `sampleRate` (target Hz, default 22007), `bits` (8 or 16, default 8), `channels` (`mono` or `stereo`, default `mono`), `reuOffset` (byte offset in the REU, default 0), `platform` (`u64` or `c64u`, default `u64`), `overwrite`. <!-- A:SMP-045 -->

Input: RIFF/WAVE, integer PCM (8 bit unsigned; 16, 24, 32 bit signed), IEEE float (32, 64 bit) or WAVE_FORMAT_EXTENSIBLE around those; 1 to 8 channels; at most 16 MiB. Refused: other formats (ADPCM, MP3 in WAV) and any file with a NaN or Infinity sample. A data chunk claiming more bytes than the file holds is converted as far as present, with a warning; data size `$FFFFFFFF` (unknown length) gives no warning. <!-- A:SMP-046 -->

Conversion:

1. Divider. Sampler period = divider + 1 + f x k ticks of 6.25 MHz (f = 1 for 8-bit, 2 for 16-bit; k = fetch step of the target, c64://ultimate/hardware, sampler), so playback rate = 6,250,000 / (divider + 1 + f x k). <!-- A:SMP-025 -->
   The converter picks divider = round(6,250,000 / `sampleRate` - 1 - f x k), which must be 0 to 65,535, and reports the resulting rate as `expectedRate`. <!-- A:SMP-043 -->
   `platform: "u64"`: k = 3/4 (period divider + 1.75 for 8-bit, + 2.5 for 16-bit). `platform: "c64u"`: k = 1/2 (divider + 1.5, + 2). Both measured (U64 Elite build `ea0ec543`, reports 3.15a, and C64U 1.2.1, 2026-12-03; C64U also issue 265). <!-- A:SMP-044 -->
   Ultimate 64 Elite II has k = 1/2 by its source clock, so `platform: "c64u"` fits it (not verified on hardware). The U2 family is not a converter platform. <!-- A:SMP-028 -->
2. Resampling: linear interpolation, no low-pass filter (content above half the target rate can alias), to the expected rate so the pitch is right on the platform. A source whose rate equals the rounded expected rate is copied unresampled. <!-- A:SMP-047 -->
3. Mono mixes all source channels equally. Stereo uses source channels 1 and 2 (a mono source feeds both). <!-- A:SMP-048 -->
4. Signed samples, no header. 8-bit: round(value x 128) limited to -128..127. 16-bit little-endian: round(value x 32768) limited to -32768..32767. Stereo interleaved sample by sample, left first. Only a value beyond full scale counts as clipping. <!-- A:SMP-049 -->
5. Stereo needs two voices: a voice fetches one sample per period and, with the interleave bit set, skips the other channel's bytes (position + 2 for 8-bit, + 4 for 16-bit), so one voice plays one channel. <!-- A:SMP-018 -->
   Use the interleaved buffer with two voices, same divider, length = whole buffer, interleave set: voice A at the base address, pan `$0` (left); voice B at base + one sample (1 byte for 8-bit, 2 for 16-bit), pan `$F` (right). Write both register sets, then both control bytes back to back (`sampler.asm`). <!-- A:SMP-050 -->
   To loop, write repeat-A 0 and repeat-B = length and set repeat; with repeat-B 0 the voice plays once and stops (measured, C64U 1.2.1). <!-- A:SMP-059 -->

Files:

| File | Content |
|---|---|
| `<name>.pcm` | PCM bytes, length = frames x channels x bytes per sample, at most 16,777,215 | <!-- A:SMP-051 -->
| `<name>.inc` | mono: `<name>_divider_hi/_lo`, `<name>_length_hi/_mid/_lo`, `<name>_start_top/_hi/_mid/_lo`, `<name>_control`, `<name>_bytes`. Stereo: the same with `<name>_a_start_*` and `<name>_b_start_*` in place of `<name>_start_*`, plus `<name>_pan_l` (`$00`) and `<name>_pan_r` (`$0F`) | <!-- A:SMP-052 -->

Result: `divider`, `expectedRate`, `platform`, `startAddress` (`startAddressB` for stereo), `verifiedOnHardware: false`. `rate` (integer) and `expectedRate` (0.1 Hz) are the platform-compensated playback rate of the divider, not the requested `sampleRate`; `expectedRate` is the rate the audio was resampled to. <!-- A:SMP-053 -->

Registers (voice n at `$DF20 + 32 n`, c64://ultimate/hardware): divider to `+$0E` (high), `+$0F` (low); start address to `+$04` (bits 25-24), `+$05`, `+$06`, `+$07`; length to `+$09`, `+$0A`, `+$0B`; control byte to `+$00` last. <!-- A:SMP-005 -->
Start address = `$1000000 + reuOffset` (REU memory begins at `$1000000` in sampler address space). <!-- A:SMP-024 -->
Control byte: bit 0 enable, bits 5-4 `00` 8-bit or `01` 16-bit, bit 6 interleave (stereo). The converter sets enable, format and interleave; a program adds bit 1 (repeat) or bit 2 (IRQ at end). <!-- A:SMP-054 -->
The PCM must be in the REU at `reuOffset` before the voice starts (UCI LOAD_REU from a file, or an REC transfer as in `sampler.asm`). <!-- A:SMP-055 -->

## convert_upic

Arguments: `inputPath` (PNG, GIF, BMP, JPEG), `outputDir`, `name`, `padColor` (colour index 0 to 15 for padding and transparent pixels, default 0), `overwrite`. <!-- A:ULT-132 -->

Image at most 384 x 256 pixels: larger is refused, smaller is placed top left and padded with `padColor`. Colours map to the nearest of the 16 VIC colours, as in the other image converters. The written palette is the converter's VIC colour table (16 RGB triplets); a program may replace it at run time (UCI `04 52`). <!-- A:ULT-133 -->

Layout (c64://ultimate/upic): 192 byte columns of 256 bytes, 49,152 bytes in total. Byte column c is at offset c x 256, row y at offset y within the column. Pixel x = 2c is the low nibble, x = 2c + 1 the high nibble. <!-- A:ULT-134 -->

Files:

| File | Content |
|---|---|
| `<name>.upic` | 256-byte header, then the 49,152-byte bitmap at `$100` | <!-- A:ULT-135 -->
| `<name>.bin` | the bare 49,152-byte bitmap |
| `<name>.pal` | 48 bytes: 16 RGB triplets, 8 bits per channel |
| `<name>.inc` | `<name>_width`, `<name>_height`, `<name>_columns`, `<name>_palette` and, when the used part is at most 8,192 bytes, `<name>_bitmap` |
| `<name>.png` | preview of the whole picture |

Header of `<name>.upic` (Upic v1.3, layout of the public Upic manual and Upic library; not checked against the Upic viewer): `Upic1.3` and `$AE` at 0; 16-bit little-endian width 384, height 256, colour count 16, bitmap size 49,152 at `$08`, `$0A`, `$0C`, `$0E` (always 384 x 256: the bitmap is always a full picture); option bytes at `$10`-`$15` (show text, slideshow delay, SPACE action, `<-` flag, sound, UI colours), written as zero; `$16`-`$17` reserved, zero; 24-byte time stamp at `$18`, zero; 160 bytes of text at `$30`, four lines of 40 ASCII characters, space-filled, picture name in line 1; 48-byte palette at `$D0`; bitmap at `$100`. The result carries `verifiedOnHardware: false`. <!-- A:ULT-136 -->

The compact `<name>_bitmap` in the include differs from the `.bin`: only the used columns, `<name>_columns` columns of `<name>_height` bytes back to back, no 256-byte stride. Pixel address: `<name>_bitmap + (x >> 1) x <name>_height + y` (`upic.asm`). No renderer is produced; the border-racing renderer (turbo, cycle-exact code, c64://ultimate/upic) belongs to the engine library. <!-- A:ULT-137 -->

## convert_led

Arguments: `outputDir`, `name`, `target` (`case` or `keyboard`), `effect` (`fixed`, `gradient`, `rainbow`, `chase`, `pulse`), `colors` (list of `#rrggbb`), `frames` (1 to 256, default 1; `pulse` needs 2 or more), `overwrite`. The include's intensity byte is always `$30` (12); a program may write another value. <!-- A:ULT-138 -->

**Not verified on hardware.** The register path (c64://ultimate/hardware, "Case light and keyboard LEDs") was checked manually on a C64 Ultimate with camera stills; this converter and `led.asm` were not run on a device. The result carries `verifiedOnHardware: false`. <!-- A:ULT-139 -->

| Target | LEDs | Window | Byte order of one LED |
|---|---|---|---|
| `case` | 84 | `$D200` | R, G, B (camera, C64U 1.2.1, 2026-11-30) | <!-- A:ULT-103 -->
| `keyboard` | 71 | `$D300` | G, R, B (camera, C64U 1.2.1, 2026-11-30) | <!-- A:ULT-102 -->

Effects (integer arithmetic, deterministic): <!-- A:ULT-140 -->

- `fixed`: every LED has `colors[0]`.
- `gradient`: colours spread evenly along the LEDs by linear interpolation; over several frames it moves by `leds x frame / frames` LEDs.
- `rainbow`: hue on a 1,536-step wheel at full saturation and value, LED 0 of frame 0 red; `colors` ignored.
- `chase`: LED `floor(leds x frame / frames)` has `colors[0]`, the others `colors[1]` or black.
- `pulse`: all LEDs show `colors[0]` scaled by a triangle over the frames, dark at frame 0, brightest at the middle frame.

Files:

| File | Content |
|---|---|
| `<name>.bin` | `frames` records of `leds x 3` bytes (252 `case`, 213 `keyboard`); LED n at offset 3n, byte order above | <!-- A:ULT-141 -->
| `<name>.inc` | `<name>_window`, `<name>_leds`, `<name>_frames`, `<name>_frame_bytes`, `<name>_intensity`, `<name>_data` | <!-- A:ULT-142 -->

Showing a frame (c64://ultimate/hardware): category `LedStrip Mode` must be `Programmatic`; write `$11` to `$D037`; copy the frame bytes to the window; intensity to window + `$FE`; 0 to the start-offset register window + `$FD`; any value to window + `$FF`, which latches the colours. <!-- A:ULT-143 -->
The `$FD` write follows the public U64 LED-strip code (start offset rotates the strip); the C64U steps worked without it (c64://ultimate/hardware). <!-- A:ULT-109 -->
Public firmware writes the 0-31 `Strip Intensity` value shifted left by 2, at most `$7C` (`$30` = 12); on the C64U a program may write up to `$FF`. <!-- A:ULT-108 -->
Hazard, keyboard in `Programmatic` mode: on one C64U, firmware 1.2.1, the firmware stopped updating the keyboard LEDs, and neither a C64 reset nor 60 s without power ended it; games use `Fixed Color` or `Rainbow` for the keyboard (camera, C64U 1.2.1, 2026-11-30). <!-- A:ULT-122 -->

- `sampler.asm` played on a C64U 1.2.1 and a U64 `ea0ec543`: the 64 frames hold 2.5 periods of a sine, so the loop has lines at 2 and 3 times rate/64; the right channel's amplitude relative to the left and its phase against the left equal those of the buffer. <!-- A:SMP-056 A:SMP-057 -->

## Not verified

| Claim | What would settle it |
|---|---|
| LED table output on the case light and keyboard | run `led.asm` on a C64 Ultimate and look at the keys | <!-- A:ULT-139 -->
