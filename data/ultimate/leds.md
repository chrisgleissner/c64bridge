# Case Light and Keyboard LEDs of the C64 Ultimate

**Summary:** Register addresses and maps of the 71 keyboard LEDs and the 84 case LEDs, how a program writes them, and what the firmware modes show.
**Read when:** a program or a configuration shall set the lights of a C64U.

The single-LED facts in this document were checked manually, with camera stills and video of a C64U 1.2.1 on 2026-11-30; the public source contains neither the keyboard controller, `$D037` nor the `Keyboard Lighting` category. <!-- A:ULT-100 -->
Scope: statements marked (camera) and those without another source were observed by camera on C64U 1.2.1, 2026-11-30; `$D037` read-back, rates and `led-config` results: HIL, C64U 1.2.1, 2026-12-10. Settings change at once through `c64_config` and are lost at power-off unless saved. Left and right are as seen by the person typing. <!-- A:ULT-101 -->

| Group | Category | Window | LEDs | Bytes per LED |
|---|---|---|---|---|
| Keyboard | `Keyboard Lighting` | `$D300-$D3D4` | 71 (0-70), one per key and five under the space bar | green, red, blue | <!-- A:ULT-102 -->
| Case light | `LED Strip Settings` | `$D200-$D2FB` | 84 (0-83), three strips | red, green, blue | <!-- A:ULT-103 -->

## Writing LEDs

1. Set `LedStrip Mode` of the group to `Programmatic`. Groups in `Programmatic` are not animated. <!-- A:ULT-104 -->
2. Write `$11` to `$D037`: `$D200-$D3FF` switch from VIC mirrors to the LED controllers; a C64 reset clears it. The read-back switch was measured at `$D200-$D203` and `$D300-$D303` with `LedStrip Mode` = `Fixed Color` (case light) and `Rainbow` (keyboard), so it does not need step 1. <!-- A:ULT-105 -->
   Without this write the LED writes have no effect. <!-- A:ULT-181 -->
   `$D037` reads `$FF` before and after the write; a write of `$00` (also over REST) maps the VIC mirrors back (measured C64U 1.2.1; the reads behave the same on U64 `ea0ec543`). <!-- A:ULT-180 -->
3. LED n uses 3 bytes at window offset 3n (address column below). <!-- A:ULT-106 -->
4. Write the intensity to `$xxFE` (`$FF` was the brightest value written; the camera saturates from `$40`, `$00` is dark), then any value to `$xxFF`, which latches and shows the colours. Write it last. <!-- A:ULT-107 -->

The public LED-strip code of the U64 family has four control registers at the end of the window: `$xxFC` map enable (while 1, data writes fill a LED order map), `$xxFD` start offset (the strip shows the data rotated by it), `$xxFE` intensity (the firmware writes the 0-31 setting shifted left by 2, at most `$7C`) and `$xxFF` start. <!-- A:ULT-108 -->
Its `SID Music` mode leaves a non-zero start offset behind, so a program writes `$00` to `$xxFD` before the latch; on the C64U the steps above worked without it, and whether the C64U controller has the same registers is not verified. <!-- A:ULT-109 -->

Light the `A` key (LED 34) red, from a program and over REST (camera): <!-- A:ULT-110 -->

```asm
    lda #$11
    sta $d037
    lda #$00
    sta $d366      ; green
    sta $d368      ; blue
    lda #$ff
    sta $d367      ; red
    sta $d3fe      ; intensity
    sta $d3ff      ; show
```

`PUT /v1/machine:writemem?address=D037&data=11`, `...?address=D366&data=00ff00`, `...?address=D3FE&data=ff00`.

Measured from the host on C64U 1.2.1 (writes to RAM): a PUT took about 15 ms; a POST with a body took 195 to 205 ms regardless of size (6, 252 and 1000 bytes). Each request stalls the C64 CPU for the DMA. <!-- A:ULT-111 -->
Two PUT requests (6 bytes plus latch, as for one LED) ran 28 to 30 times per second; a 252-byte frame in 3 requests, 12 times per second (host-measured, as above). A 6502 loop at 1 MHz wrote 600 sequences of three colour bytes plus a latch byte to RAM in 14.9 ms (0.76 jiffy) (LED registers not written). <!-- A:ULT-112 -->
The colours stay until overwritten, also after the program ends or the C64 resets (camera). <!-- A:ULT-113 -->
UCI and the config API have no per-LED control and no LED read-back; after `$D037` = `$11`, `$D200-$D203` and `$D300-$D303` read `$FF` (measured C64U 1.2.1; the other bytes of the window were not read). <!-- A:ULT-114 -->

## Keyboard: LED to key (camera) <!-- A:ULT-115 -->

The wiring runs along the space bar from right to left (0-4), then through the rows from bottom to top, alternating in direction: 5-20 left to right, 21-36 right to left, 37-52 left to right, 53-69 right to left. Each row includes its function key (camera). <!-- A:ULT-116 -->

