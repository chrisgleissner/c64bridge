# SID File Structure (PSID/RSID)

This guide summarizes the High Voltage SID Collection (HVSC) "SID file format" header used by classic SID tunes. A SID file consists of:

- A header containing metadata and playback parameters
- The actual 6502 machine code and data that the player runs on the C64

The tables cover the classic HVSC headers. See "Version 5" for fields that change meaning.

You can play a SID file that is stored on the Ultimate's filesystem with the MCP tool `c64_sound` and `op: "play_sid_file"`. <!-- A:FMT-002 -->
This operation is available on the `c64u` and `u2` backends. <!-- A:FMT-003 -->

## Quick start: play a SID via MCP

- Tool: `c64_sound`
- Arguments: `{ "op": "play_sid_file", "path": "/Usb0/music/Example.sid", "songnr": 1 }` (optional `songnr`) <!-- A:FMT-004 -->
- `path` names a file on the Ultimate, not on the host. For a SID file on the host use `op: "play"` with `inputPath`. <!-- A:FMT-005 -->
- `songnr` counts from 1; `0` selects the file's start song (firmware source of the U64 and U2 checked; C64U not verified). <!-- A:FMT-006 -->

Refer to `doc/c64u/c64-rest-api.md` for the underlying device endpoint and options.

## Header layout (version 1 fields)

Offsets are hexadecimal bytes from the start of the file. All multi-byte numbers are big-endian. <!-- A:FMT-007 -->

| Offset | Field | Size and type |
|--------|-------|---------------|
| +00 | magic | 4 bytes, ASCII `PSID` or `RSID` | <!-- A:FMT-010 -->
| +04 | version | uint16 | <!-- A:FMT-011 -->
| +06 | dataOffset | uint16 | <!-- A:FMT-012 -->
| +08 | loadAddress | uint16 | <!-- A:FMT-013 -->
| +0A | initAddress | uint16 | <!-- A:FMT-014 -->
| +0C | playAddress | uint16 | <!-- A:FMT-015 -->
| +0E | songs | uint16 | <!-- A:FMT-016 -->
| +10 | startSong | uint16 | <!-- A:FMT-017 -->
| +12 | speed | uint32 | <!-- A:FMT-018 -->
| +16 | name | 32 bytes, Windows-1252 | <!-- A:FMT-019 -->
| +36 | author | 32 bytes, Windows-1252 | <!-- A:FMT-020 -->
| +56 | released | 32 bytes, Windows-1252 | <!-- A:FMT-021 -->

Field rules:

- magic: `PSID` files are the PlaySID-compatible format. `RSID` files require a real C64 environment (see "RSID restrictions"). <!-- A:FMT-022 -->
- version: 1 to 5 for `PSID`; 2 to 5 for `RSID`. Versions 2 to 5 use an extended header. <!-- A:FMT-092 -->
- dataOffset: `$0076` (118) for version 1 and `$007C` (124) for versions 2 to 4. <!-- A:FMT-024 -->
- loadAddress: the C64 address of the data. If 0, the first two bytes of the data block hold the load address in little-endian order, and the data follows them. <!-- A:FMT-025 -->
- initAddress: the routine that selects a song. If 0, it equals the effective load address. <!-- A:FMT-026 -->
- initAddress call: libsidplayfp passes the sub-song number minus one in the accumulator (`$00` is song 1). <!-- A:FMT-027 -->
- playAddress: the routine called repeatedly to advance playback. If 0, the init routine installs its own interrupt handler. <!-- A:FMT-028 -->
- songs: 1 to 256. startSong: the default song, counted from 1. <!-- A:FMT-029 -->
- speed: bit 0 is song 1. A 0 bit selects the vertical blank interrupt (50 Hz PAL, 60 Hz NTSC), a 1 bit selects the CIA 1 timer interrupt (60 Hz by default). <!-- A:FMT-030 -->
- speed beyond 32 songs: libsidplayfp reuses the bits cyclically for a version 1 file and for a file with the PlaySID-specific flag (song 33 uses bit 0); for other files, every song above 32 uses the bit of song 32. HVSC also applies the cyclic rule to version 2; libsidplayfp does not, so timing of a version 2 file with more than 32 songs differs between players. <!-- A:FMT-031 -->
- strings in versions 1 to 4: 32 bytes each, not zero-terminated when all 32 bytes are used. <!-- A:FMT-032 -->

For version 1 the header ends at `+76`, where the data begins; for versions 2 to 4 the data begins at `+7C`. <!-- A:FMT-033 -->

## Extended header (versions 2–4)

| Offset | Field | Size and type | Valid from |
|--------|-------|---------------|-----------|
| +76 | flags | uint16 (not uint32) | version 2 | <!-- A:FMT-040 -->
| +78 | startPage | uint8 | version 2 | <!-- A:FMT-041 -->
| +79 | pageLength | uint8 | version 2 | <!-- A:FMT-042 -->
| +7A | secondSIDAddress | uint8 | version 3 | <!-- A:FMT-043 -->
| +7B | thirdSIDAddress | uint8 | version 4 | <!-- A:FMT-044 -->
| +7C | data | machine code and data | version 2 | <!-- A:FMT-045 -->

flags bits:

