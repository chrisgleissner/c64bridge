# Ultimate Devices: Multi-SID Control for Games

**Summary:** A C64 Ultimate (C64U) and the Ultimate 64 family have two UltiSIDs (FPGA SIDs) that split into up to 8 SIDs, plus two SID sockets. A game places them with a `.cfg` and UCI `LOAD_CONFIG`, writes only to mapped windows and verifies each with ENV3. <!-- A:MSID-006 -->
**Limit:** the commonly quoted 8 SIDs / 24 voices (official MultiSID guide, 1541u-documentation.readthedocs.io/en/latest/config/multi_sid.html) counts the two UltiSIDs split 1/4 only, and is the limit with empty sockets. <!-- A:MSID-007 -->
The firmware configures four independent decoders (UltiSID 1, UltiSID 2, Socket 1, Socket 2; base, mask and split per decoder, `software/u64/u64_config.cc:1236-1260`), so a real SID or replacement in each socket adds one SID each: 10 / 30 (device: ENV3 identity matrix over all ten windows, two ARMSID). <!-- A:MSID-008 -->
Dual-SID chips with `Ext DualSID Range Split` would address 12 / 36 by the address arithmetic of the firmware; not verified on hardware. <!-- A:MSID-009 -->
**Read when:** a modern C64U/Ultimate game uses more than one SID, sets SID addresses or stereo at run time, or must work with empty sockets, one or two real SIDs or SID replacements (ARMSID, ARM2SID, FPGASID, SwinSID); not on a stock C64 or in VICE.

Marks: "device" = measured on a C64 Ultimate, firmware 1.2.1, PAL, 2026-11-13 unless dated otherwise; "source" = GideonZ/1541ultimate master 8094c1661 (2026-12-03; `software/u64/u64_config.cc`, `software/io/command_interface/control_target.cc`). The SID address decoder in the U64-family FPGA is not public, so how the hardware treats an address is a measurement of the named device.

## Owner configurations and settings

All use `Auto Address Mirroring=Disabled`. Counts: SIDs / voices.

| Owner | SIDs | Settings (store `SID Addressing`) |
|---|---|---|
| UltiSIDs only | 8 / 24 | `UltiSID Range Split=1/4 (A7,A8)`, `UltiSID 1 Address=$D400`, `UltiSID 2 Address=$D420`, both sockets `Unmapped` | <!-- A:MSID-010 -->
| plus one socket SID | 9 / 27 | add `SID Socket 1 Address=$D440` | <!-- A:MSID-011 -->
| plus two socket SIDs | 10 / 30 | add `SID Socket 2 Address=$D460` (device: verified with two ARMSID) | <!-- A:MSID-012 -->
| dual-SID chips in sockets | 12 / 36 | as above plus `Ext DualSID Range Split=A9`; second SIDs at `$D640`, `$D660` (source arithmetic; not verified) | <!-- A:MSID-009 -->

Windows (32 bytes each, registers `$00-$1C`): UltiSID 1 parts `$D400, $D480, $D500, $D580`; UltiSID 2 parts `$D420, $D4A0, $D520, $D5A0`; Socket 1 `$D440`; Socket 2 `$D460`. <!-- A:MSID-013 -->
The default is all four decoders at `$D400` with mirroring on (`u64_config.cc:417-424`), so every chip hears every write. <!-- A:MSID-014 -->

## Address rules

- Four decoders (Socket 1, Socket 2, UltiSID 1, UltiSID 2), each a 32-byte window. Legal addresses: `Unmapped`, `$D400`-`$D7E0` and `$DE00`-`$DFE0` in steps of `$20` (49 labels, `u64_config.cc:221-229`). Keep SIDs out of `$DE00-$DFFF` (REU, UCI). <!-- A:MSID-015 -->
- `UltiSID Range Split` (shared by both UltiSIDs): `Off`, `1/2 (A5)`, `1/2 (A6)`, `1/2 (A7)`, `1/2 (A8)`, `1/4 (A5,A6)`, `1/4 (A5,A8)`, `1/4 (A7,A8)`. The split bits are cleared from the base, then every combination is a part. With UltiSID 1 `$D400` and 2 `$D420`: A6 gives `$D400,$D440`/`$D420,$D460`; A7 `$D400,$D480`/`$D420,$D4A0`; A8 `$D400,$D500`/`$D420,$D520`; (A7,A8) all eight (`u64_config.cc:269,1254-1260`). Splits that contain A5 make UltiSID 2 overlap UltiSID 1 at these addresses: do not use. <!-- A:MSID-016 -->
- `Ext DualSID Range Split` (sockets): `Off`, `A5` to `A9`; the bit is removed from both socket decoders and drives the chip's address-select line (`u64_config.cc:268,1248-1249`). A9 is the only choice that keeps the 10-SID map free of overlaps (address arithmetic). <!-- A:MSID-017 -->
- Two decoders at one address both receive the write (no priority) (device). <!-- A:MSID-018 -->
- `Auto Address Mirroring`: after the split bits are removed, an address bit A5-A9 becomes "don't care" if all decoders mapped in `$D400-$D7FF` agree on it, so the map repeats; decoders in `$DE00-$DFFF` are not counted (`u64_config.cc:2489-2545`). <!-- A:MSID-019 -->
  The 10-SID map repeats at plus `$200`; with both sockets `Unmapped` it repeats at plus `$40` and `$200`. `Disabled` leaves exactly the listed windows (device). <!-- A:MSID-020 -->
