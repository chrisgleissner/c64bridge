# Ultimate Converters: Data Layouts of convert_sample, convert_upic and convert_led

**Summary:** Three offline operations write the data files that Ultimate-only features read: `c64_sound` `convert_sample` (WAV to Ultimate Audio sampler PCM), `c64_graphics` `convert_upic` (image to Upic picture data) and `c64_graphics` `convert_led` (effect tables for the C64 Ultimate case light and keyboard). They need no backend and no device. Each writes into `outputDir`, refuses existing files unless `overwrite: true`, and gives the same bytes for the same input. Fixture programs that read the files are in `test/fixtures/gd2/ultimate/` (`sampler.asm`, `upic.asm`, `led.asm`); each holds the converter output verbatim.
**Read when:** a request converts audio or pictures for an Ultimate, or a program has to read these files.

Register and hardware facts come from c64://ultimate/hardware (sampler, LEDs), c64://ultimate/upic (picture buffer) and data/ultimate/streaming.md (sampler data format). Multi-SID layout is not part of this file: use `c64_config` `write_cfg` with `sids`.

## convert_sample

Arguments: `inputPath` (WAV), `outputDir`, `name`, `sampleRate` (target Hz, default 22007), `bits` (8 or 16, default 8), `channels` (`mono` or `stereo`, default `mono`), `reuOffset` (byte offset in the REU, default 0), `overwrite`.

Input: RIFF/WAVE with integer PCM (8 bit unsigned, 16, 24, 32 bit signed), IEEE float (32, 64 bit) or WAVE_FORMAT_EXTENSIBLE around those, 1 to 8 channels, at most 16 MiB. Other formats (ADPCM, MP3 in WAV) are refused.

Conversion:

1. Divider = round(6,250,000 / `rate`) - 1, which must be 0 to 65,535. The converter resamples to the nominal rate 6,250,000 / (divider + 1). Measured playback is up to 1.2 % below the nominal rate (c64://ultimate/hardware); the converter does not compensate.
2. Resampling is linear interpolation without a low-pass filter, so content above half the target rate can alias. A source whose rate equals the rounded nominal rate is copied without resampling.
3. Mono output mixes all source channels with equal weight. Stereo output uses source channels 1 and 2 (a mono source feeds both).
4. Samples are signed, no header. 8-bit: round(value x 128) limited to -128..127. 16-bit: little-endian, round(value x 32768) limited to -32768..32767. Stereo is interleaved sample by sample, left first. The interleave order and the pan pairing are not verified on hardware.

Files:

| File | Content |
|---|---|
| `<name>.pcm` | the PCM bytes, length = frames x channels x bytes per sample, at most 16,777,215 |
| `<name>.inc` | constants for one voice: `<name>_divider_hi/_lo`, `<name>_length_hi/_mid/_lo`, `<name>_start_top/_hi/_mid/_lo`, `<name>_control`, `<name>_bytes` |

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

Header of `<name>.upic`: `Upic1.3` at offset 0, `$AE` at 7, the width 384 as 16-bit little endian at 8, the height 256 at 10, the picture name as ASCII text from 12, zero padding, the 48-byte palette at `$D0`, the bitmap at `$100`. The sources used for c64://ultimate/upic fix only "Upic1.3", `$AE`, the palette at `$D0` and the bitmap at `$100`; the position of the size fields and the text is the choice of this converter. It has not been checked against a reference `.upic` reader. The size fields always say 384 x 256, because the bitmap is always a full picture.

The compact `<name>_bitmap` in the include differs from the `.bin`: it holds only the used columns, `<name>_columns` columns of `<name>_height` bytes one after the other, without the 256-byte stride. A pixel is then at `<name>_bitmap + (x >> 1) x <name>_height + y`. `upic.asm` reads pixels this way. The converter produces no renderer; the border-racing renderer needs turbo and cycle-exact code (c64://ultimate/upic) and belongs to the engine library.

## convert_led

Arguments: `outputDir`, `name`, `target` (`case` or `keyboard`), `effect` (`fixed`, `gradient`, `rainbow`, `chase`, `pulse`), `colors` (list of `#rrggbb`), `frames` (1 to 256, default 1), `overwrite`. The intensity byte in the include is always `$30`; a program may write another value.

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

Showing a frame (from c64://ultimate/hardware): the category's `LedStrip Mode` must be `Programmatic`; write `$11` to `$D037`; copy the frame bytes to the window; write the intensity to window + `$FE`; write any value to window + `$FF`, which latches the colours. The intensity `$30` is the value used in the measurement; the valid range of that byte was not established. The keyboard in `Programmatic` mode has a recorded hazard (the firmware stopped updating the keyboard LEDs until an Ultimate restart); games use `Fixed Color` or `Rainbow` for the keyboard.

## Not verified

| Claim | What would settle it |
|---|---|
| A converted sample plays with the expected spectrum on an Ultimate 64 | play `sampler.asm`, capture with `c64_sound` `capture_samples`, compare the spectrum |
| Stereo interleave order and pan pairing | play a known L,R buffer and capture it |
| The `.upic` header fields at offsets 8 to 11 and 12 | read a file with a reference `.upic` reader |
| LED table output on the case light and keyboard | run `led.asm` on a C64 Ultimate and look at the keys |