- b0: 0 = built-in player, 1 = Compute!'s Sidplayer MUS data that needs an external player. libsidplayfp rejects such files. <!-- A:FMT-050 -->
- b1: for `PSID`, 0 = C64 compatible, 1 = PlaySID specific. For `RSID`, 0 = no BASIC, 1 = C64 BASIC flag. <!-- A:FMT-051 -->
- b2–b3 (video): `01` = PAL, `10` = NTSC, `11` = both, `00` = unknown <!-- A:FMT-052 -->
- b4–b5 (primary SID model): `00` = unknown, `01` = 6581, `10` = 8580, `11` = both <!-- A:FMT-053 -->
- b6–b7 (second SID model): same encoding, versions 3 and 4 <!-- A:FMT-054 -->
- b8–b9 (third SID model): same encoding, version 4 <!-- A:FMT-055 -->
- b10–b15: reserved, set to 0. <!-- A:FMT-056 -->
- An unknown model of the second or third SID means the model of the first SID. <!-- A:FMT-057 -->

Relocation range:

- startPage: the high byte of the largest free memory range for a driver. `0` means the file writes nothing outside its own data range, so the free range follows from the load address and length. `$FF` means there is no free page. <!-- A:FMT-060 -->
- pageLength: the number of free pages from startPage. It is 0 when startPage is `0` or `$FF`. <!-- A:FMT-061 -->

Additional SID chips:

- secondSIDAddress and thirdSIDAddress hold `$xy`, meaning the SID is at `$Dxy0` (for example `$42` is `$D420`). <!-- A:FMT-062 -->
- Valid values are even, `$42`–`$7F` and `$E0`–`$FE`. Values below `$42`, odd values and `$80`–`$DF` mean that the SID is not used, like `$00`. <!-- A:FMT-063 -->
- The second address is read from version 3, the third from version 4. A third address equal to the second is ignored. <!-- A:FMT-064 -->

Notes:

- Multi-SID use follows the version: version 2 describes one SID, version 3 up to two, version 4 up to three. <!-- A:FMT-065 -->
- PAL vs NTSC differences and SID model (6581/8580) materially affect sound; consult `flags`.

## Version 5

- The low nibble of `+7A` is the SID count and the high nibble selects the address layout. The first SID is at `$D400`. A valid value at `+7B` gives the second SID's address using the encoding above. Otherwise the layout starts from `$D400`. <!-- A:FMT-094 -->
- In `flags`, bits 4 to 5 select one model for every SID, bits 6 to 7 select the stereo layout, and bits 8 to 9 select the panning mode. Bit 10 indicates a song length table at the end of the file, and bit 11 reserves `$DF00` to `$DFFF` for the FM chip. <!-- A:FMT-095 -->
- The name, author and release text share 96 bytes from `+16`. Zero bytes separate the strings. libsidplayfp uses the three fixed-width fields if it cannot read three nonempty strings from this area. <!-- A:FMT-096 -->
- SIDSource writes version 5 for scores with more than three SIDs or without a SID at `$D400`. It exports up to ten SIDs and can move them to fit the file's address layout. Export warnings report moves and details the file cannot store. <!-- A:FMT-097 -->

## RSID restrictions

- `RSID` requires version 2 to 5, loadAddress 0, playAddress 0 and speed 0. A player must reject a file that differs. <!-- A:FMT-093 -->
- The load address in the data must not be below `$07E8`. initAddress must not lie in `$A000`–`$BFFF` or `$D000`–`$FFFF`, and must not be below `$07E8`. initAddress must lie inside the load image. <!-- A:FMT-071 -->
- With the C64 BASIC flag set, initAddress must be 0 and the file starts through its BASIC program. The song number minus one is passed in `$030C` (`$00` is song 1). <!-- A:FMT-072 -->

## Timing and interrupts

- `speed` determines whether playback uses VBlank (VIC raster IRQ) or CIA1 timer. <!-- A:FMT-030 -->
- Default environment for `PSID`: the VIC raster IRQ is enabled when the speed bit is 0, and CIA 1 timer A runs at 60 Hz (`$4025` PAL, `$4295` NTSC) with IRQs enabled when the speed bit is 1. <!-- A:FMT-080 -->
- Default environment for `RSID`: CIA 1 timer A runs at 60 Hz with IRQs active, and the VIC raster IRQ is set to line `$137` but not enabled. The tune installs its own interrupt handler. <!-- A:FMT-081 -->
- Location `$02A6` is 1 for a PAL tune and 0 for an NTSC tune. <!-- A:FMT-082 -->

## Song length database (Songlengths.md5)

HVSC ships a `Songlengths.md5` database mapping each file's MD5 to its song lengths:

- Format: INI-style. The first line is `[Database]`. A line starting with `;` holds the file name. The next line is `<md5>=<length> <length> ...`, one `m:ss[.SSS]` length per song, separated by spaces. <!-- A:FMT-090 -->
- To obtain a length: compute the MD5 of the full SID file (header and data), look up the matching line, and take the length of the song (milliseconds are optional). <!-- A:FMT-091 -->

## Practical playback flow

1) Read header (verify `PSID`/`RSID`).
2) Resolve `dataOffset` and `loadAddress`; if `loadAddress=0`, fetch it from first two data bytes.
3) Load data to RAM and call `initAddress` (or the load address if `initAddress=0`), passing the desired sub-song number minus one in `A`. <!-- A:FMT-027 -->
4) Repeatedly call `playAddress` (or let the player's ISR drive it) at the cadence implied by `speed`.
5) Select sub-songs via re-invoking `init` with the accumulator set to song number minus one.

## Related API and tools

- Play from device filesystem: `c64_sound` with `op: "play_sid_file"` (see generated `mcp/tools.json` and `mcp/schemas/c64_sound.schema.json`)
- Low-level SID register programming: see `data/sound/sid-spec.md`

References for further reading: HVSC "SID file format description" (`DOCUMENTS/SID_file_format.txt`, PSID v2NG, v3 and v4 and RSID), community resources, and project notes from implementations like SIDman.