- On an Ultimate 64 access only mapped windows: do not probe candidate addresses in `$D400-$D7FF`, and do not REST `readmem` the whole I/O area while a split map is active. The reason is a maintainer report for an Ultimate 64 Elite with firmware 3.15 (an undecoded access stalled the 6510 until reset, and a REST/DMA access hung the Ultimate); no data of that report was kept, and it is not verified: neither effect occurred on an Ultimate 64 Elite at build `ea0ec543` or a C64 Ultimate 1.2.1 (below), which are other builds than 3.15. <!-- A:MSID-030 -->
- On a C64 Ultimate with firmware 1.2.1 neither effect occurred (RunStopRestored, 2026-12-01, issue 266): in the layouts `UltiSID Range Split=Off` and `1/4 (A7,A8)` (UltiSID 1 `$D400`, UltiSID 2 `$D420`, sockets `Unmapped`, mirroring off), a 6510 program at 1 MHz read and wrote `$D440 $D4C0 $D500 $D600 $D6E0 $D700 $D7E0 $D7FF` and finished; REST `readmem`/`writemem` at `$D600` answered 200; three REST reads of the whole `$D400-$D7FF` (1,024 bytes) returned data, and the jiffy clock kept counting. Undecoded reads returned open-bus values such as `$B0`. Reproduced on a C64 Ultimate 1.2.1 on 2026-12-03 with the same two layouts (HIL case `sid-undecoded-d400`): the program finished all 16 accesses in both layouts, REST `readmem` and `writemem` at `$D600` answered 200 and `/v1/info` answered after each, the three whole-area reads returned 1,024 bytes each, a 4-byte `writemem` at `$D700` answered 200, and the jiffy clock advanced by 68 during layout B. Undecoded reads returned `$00`, `$0D` or `$FF`. Not tested with socket SIDs mapped (the two fitted ARMSIDs were `Unmapped`) or on other C64U firmware. <!-- A:MSID-031 -->
- On an Ultimate 64 Elite at build `ea0ec543` (1541ultimate master of 2026-11-09, which reports `firmware_version` 3.15a) neither effect occurred either (HIL case `sid-undecoded-d400`, 2026-12-04, the same two layouts with both sockets `Unmapped`): the program finished all 16 accesses in both layouts, REST `readmem` and `writemem` at `$D600` answered 200 and `/v1/info` answered after each, the three whole-area reads returned 1,024 bytes each, a 4-byte `writemem` at `$D700` answered 200, and the jiffy clock advanced by 65 during layout B. Undecoded reads returned `$00` or `$FF`. The maintainer report (above) names firmware 3.15, a different build. <!-- A:MSID-050 -->
- The firmware writes `$D41F`, `$D43F` and `$D51F` when the C64 returns from the menu (`restore_io`, `software/io/c64/c64.cc:1404-1406`, `c64.h:178-180`): keep `$D400`, `$D420` and `$D500` decoded (the 10-SID map does). <!-- A:MSID-021 -->

## Recipe: 3 independent SIDs, sockets empty, SID 2 hard right