| LED | Address | Key |
|---|---|---|
| 0 | `$D300` | space bar, rightmost |
| 1 | `$D303` | space bar |
| 2 | `$D306` | space bar |
| 3 | `$D309` | space bar |
| 4 | `$D30C` | space bar, leftmost |
| 5 | `$D30F` | `C=` |
| 6 | `$D312` | `left SHIFT` |
| 7 | `$D315` | `Z` |
| 8 | `$D318` | `X` |
| 9 | `$D31B` | `C` |
| 10 | `$D31E` | `V` |
| 11 | `$D321` | `B` |
| 12 | `$D324` | `N` |
| 13 | `$D327` | `M` |
| 14 | `$D32A` | `,` |
| 15 | `$D32D` | `.` |
| 16 | `$D330` | `/` |
| 17 | `$D333` | `right SHIFT` |
| 18 | `$D336` | `CRSR down/up` |
| 19 | `$D339` | `CRSR right/left` |
| 20 | `$D33C` | `F7` |
| 21 | `$D33F` | `F5` |
| 22 | `$D342` | `RETURN` |
| 23 | `$D345` | `=` |
| 24 | `$D348` | `;` |
| 25 | `$D34B` | `:` |
| 26 | `$D34E` | `L` |
| 27 | `$D351` | `K` |
| 28 | `$D354` | `J` |
| 29 | `$D357` | `H` |
| 30 | `$D35A` | `G` |
| 31 | `$D35D` | `F` |
| 32 | `$D360` | `D` |
| 33 | `$D363` | `S` |
| 34 | `$D366` | `A` |
| 35 | `$D369` | SHIFT LOCK (no light observed) |
| 36 | `$D36C` | `RUN/STOP` |
| 37 | `$D36F` | `CTRL` |
| 38 | `$D372` | `Q` |
| 39 | `$D375` | `W` |
| 40 | `$D378` | `E` |
| 41 | `$D37B` | `R` |
| 42 | `$D37E` | `T` |
| 43 | `$D381` | `Y` |
| 44 | `$D384` | `U` |
| 45 | `$D387` | `I` |
| 46 | `$D38A` | `O` |
| 47 | `$D38D` | `P` |
| 48 | `$D390` | `@` |
| 49 | `$D393` | `*` |
| 50 | `$D396` | `↑ (up arrow)` |
| 51 | `$D399` | `RESTORE` |
| 52 | `$D39C` | `F3` |
| 53 | `$D39F` | `F1` |
| 54 | `$D3A2` | `INST/DEL` |
| 55 | `$D3A5` | `CLR/HOME` |
| 56 | `$D3A8` | `£` |
| 57 | `$D3AB` | `-` |
| 58 | `$D3AE` | `+` |
| 59 | `$D3B1` | `0` |
| 60 | `$D3B4` | `9` |
| 61 | `$D3B7` | `8` |
| 62 | `$D3BA` | `7` |
| 63 | `$D3BD` | `6` |
| 64 | `$D3C0` | `5` |
| 65 | `$D3C3` | `4` |
| 66 | `$D3C6` | `3` |
| 67 | `$D3C9` | `2` |
| 68 | `$D3CC` | `1` |
| 69 | `$D3CF` | `← (left arrow)` |
| 70 | `$D3D2` | no key: back of the case, above the gap between the key block and the function keys |

## Case light: LED to position (camera) <!-- A:ULT-117 -->

LEDs 0-29 run along the lower front edge and 30-59 along the upper front edge, both left to right (the lower strip also lights the table surface). LEDs 60-83 run left to right inside the case under the keys, from the left edge of the key block to its right end, short of the function keys; their light spreads over several keys. Columns of the two front strips are evenly spaced over the case width; the column given for 60-83 is its order, and that strip ends about four columns short of the right end (camera). <!-- A:ULT-118 -->

