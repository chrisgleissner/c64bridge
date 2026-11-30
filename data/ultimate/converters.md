# Ultimate Converters: Data Layouts of convert_sample, convert_upic and convert_led

**Summary:** Three offline operations write the data files that Ultimate-only features read: `c64_sound` `convert_sample` (WAV to Ultimate Audio sampler PCM), `c64_graphics` `convert_upic` (image to Upic picture data) and `c64_graphics` `convert_led` (effect tables for the C64 Ultimate case light and keyboard). They need no backend and no device. Each writes into `outputDir`, refuses existing files unless `overwrite: true`, and gives the same bytes for the same input. Fixture programs that read the files are in `test/fixtures/gd2/ultimate/` (`sampler.asm`, `upic.asm`, `led.asm`); each holds the converter output verbatim.
**Read when:** a request converts audio or pictures for an Ultimate, or a program has to read these files.

Register and hardware facts come from c64://ultimate/hardware (sampler, LEDs), c64://ultimate/upic (picture buffer) and data/ultimate/streaming.md (sampler data format). Multi-SID layout is not part of this file: use `c64_config` `write_cfg` with `sids`.

## convert_sample

Arguments: `inputPath` (WAV), `outputDir`, `name`, `sampleRate` (target Hz, default 22007), `bits` (8 or 16, default 8), `channels` (`mono` or `stereo`, default `mono`), `reuOffset` (byte offset in the REU, default 0), `platform` (`u64` or `c64u`, default `u64`), `overwrite`.

Input: RIFF/WAVE with integer PCM (8 bit unsigned, 16, 24, 32 bit signed), IEEE float (32, 64 bit) or WAVE_FORMAT_EXTENSIBLE around those, 1 to 8 channels, at most 16 MiB. Other formats (ADPCM, MP3 in WAV) are refused, as is a file with a NaN or Infinity sample. A data chunk that claims more bytes than the file holds is converted as far as present, with a warning; a data size of `$FFFFFFFF` means unknown length and gives no warning.

Conversion:

1. Divider. The sampler spends (divider + 1) prescaled ticks per sample, plus one unprescaled fetch tick for 8-bit data or two for 16-bit data (`fpga/io/sampler/vhdl_source/sampler2.vhd`). Expressed in divider ticks of 6.25 MHz the period is divider + 1 + fetch ticks x prescale, so the playback rate is 6,250,000 / (divider + 1 + fetch ticks x prescale). The converter picks divider = round(6,250,000 / `sampleRate` - 1 - fetch ticks x prescale), which must be 0 to 65,535, and reports the expected rate for that divider as `expectedRate`. Prescale is 3/4 on the U64, which gives divider + 1.75 ticks for 8-bit data: divider 283 plays at 21,949 Hz, the value measured in c64://ultimate/hardware. Prescale is 1/2 on the C64U (`platform: "c64u"`); that value is not verified on hardware, and the result carries a warning. The formula is verified at one point only, divider 283 (8-bit, U64). At other dividers the measurements in c64://ultimate/hardware are up to about 0.7 % below it (divider 567: 10,909 Hz measured against 10,989 Hz from the formula; divider 141: 43,517 Hz against 43,783 Hz).
2. Resampling is linear interpolation without a low-pass filter, so content above half the target rate can alias. The converter resamples to the expected rate, so the pitch is right on the platform. A source whose rate equals the rounded expected rate is copied without resampling.
3. Mono output mixes all source channels with equal weight. Stereo output uses source channels 1 and 2 (a mono source feeds both).
4. Samples are signed, no header. 8-bit: round(value x 128) limited to -128..127. 16-bit: little-endian, round(value x 32768) limited to -32768..32767. Stereo is interleaved sample by sample, left first. Only a value beyond full scale counts as clipping.
5. Stereo needs two voices. A voice fetches one sample per period; with the interleave bit set it skips the other channel's bytes (position + 2 for 8-bit, + 4 for 16-bit). One voice therefore plays one channel. Keep the interleaved buffer and use two voices with the same divider, the length of the whole buffer and interleave set: voice A starts at the base address with pan `$0` (left), voice B at the base plus one sample (1 byte for 8-bit, 2 for 16-bit) with pan `$F` (right). Write both register sets, then both control bytes back to back. `sampler.asm` does this.