1. Host or install time: UCI enabled (`C64 and Cartridge Settings / Command Interface=Enabled`). <!-- A:UCI-009 -->
2. Write this `.cfg` (to `/Temp/g.cfg` via DOS target, or ship it) and send `04 50 /Temp/g.cfg` (LOAD_CONFIG below):
   `[SID Addressing]` `Auto Address Mirroring=Disabled`, `UltiSID Range Split=1/4 (A7,A8)`, `UltiSID 1 Address=$D400`, `UltiSID 2 Address=$D420`, `SID Socket 1 Address=Unmapped`, `SID Socket 2 Address=Unmapped`, `Ext DualSID Range Split=Off`; `[Audio Mixer]` `Pan UltiSID 1=Left 5`, `Pan UltiSID 2=Right 5`. <!-- A:MSID-022 -->
3. Eight windows are live (map under Owner configurations). Use SID A `$D400`, SID B `$D500` (UltiSID 1, left), SID C `$D420` (UltiSID 2, hard right). Touch only mapped addresses: an Ultimate 64 with firmware 3.15 may stall on an undecoded one (maintainer report, not verified; not seen on U64 Elite `ea0ec543` or C64U 1.2.1; rule in Address rules). This split keeps `$D500` decoded for the menu return. <!-- A:MSID-023 A:MSID-030 -->
4. Per SID write registers `$00-$18` at its base (voice 1 `$00-$06`, voice 2 `$07-$0D`, voice 3 `$0E-$14`, filter `$15-$17`, `$18` = volume/filter mode). Set `$D418` of each window separately. <!-- A:MSID-024 -->
5. Verify with the ENV3 test (Detection, at 1 MHz) on the three windows; on failure play everything on `$D400`. <!-- A:MSID-025 -->
Pan is per UltiSID, not per part: parts of one UltiSID cannot be panned apart (`u64_config.cc:451-452`). <!-- A:MSID-026 -->
To pan SID 2 hard right at run time, send a `.cfg` with only `[Audio Mixer]` `Pan UltiSID 2=Right 5` (only listed items change; device). <!-- A:MSID-027 -->

## Mixer, pan and the audio stream

- Store `Audio Mixer`: ten channels; the SID ones are UltiSID 1, UltiSID 2, Socket 1, Socket 2 with `Vol UltiSid 1`/`Vol UltiSid 2`/`Vol Socket 1`/`Vol Socket 2` and `Pan UltiSID 1`/`Pan UltiSID 2`/`Pan Socket 1`/`Pan Socket 2` (source spelling; names and values match case-insensitively, outer spaces ignored); `Vol Master`. Pan is `Left 5`..`Left 1`, `Center`, `Right 1`..`Right 5` (11 values). Defaults: UltiSIDs `Center`, Socket 1 `Left 3`, Socket 2 `Right 3`. `Vol ...` has 31 values: `OFF`, `-42 dB`, `-36 dB`, `-30 dB`, `-27 dB`, `-24 dB`, `-18 dB`, then `-17 dB` to `+6 dB` in 1 dB steps (` 0 dB` has a leading space; matching ignores outer spaces); default ` 0 dB` for the SID channels. The mixer also has `Vol Sampler L/R`, `Pan Sampler L/R` (Ultimate Audio, defaults `Left 3` / `Right 3`), `Vol/Pan Drive 1/2` (default `-13 dB`) and `Vol/Pan Tape Read/Write` (default `-27 dB`) (`u64_config.cc:295-302,439-461`). <!-- A:MSID-028 -->
- All parts of an UltiSID share its volume and pan. Per-part level uses `$D418` of that part: linear, independent of every other part (device: volume 8 gives 0.53, 4 gives 0.27 of volume 15; other parts unchanged). Amplitude panning between a left part and a right part works by the level ratio (device). <!-- A:MSID-029 -->
- Stereo separation (device): with `Pan UltiSID 1=Left 5` and `Pan UltiSID 2=Right 5` an UltiSID 1 part is absent on the right channel (more than 95 dB down) and an UltiSID 2 part on the left. <!-- A:MSID-032 -->
- The UDP audio stream (`PUT /v1/streams/audio:start`, 192 stereo S16 frames per packet, 47982.89 Hz PAL) is the final mixer output, all parts and sockets (device); use it to test from the host. <!-- A:MSID-033 -->
- Level (device, sawtooth, volume 15): one voice 0.24 of full scale; 12 voices on one pan side 0.92; 24 clip. Keep the sum of (volume/15 x sustain/15) per pan side at or below 10 for sawtooth, below the 12 full voices that measured 0.92 of full scale. <!-- A:MSID-034 -->

## Run-time control from the C64