| Column (left to right) | Lower front edge | Upper front edge | Under the keys |
|---|---|---|---|
| 0 | 0 `$D200` | 30 `$D25A` | 60 `$D2B4` |
| 1 | 1 `$D203` | 31 `$D25D` | 61 `$D2B7` |
| 2 | 2 `$D206` | 32 `$D260` | 62 `$D2BA` |
| 3 | 3 `$D209` | 33 `$D263` | 63 `$D2BD` |
| 4 | 4 `$D20C` | 34 `$D266` | 64 `$D2C0` |
| 5 | 5 `$D20F` | 35 `$D269` | 65 `$D2C3` |
| 6 | 6 `$D212` | 36 `$D26C` | 66 `$D2C6` |
| 7 | 7 `$D215` | 37 `$D26F` | 67 `$D2C9` |
| 8 | 8 `$D218` | 38 `$D272` | 68 `$D2CC` |
| 9 | 9 `$D21B` | 39 `$D275` | 69 `$D2CF` |
| 10 | 10 `$D21E` | 40 `$D278` | 70 `$D2D2` |
| 11 | 11 `$D221` | 41 `$D27B` | 71 `$D2D5` |
| 12 | 12 `$D224` | 42 `$D27E` | 72 `$D2D8` |
| 13 | 13 `$D227` | 43 `$D281` | 73 `$D2DB` |
| 14 | 14 `$D22A` | 44 `$D284` | 74 `$D2DE` |
| 15 | 15 `$D22D` | 45 `$D287` | 75 `$D2E1` |
| 16 | 16 `$D230` | 46 `$D28A` | 76 `$D2E4` |
| 17 | 17 `$D233` | 47 `$D28D` | 77 `$D2E7` |
| 18 | 18 `$D236` | 48 `$D290` | 78 `$D2EA` |
| 19 | 19 `$D239` | 49 `$D293` | 79 `$D2ED` |
| 20 | 20 `$D23C` | 50 `$D296` | 80 `$D2F0` |
| 21 | 21 `$D23F` | 51 `$D299` | 81 `$D2F3` |
| 22 | 22 `$D242` | 52 `$D29C` | 82 `$D2F6` |
| 23 | 23 `$D245` | 53 `$D29F` | 83 `$D2F9` |
| 24 | 24 `$D248` | 54 `$D2A2` |  |
| 25 | 25 `$D24B` | 55 `$D2A5` |  |
| 26 | 26 `$D24E` | 56 `$D2A8` |  |
| 27 | 27 `$D251` | 57 `$D2AB` |  |
| 28 | 28 `$D254` | 58 `$D2AE` |  |
| 29 | 29 `$D257` | 59 `$D2B1` |  |

## What the firmware modes show

Items in both categories on the C64U 1.2.1: `LedStrip Mode` (`Off`, `Fixed Color`, `SID Music`, `Rainbow`, `Rainbow Sparkle`, `Sparkle` (case light only), `Default`, `Programmatic`), `LedStrip Pattern` (case: `SingleColor`, `Left to Right`, `Right to Left`, `Serpentine`, `Outward`; keyboard: `Single Color`, `Left to Right`, `Right to Left`, `Outward`, `Circular`), `Strip Intensity` 0-31, `Fixed Color` (25 hues `Red` to `White`), `Color tint`, `LedStrip SID Select`, `LedStrip Auto SID Mode`. <!-- A:ULT-119 -->
The public firmware for the U64 family has one category, `LED Strip Settings`, with the modes `Off`, `Fixed Color`, `SID Music`, `Rainbow` and `Programmatic` and the patterns `SingleColor`, `Left to Right` and `Right to Left`. <!-- A:ULT-120 -->
Observed on the case light by camera: <!-- A:ULT-121 -->

| Setting | Observation |
|---|---|
| `SID Music` | The envelopes of voices 1, 2 and 3 of the selected UltiSID drive red, green and blue. Waveform, pitch, filter and volume had no visible effect. A physical SID did not drive the lights. |
| `Auto SID Mode` `Enabled` | In `Fixed Color` and `Default`, a sounding voice on the selected UltiSID switches to the `SID Music` display, whether the SID player or another program plays; about 4 s of silence returns to the set mode. `Off` stays off. With the tune on a physical SID nothing changes. |
| `Default` | A static amber, independent of `Fixed Color`. |
| `Sparkle`, `Rainbow Sparkle` | Amber, or a rainbow, with brief bright spots. |
| Patterns | A new colour enters at the left, the right or the centre and takes about 1 s to travel. |

Keyboard hazard (one C64U, firmware 1.2.1): after a session with the keyboard in `Programmatic`, the firmware stopped updating the keyboard LEDs; mode, pattern, colour and intensity changes, a C64 reset and clearing `$D037` had no effect, while direct register writes still worked. Mode changes also had no effect after the machine had been without power for 60 s. What ends this state is not known. <!-- A:ULT-122 -->
Games use `Fixed Color` or `Rainbow` for the keyboard, and set their own colours only if the program keeps control until the user restores the lighting (based on the camera observation). <!-- A:ULT-123 -->

## Not verified

| Claim | What would settle it |
|---|---|
| Elite II and MK1 `Programmatic` LED mapping and byte layout in `$D200-$D2FF` | camera test as in this document on an Elite II and an MK1 | <!-- A:ULT-011 -->
| What ends the keyboard LED hazard (camera, C64U 1.2.1) | C64U: on a unit whose keyboard follows `Fixed Color`, reproduce the hazard and try longer power removal | <!-- A:ULT-122 -->
| `$D2xx`/`$D3xx` behaviour of `Rainbow`, `SID Music` and the sparkle modes on the keyboard (not verified) | camera test on a unit whose keyboard follows the firmware modes | <!-- A:ULT-130 -->