Files:

| File | Content |
|---|---|
| `<name>.pcm` | the PCM bytes, length = frames x channels x bytes per sample, at most 16,777,215 |
| `<name>.inc` | mono: `<name>_divider_hi/_lo`, `<name>_length_hi/_mid/_lo`, `<name>_start_top/_hi/_mid/_lo`, `<name>_control`, `<name>_bytes`. Stereo: the same with `<name>_a_start_*` and `<name>_b_start_*` in place of `<name>_start_*`, plus `<name>_pan_l` (`$00`) and `<name>_pan_r` (`$0F`) |

The result carries `divider`, `expectedRate`, `platform`, `startAddress` (and `startAddressB` for stereo) and `verifiedOnHardware: false`. `rate` (integer) and `expectedRate` (0.1 Hz) are the platform-compensated expected playback rate of the divider, not the requested `sampleRate`; `expectedRate` is the rate the audio was resampled to.

Register use (voice n at `$DF20 + 32 n`, c64://ultimate/hardware): write the divider to `+$0E` (high) and `+$0F` (low), the start address to `+$04` (bits 25-24), `+$05`, `+$06`, `+$07`, the length to `+$09`, `+$0A`, `+$0B`, then the control byte to `+$00` last. The start address is `$1000000 + reuOffset` because REU memory begins at `$1000000` in sampler address space. Control byte: bit 0 enable, bits 5-4 `00` for 8-bit or `01` for 16-bit data, bit 6 interleave (stereo). The converter sets enable, the format bits and interleave; a program adds bit 1 (repeat) or bit 2 (IRQ at end) as needed. The PCM bytes must be in the REU at `reuOffset` before the voice starts (UCI LOAD_REU from a file, or an REC transfer as in `sampler.asm`).

## convert_upic

Arguments: `inputPath` (PNG, GIF, BMP, JPEG), `outputDir`, `name`, `padColor` (colour index 0 to 15 for padding and transparent pixels, default 0), `overwrite`.

The image is at most 384 x 256 pixels; a larger image is refused, a smaller one is placed at the top left and padded with `padColor`. Colours are mapped to the nearest of the 16 VIC colours, as for the other image converters. The palette written is the VIC colour table of the converter (16 RGB triplets); a program may replace it at run time (UCI `04 52`).

Layout (c64://ultimate/upic): 384 x 256 pixels = 192 byte columns of 256 bytes. Byte column c is at offset c x 256; row y is at offset y within the column. Pixel x = 2c is the low nibble, pixel x = 2c + 1 the high nibble. Total 49,152 bytes.

Files:

| File | Content |
|---|---|
| `<name>.upic` | 256-byte header, then the 49,152-byte bitmap at `$100` |
| `<name>.bin` | the bare 49,152-byte bitmap |
| `<name>.pal` | 48 bytes: 16 RGB triplets, 8 bits per channel |
| `<name>.inc` | `<name>_width`, `<name>_height`, `<name>_columns`, `<name>_palette` and, when the used part is at most 8,192 bytes, `<name>_bitmap` |
| `<name>.png` | preview of the whole picture |

Header of `<name>.upic` (Upic v1.3; the layout follows the public Upic manual and the Upic library of the 1541ultimate ecosystem): `Upic1.3` and `$AE` at 0; 16-bit little-endian width 384, height 256, colour count 16 and bitmap size 49,152 at `$08`, `$0A`, `$0C`, `$0E`; option bytes at `$10` to `$15` (show text, slideshow delay, SPACE action, `<-` flag, sound, UI colours), all written as zero; `$16` to `$17` reserved, zero; a 24-byte time stamp at `$18`, written as zero; 160 bytes of text at `$30` as four lines of 40 ASCII characters, space-filled, with the picture name in line 1; the 48-byte palette at `$D0`; the bitmap at `$100`. The size fields always say 384 x 256, because the bitmap is always a full picture. The result carries `verifiedOnHardware: false`.

The compact `<name>_bitmap` in the include differs from the `.bin`: it holds only the used columns, `<name>_columns` columns of `<name>_height` bytes one after the other, without the 256-byte stride. A pixel is then at `<name>_bitmap + (x >> 1) x <name>_height + y`. `upic.asm` reads pixels this way. The converter produces no renderer; the border-racing renderer needs turbo and cycle-exact code (c64://ultimate/upic) and belongs to the engine library.

## convert_led

Arguments: `outputDir`, `name`, `target` (`case` or `keyboard`), `effect` (`fixed`, `gradient`, `rainbow`, `chase`, `pulse`), `colors` (list of `#rrggbb`), `frames` (1 to 256, default 1; `pulse` needs 2 or more), `overwrite`. The intensity byte in the include is always `$30` (12); a program may write another value.

**Not verified on hardware.** The register path comes from c64://ultimate/hardware ("Case light and keyboard LEDs"), which was measured on a C64 Ultimate with camera stills. This converter and `led.asm` were not run on a device. The result of the operation carries `verifiedOnHardware: false`.

| Target | LEDs | Window | Byte order of one LED |
|---|---|---|---|
| `case` | 84 | `$D200` | R, G, B |
| `keyboard` | 71 | `$D300` | G, R, B |

Effects (integer arithmetic, deterministic):

- `fixed`: every LED has `colors[0]`.
- `gradient`: colours spread evenly along the LEDs by linear interpolation; over several frames the gradient moves by `leds x frame / frames` LEDs.
- `rainbow`: hue around a 1,536-step wheel at full saturation and value, LED 0 of frame 0 is red; `colors` is ignored.
- `chase`: LED `floor(leds x frame / frames)` has `colors[0]`, all others `colors[1]` or black.
- `pulse`: all LEDs show `colors[0]` scaled by a triangle over the frames, dark at frame 0, brightest at the middle frame.

Files:

| File | Content |
|---|---|
| `<name>.bin` | `frames` records of `leds x 3` bytes (252 for `case`, 213 for `keyboard`); LED n at offset 3n in the byte order above |
| `<name>.inc` | `<name>_window`, `<name>_leds`, `<name>_frames`, `<name>_frame_bytes`, `<name>_intensity`, `<name>_data` |

Showing a frame (from c64://ultimate/hardware): the category's `LedStrip Mode` must be `Programmatic`; write `$11` to `$D037`; copy the frame bytes to the window; write the intensity to window + `$FE`; write 0 to the start-offset register window + `$FD` (the firmware always writes `$FD` before `$FF`, `software/u64/led_strip.h`); write any value to window + `$FF`, which latches the colours. The intensity byte is the 0 to 31 configuration value shifted left by 2, at most `$7C`; `$30` is 12. The keyboard in `Programmatic` mode has a recorded hazard (the firmware stopped updating the keyboard LEDs until an Ultimate restart); games use `Fixed Color` or `Rainbow` for the keyboard.

## Not verified

| Claim | What would settle it |
|---|---|
| A converted sample plays with the expected spectrum on an Ultimate 64 | play `sampler.asm`, capture with `c64_sound` `capture_samples`, compare the spectrum |
| Two-voice stereo: left and right in the right channels, voices in step | play a known L,R buffer with `sampler.asm` and capture it |
| The C64U prescale (1/2) in the divider formula | measure the playback rate at several dividers on a C64U |
| LED table output on the case light and keyboard | run `led.asm` on a C64 Ultimate and look at the keys |