- UCI is off by default: `C64 and Cartridge Settings / Command Interface=Enabled` is required; read `$DF1D` for `$C9`. Registers `$DF1C-$DF1F` (see c64://ultimate/uci). <!-- A:UCI-004 -->
  Cartridge software can unlock it by writing `$AB` to `$D038` and then `$CD` to `$D036` with no access in between (c64://ultimate/uci, Detection, for the wait and the `$DF1D` check). <!-- A:UCI-065 -->
  The enabling fix `8596576fc` (2026-09-04) is contained in the tag `v3.15a`, not in 3.15. <!-- A:UCI-066 -->
  From a PRG the unlock worked on a C64 Ultimate 1.2.1 and had no effect on the Ultimate 64 Elite build `ea0ec543` (measured 2026-12-03; c64://ultimate/uci); do not rely on it. <!-- A:UCI-067 -->
- `LOAD_CONFIG` (target 4, command `$50`, message `04 50 <path>`) applies a `.cfg` and effectuates the changed stores at once while the program runs, when every line is valid (status `00,OK`). Any invalid line gives `89` and applies no store (c64://ultimate/uci). Device: works with `/Temp/name.cfg` (put there by FTP; a game writes it via the DOS target). The reply data is the parse log; a store the device lacks gives `Line N: Store name '...' not found; section ignored.` and status `00,OK`. <!-- A:MSID-035 -->
- Labels equal the REST names; example: Recipe above. <!-- A:ULT-043 -->
- The 6510 cannot write the decoder settings directly, and no UCI command reads a setting (`software/io/command_interface/control_target.cc:121-560`). <!-- A:MSID-036 -->
  A `.cfg` with the same name as a PRG, CRT, TAP, D64 or G64 file is applied when that file is started from the file browser (`software/filetypes/filetype_prg.cc:165-188`, `filetype_crt.cc:72`, `filetype_tap.cc:246`, `filetype_d64.cc:118`, `filetype_g64.cc:87`). <!-- A:MSID-037 -->
- Restore: make a restore `.cfg` at install time from the host (`GET /v1/configs/<store>` for `SID Addressing`, `Audio Mixer`, ...) and `LOAD_CONFIG` it on exit after silencing the chips (device: restores exactly the listed items). <!-- A:MSID-038 -->
- Flash: changes live in RAM; they are saved only by `configs:save_to_flash` or the menu's save prompt, so a later menu visit can persist the game's map (source). <!-- A:ULT-092 -->
- Host: `PUT /v1/configs/<store>/<item>?value=...` (RAM only) or `c64_config`. <!-- A:ULT-092 -->

## Detection

- `GET_HWINFO` (command `$28`) device 0 returns the product string (device: `C64 Ultimate`); device 1 returns a count then 5 bytes per decoder: UltiSID 1, UltiSID 2, then each enabled socket. Entry: address low, address high, `$00`, `$00`, type (source: 2, or 3 when the mask is not `$FE` (split or mirrored), for UltiSIDs; 4 or 5 for sockets; `+128` is set on every entry. bytes 3-4 are `$00` in the public source: the dual-chip second-address case never triggers, do not rely on them). A socket is listed only if `SID Socket 1/2` (store `SID Sockets Configuration`) is `Enabled`. Device: 10-SID map gives `04 00D4.. 20D4.. 40D4.. 60D4..`. Parts, second SIDs and the chip type are not listed (`control_target.cc:384-482`). <!-- A:MSID-039 -->
  REST `SID Sockets Configuration` gives `SID Detected Socket 1/2` (`None`, `6581`, `8580`, `FPGASID`, `SwinSID Ultimate`, `ARMSID`, `ARM2SID`, `SidFx`, `FPGASID Dukestah`, `PDsid`, `SIDKick (Teensy)`, `SIDKick Pico`; `u64_config.cc:283,408-409`) for a host installer. <!-- A:MSID-040 -->
- ENV3 test (device, at 1 MHz: 10 windows by 10, both from the 6510 and by REST, gives the identity matrix): silence all; at window i set voice 3 to triangle or saw at a high frequency, attack 0, sustain 15, gate on, volume 15; wait two frames; read `$1C` of every mapped window: window i gives `$FF`, all others `$00`. Close the gate afterwards. Do not use OSC3 `$1B` as the test (keeps changing); it is a diagnostic only, for example to see which chip's oscillator runs. Any other window that also reads `$FF` means an overlap: fall back to a smaller map. <!-- A:MSID-041 -->
- Run the ENV3 test at 1 MHz: write `$00` to `$D031` first (or leave `Turbo Control` `Off`), and restore the speed afterwards. At turbo speed the test gives wrong results (whether the writes or the reads are at fault is not known). Measured by RunStopRestored on a C64 Ultimate, firmware 1.2.1, with the 8-SID layout (`Auto Address Mirroring=Disabled`, `UltiSID Range Split=1/4 (A7,A8)`, windows `$D400 $D480 $D500 $D580 $D420 $D4A0 $D520 $D5A0`, `Turbo Control=C64U Turbo Registers`, all volumes 0): at 1 MHz both the `$1C` matrix and a `$1B` change matrix are the identity; at 64 MHz (`$D031` = `$0F`, turbo engaged: 1,867 loop passes in 10 raster lines against 31) all eight windows read `$FF` and change while the `$D4A0` chip runs, and read `$00` and stand still while any other chip runs, so the test reports one chip at every address. On C64 Ultimate 1.1.0 the `$1B` readback at 64 MHz was also wrong with a different pattern, while REST `machine:readmem` read every window correctly. No speed between 1 MHz and the top speed was tried, and the cause is not known (`fpga/sid6581/vhdl_source/sid_mapper.vhd` selects the SID address from the slot bus, but this was not traced as the cause). A game that wants to verify the layout does so at start-up at 1 MHz, before it engages the turbo. <!-- A:MSID-042 -->
- Test only mapped windows. Without UCI (no `$C9`), play one SID at `$D400`. <!-- A:MSID-043 -->
- Device: REST `writemem` to the Socket 1 window was sometimes also heard on Socket 2 (6510 writes were clean): check both sockets' ENV3 before REST sound tests. <!-- A:MSID-044 -->

## Differences in sound

- UltiSID: filter curve per UltiSID (`8580 Lo`, `8580 Hi`, `6581`, `6581 Alt`, `U2 Low`, `U2 Mid`, `U2 High`), `Filter Resonance` `Low`/`High`, `Combined Waveforms` `6581`/`8580`, `Digis Level` (`Off`, `Low`, `Medium`, `High`), set in store `UltiSID Configuration`; both UltiSIDs can differ. Defaults: curve `8580 Lo`, `Filter Resonance` `Low`, `Combined Waveforms` `6581`, `Digis Level` `Medium` (`u64_config.cc:273,286-288,429-437`). Use single waveforms and curve-tolerant filters. <!-- A:MSID-045 -->
- Sockets hold chips with their own filter, DC and noise; the two ARMSID differed ten times in volume click and two times in triangle level (device). <!-- A:MSID-046 -->
- A `$D418` volume step clicks: 900 (UltiSID) to 1400 (ARMSID) of 32767 per step; 0 to 15 is 0.4 to 0.6 of full scale (device). Step by one at most, only on silent chips. <!-- A:MSID-047 -->
- Same-frequency unison: two UltiSID parts add to 0.71 of the sum; UltiSID against ARMSID gave 0.32 (triangle), 0.74 (saw), 0.99 (pulse) (device). Do not rely on unison for level; detune slightly. The same 440 Hz on four chips panned apart gave a moving, spacious beating field by ear (device): stereo movement without modulation. <!-- A:MSID-048 -->
- Whether socket chips are written at 1 MHz under turbo is not verified (c64://ultimate/hardware). <!-- A:ULT-058 -->

## Not verified

| Claim | What would settle it |
|---|---|
| Dual-SID chips in both sockets with `Ext DualSID Range Split=A9` give 12 independent SIDs | a C64U or U64 with two dual-SID chips and the ENV3 test over 12 windows | <!-- A:MSID-009 -->
| ADSR delay behaviour and filter range of split UltiSID parts (not verified) | ENV3 and audio-stream capture on a U64 with `UltiSID Range Split=1/4 (A7,A8)` | <!-- A:MSID-049 -->
| On an Ultimate 64 Elite with firmware 3.15, an access to an undecoded `$D400-$D7FF` address stalls the 6510 until reset, and a REST/DMA access hangs the Ultimate (maintainer report; a C64 Ultimate 1.2.1 and an Ultimate 64 Elite at build `ea0ec543` showed neither effect, issue 266) | the issue 266 sequence (HIL case `sid-undecoded-d400`) on an Ultimate 64 Elite running firmware 3.15; not run: the bench Ultimate 64 Elite runs build `ea0ec543` | <!-- A:MSID-030 -->
