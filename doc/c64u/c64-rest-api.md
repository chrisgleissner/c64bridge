# C64 REST API Reference

The c64bridge tools cover this API. For your own REST client, `GET http://<device>/openapi.yaml` (send `X-Password` if set) returns that firmware's specification; C64 Ultimate 1.2.1 and Ultimate 64 build ea0ec5432 served it; the Ultimate 64 Elite II was not measured. Older firmware may not serve it: use the committed specification. <!-- A:REST-139 -->

Condensed from the official [Ultimate REST API guide](https://1541u-documentation.readthedocs.io/en/latest/api/api_calls.html), checked against the route declarations in GideonZ/1541ultimate `software/api/` at `8094c166` (2026-12-03) and tag `v3.15a`; machine-readable routes: `test/fixtures/knowledge/rest/route-table-8094c166.json`. The C64 Ultimate runs closed firmware (1.2.1 when checked) built from an older source base: a route or parameter counts as present on it only where the entry says it was measured.

## HTTP Basics

- REST starts with Ultimate firmware 3.11. <!-- A:REST-002 -->
  The C64 Ultimate numbers its firmware 1.x, so this document's 3.x thresholds do not apply to it: firmware 1.2.1 answers `/v1/version` and `/v1/info`. <!-- A:REST-132 -->
- URLs follow the form `/v1/{route}/{path}:{command}?{arguments}`. <!-- A:REST-003 -->

| Verb | Meaning |
| --- | --- |
| GET | Reads information, no state change. |
| PUT | Sends information or performs an action using the URL or a referenced file. |
| POST | Performs an action using information attached to the request. |

- JSON responses include an `errors` array. <!-- A:REST-004 -->
  Binary success responses (`machine:readmem`, `machine:menu_screen`, `machine:measure`) are `application/octet-stream`; an error from such a call is JSON with `errors`. <!-- A:REST-005 -->
- Firmware 3.12 introduces the optional Network Password. <!-- A:REST-006 -->
  When it is set, include `X-Password: {your-password}` in every request. <!-- A:REST-007 -->
  Missing or incorrect header: `403 Forbidden`. <!-- A:REST-008 -->
  On an unsecured unit the header is accepted and ignored. <!-- A:REST-009 -->
- An undeclared argument is answered `400` with the text `Function <command> does not have parameter <name>`. <!-- A:REST-010 -->
  A missing required argument is also `400`. <!-- A:REST-011 -->
- A call a product cannot perform is registered and answers 501 (`machine:poweroff`, `machine:input`, `machine:measure` where the hardware lacks them; `runners:modplay` without a sampler; poweroff not run). <!-- A:REST-012 -->

## Routes

### About

| Method | Path | Parameters | Action |
| --- | --- | --- | --- |
| GET | `/v1/version` | – | REST API version. | <!-- A:REST-020 -->
| GET | `/v1/info` | – | Basic device information. From firmware 3.12. | <!-- A:REST-021 -->
| GET | `/v1/help` | `command` | Fixed HTML page; `command` is not used. | <!-- A:REST-022 -->

`/v1/info` carries `product`, `firmware_version`, `git_commit_hash`, `fpga_version`, `core_version` (Ultimate 64 class only), `hostname`, `unique_id` (omitted when the device has none), `ethernet_mac` and `wifi_mac` (each omitted when the device has no such interface or the interface has not started and its address still reads zero, so a missing `wifi_mac` does not show that the device has no Wi-Fi; that omission is source only). <!-- A:REST-023 -->
`git_commit_hash`, `ethernet_mac` and `wifi_mac` are present on the U64 `ea0ec543` and U2+L `bc1e47f8` (both report 3.15a) and in tag `v3.15a`; earlier releases were not checked. <!-- A:REST-024 -->

```json
{"version": "0.1", "errors": []}
```

Example for `/v1/info` from the official guide (pre-release format: firmware 3.12 already formats `core_version` as `1.%02x` and `fpga_version` as `1%02x`, for example `1.50` and `126` on the C64U 1.2.1; later firmware adds the fields above): <!-- A:REST-133 -->

```json
{"product": "Ultimate 64", "firmware_version": "3.12", "fpga_version": "11F", "core_version": "143", "hostname": "Terakura", "unique_id": "8D927F", "errors": []}
```

### Runners

| Method | Path | Parameters | Action |
| --- | --- | --- | --- |
| PUT | `/v1/runners:sidplay` | `file`, `[songnr]` | Plays a SID file on the Ultimate; the player loads the optional song lengths file from `SONGLENGTHS`. | <!-- A:REST-030 -->
| POST | `/v1/runners:sidplay` | `[songnr]` | Plays an attached SID file; a second attachment may supply song lengths. | <!-- A:REST-031 -->
| PUT | `/v1/runners:modplay` | `file` | Plays an Amiga MOD file on the Ultimate: loads the module into the REU (overwriting it); 501 when the FPGA has no sampler. The sampler check precedes the file load, so a nonexistent path answers 501 (no sampler) or 404 (sampler present) and changes nothing; an existing file overwrites the REU and starts the player, so never use one as a probe. | <!-- A:REST-032 -->
| POST | `/v1/runners:modplay` | – | Plays an attached Amiga MOD file. The body is streamed into the REU before the handler runs, so never a probe. | <!-- A:REST-033 -->
| PUT | `/v1/runners:load_prg` | `file` | Resets the machine and DMA-loads a PRG from the Ultimate file system; does not run it. | <!-- A:REST-034 -->
| POST | `/v1/runners:load_prg` | – | Resets the machine and DMA-loads the attached PRG; does not run it. | <!-- A:REST-035 -->
| PUT | `/v1/runners:run_prg` | `file` | Resets the machine, DMA-loads the PRG, runs it. | <!-- A:REST-036 -->
| POST | `/v1/runners:run_prg` | – | Resets the machine, DMA-loads the attached PRG, runs it. | <!-- A:REST-037 -->
| PUT | `/v1/runners:run_crt` | `file` | Resets the machine with the cartridge active; configuration unchanged. | <!-- A:REST-038 -->
| POST | `/v1/runners:run_crt` | – | Resets the machine with the attached cartridge active; configuration unchanged. | <!-- A:REST-039 -->

`songnr` counts from 1; omitted or 0 plays the start song named by the file. <!-- A:REST-040 -->
After a `load_prg` the DMA load has set `$2D-$32` and `$AE/$AF` to the end address, `$90` to `$40` and `$35/$36` to `$A000`. <!-- A:REST-130 -->
The BASIC relink (`jsr $A533`) is not part of the DMA load; the boot-cart runner does it afterwards (source; exit-to-BASIC skip not run). A `$FFFF` link in the program file became the next line's address after `load_prg` and `run_prg`. <!-- A:REST-131 -->

### Configuration

| Method | Path | Parameters | Action |
| --- | --- | --- | --- |
| GET | `/v1/configs` | – | All configuration categories. | <!-- A:REST-050 -->
| GET | `/v1/configs/{category}` | – | All items of the category. Path depth 1, wildcards supported. | <!-- A:REST-051 -->
| GET | `/v1/configs/{category}/{item}` | – | The specified items. Path depth 2, wildcards supported. | <!-- A:REST-052 -->
| PUT | `/v1/configs/{category}/{item}` | `value` | Sets an item. Full path required, wildcards accepted, first match wins. The value is the `value` argument or a third path element, not both. | <!-- A:REST-053 -->
| POST | `/v1/configs` | – | Batch update. JSON matching the GET structure, at most 32 KB, exact names; one bad item does not stop the others. | <!-- A:REST-054 -->
| PUT | `/v1/configs:load_from_flash` | – | Restores configuration from non-volatile storage. | <!-- A:REST-055 -->
| PUT | `/v1/configs:save_to_flash` | – | Saves the current configuration to non-volatile storage. | <!-- A:REST-056 -->
| PUT | `/v1/configs:reset_to_default` | – | Resets the current configuration to factory defaults; the flash copy is unchanged. | <!-- A:REST-057 -->

A PUT or POST change takes effect at once and lives only in memory until `configs:save_to_flash` (not run). <!-- A:REST-058 -->
The three `configs:` commands also accept one category (`/v1/configs/{category}:save_to_flash`); a deeper path answers 400 `Path depth exceeds 1.` (`save_to_flash` and whole-configuration `reset_to_default` not run) <!-- A:REST-059 -->

`/v1/configs` (categories differ between products and firmware versions):

```json
{"categories": ["Audio Mixer", "SID Sockets Configuration", "UltiSID Configuration", "SID Addressing", "C64 and Cartridge Settings", "U64 Specific Settings", "Clock Settings", "Network settings", "WiFi settings", "Modem Settings", "LED Strip Settings", "Data Streams", "Software IEC Settings", "User Interface Settings", "Tape Settings", "Drive A Settings", "Drive B Settings"], "errors": []}
```

`/v1/configs/drive%20a%20settings`:

```json
{"Drive A Settings": {"Drive": "Enabled", "Drive Type": "1541", "Drive Bus ID": 8, "ROM for 1541 mode": "1541.rom", "ROM for 1571 mode": "1571.rom", "ROM for 1581 mode": "1581.rom", "Extra RAM": "Disabled", "Disk swap delay": 1, "Resets when C64 resets": "Yes", "Freezes in menu": "Yes", "GCR Save Align Tracks": "Yes", "Leave Menu on Mount": "Yes"}, "errors": []}
```

`/v1/configs/drive%20a*/*bus*`:

```json
{"Drive A Settings": {"Drive Bus ID": {"current": 8, "min": 8, "max": 11, "format": "%d", "default": 8}}, "errors": []}
```

### Machine

| Method | Path | Parameters | Action |
| --- | --- | --- | --- |
| PUT | `/v1/machine:reset` | – | Resets the machine; configuration unchanged. | <!-- A:REST-070 -->
| PUT | `/v1/machine:reboot` | – | Restarts the machine, re-initialising the cartridge configuration. | <!-- A:REST-071 -->
| PUT | `/v1/machine:pause` | – | Pulls DMA low at a safe moment: CPU stops, timers continue. | <!-- A:REST-072 -->
| PUT | `/v1/machine:resume` | – | Releases DMA, CPU resumes. Not an error when not paused. | <!-- A:REST-073 -->
| PUT | `/v1/machine:poweroff` | – | Powers off. Ultimate 64 class only (a cartridge answers 501). Responses are not guaranteed; no REST call turns the machine back on. Not verified on the C64 Ultimate. On the Ultimate 64 Elite II the power switch turns the machine on again, as does a Wake-on-LAN magic packet for `wifi_mac` when `Wake On Wi-Fi` (U64 Specific Settings, default `Disabled`) is `Enabled` (public source; not verified on the C64 Ultimate). Cutting and restoring outlet power starts the C64 Ultimate and Ultimate 64 Elite II only when `Power On After Power Loss` (U64 Specific Settings, default `Off`) is `On`, because `Last State` counts a power-off as off (C64U: inferred from the Elite II control-module source, not measured; Elite II: source only, not measured). | <!-- A:REST-074 A:ULT-184 A:ULT-185 A:TOOL-069 A:TOOL-903 -->
| PUT | `/v1/machine:menu_button` | – | Toggles the Ultimate menu like the physical button. | <!-- A:REST-075 -->
| GET | `/v1/machine:menu_screen` | – | Menu screen as exactly 2000 bytes (1000 character bytes for 40 x 25 cells, then 1000 colour bytes) while a menu is on screen, else 404. | <!-- A:REST-076 -->
| PUT | `/v1/machine:writemem` | `address`, `data` | Writes to C64 memory through DMA using the selected memory map. Up to 128 bytes; may not pass `$FFFF`. | <!-- A:REST-077 -->
| POST | `/v1/machine:writemem` | `address` | Writes attached binary data (up to 65,536 bytes) from `address`; must not wrap beyond `$FFFF`. | <!-- A:REST-078 -->
| GET | `/v1/machine:readmem` | `address`, `[length]` | DMA read, binary result. Length 1 to 65,536, default 256; may not pass `$FFFF`. | <!-- A:REST-079 -->
| GET | `/v1/machine:debugreg` | – | Reads `$D7FF`, returns the value field in hexadecimal. Ultimate 64 family (U64, Elite, Elite II, C64U; 200 measured on the C64U 1.2.1). | <!-- A:REST-080 -->
| PUT | `/v1/machine:debugreg` | `value` | Writes the hexadecimal value to `$D7FF`, reads it back. Ultimate 64 family (U64, Elite, Elite II, C64U; not verified on the C64U). | <!-- A:REST-081 -->
| GET / POST | `/v1/machine:input` | – | Reads or injects keyboard, joystick and mouse state; Ultimate 64 class only (501 on a cartridge). JSON format: official guide. | <!-- A:REST-082 -->
| GET | `/v1/machine:measure` | – | VCD capture of cartridge bus timing; 501 when the FPGA build lacks `CAPAB_BUS_MEASURE` (C64U 1.2.1 and U64 `ea0ec543` answered 501, measured). | <!-- A:REST-083 -->
| GET | `/v1/machine:heap` | – | Firmware heap figures `free`, `min_ever_free`, `total`. | <!-- A:REST-084 -->

The 1000 character bytes of `machine:menu_screen` are the menu's own characters in ASCII order, not C64 screen codes: a cell holds the byte the menu printed, bit 7 set for reverse text (on the C64U the title `ULTIMATE`), frame graphics `$00-$1F`. Colour byte: foreground bits 0-3, background bits 4-7. Measured on C64 Ultimate 1.2.1, Ultimate 64 Elite `ea0ec543` and Ultimate II+L `bc1e47f8`, main menu open; the firmware's API description says "screen codes". <!-- A:REST-127 -->
C64 Ultimate and Ultimate 64: the selected menu line is the only line with a non-zero background (for example `$61`). Measured on the C64U 1.2.1 and U64 `ea0ec543`, 2026-12-04. <!-- A:REST-134 -->
Ultimate II+L: no line has a background colour; the selected entry is the only list line with a white foreground (colour 1), the others are grey (12). Measured on the U2+L `bc1e47f8` in a C64U, 2026-12-04. <!-- A:REST-135 -->

A `machine:input` joystick `port` is the port before the `Joystick Swapper` setting (`U64 Specific Settings`): `Swapped`: fire on REST port 2 appeared on `$DC01` bit 4 (C64 port 1); `Normal`: on `$DC00` bit 4 (C64 port 2). A keyboard tap of `a` put screen code `$01` at the cursor and left no key held (C64 Ultimate 1.2.1). <!-- A:REST-129 -->

`PUT /v1/machine:writemem?address=D020&data=0504` writes `05` to `$D020` and `04` to `$D021`. <!-- A:REST-085 -->
`address` and `data` are hexadecimal, two characters per byte; the write is decoded through the bank configuration in force, so `$D020` reaches the VIC register only while I/O is mapped in. <!-- A:REST-086 -->
`PUT machine:writemem?address=0001&data=37` answers 200 `0001-0001`; `GET machine:readmem?address=0000&length=2` then returns `$37` at `$0001` (measured on the U64 and C64 Ultimate 1.2.1). <!-- A:REST-136 -->
The KERNAL reset writes `$2F` to the direction register at `$0000`. <!-- A:MEM-001 -->
U64 build `ae97834cc` and C64 Ultimate 1.2.1: REST `writemem`/`readmem` of `$0000-$0001` address the RAM below the 6510 port, not the port. After REST wrote `$36` to `$0001`, REST read `$36` there while a 6510 program still read `$37` at `$01` and BASIC ROM at `$A000`; at `$0000` REST read `$2F` after reset on the U64 and `$00` on the C64 Ultimate. <!-- A:REST-137 -->

### Floppy Drives

`{drive}` is `a`, `b` or `softiec`. <!-- A:REST-090 -->

| Method | Path | Parameters | Action |
| --- | --- | --- | --- |
| GET | `/v1/drives` | – | All internal drives, including mounted images and paths. | <!-- A:REST-091 -->
| PUT | `/v1/drives/{drive}:mount` | `image`, `[type]`, `[mode]` | Mounts an existing image. `type`: `d64`, `g64`, `d71`, `g71`, `d81`. `mode`: `readwrite`, `readonly`, `unlinked`. | <!-- A:REST-092 -->
| POST | `/v1/drives/{drive}:mount` | `[type]`, `[mode]` | Mounts an attached image; optional arguments as for PUT. | <!-- A:REST-093 -->
| PUT | `/v1/drives/{drive}:reset` | – | Resets the selected drive. | <!-- A:REST-094 -->
| PUT | `/v1/drives/{drive}:remove` | – | Removes the mounted image; 403 when the disk was modified and not saved. | <!-- A:REST-095 -->
| PUT | `/v1/drives/{drive}:on` | – | Turns the drive on; resets it if already on. | <!-- A:REST-096 -->
| PUT | `/v1/drives/{drive}:off` | – | Turns the drive off. | <!-- A:REST-097 -->
| PUT | `/v1/drives/{drive}:unlink` | – | Keeps the disk in the drive; stops writing changes back to the image file. | <!-- A:REST-098 -->
| PUT | `/v1/drives/{drive}:load_rom` | `file` | Loads a 16K or 32K ROM from the Ultimate file system into the drive; temporary. | <!-- A:REST-099 -->
| POST | `/v1/drives/{drive}:load_rom` | – | Loads an attached 16K or 32K ROM into the drive; temporary. | <!-- A:REST-100 -->
| PUT | `/v1/drives/{drive}:set_mode` | `mode` | Sets drive mode `1541`, `1571` or `1581` and loads the corresponding ROM. Hardware that only has the 1541 answers 405. | <!-- A:REST-101 -->

`/v1/drives`:

```json
{"drives": [{"a": {"enabled": true, "bus_id": 8, "type": "1581", "rom": "1581.rom", "image_file": "", "image_path": ""}}, {"b": {"enabled": false, "bus_id": 9, "type": "1541", "rom": "1541.rom", "image_file": "", "image_path": ""}}, {"softiec": {"enabled": false, "bus_id": 11, "type": "DOS emulation", "last_error": "73,U64IEC ULTIMATE DOS V1.1,00,00", "partitions": [{"id": 0, "path": "/Temp/"}]}}], "errors": []}
```

### Data Streams (Ultimate 64)

| Method | Path | Parameters | Action |
| --- | --- | --- | --- |
| PUT | `/v1/streams/{stream}:start` | `ip`, `[palette]` | Starts stream `video`, `audio` or `debug`. `ip` is an address with optional port (defaults: `video` 11000, `audio` 11001, `debug` 11002). Starting video stops debug. | <!-- A:REST-110 -->
| PUT | `/v1/streams/{stream}:stop` | – | Stops stream `video`, `audio` or `debug`. | <!-- A:REST-111 -->

`palette=1` (video only) asks for runtime VIC palette packets; `palette` is accepted by public master (pull request 871, merged 2026-10-23) and not by tag `v3.15a`. <!-- A:REST-112 -->
C64 Ultimate firmware 1.2.1 answers `400` with `Function start does not have parameter palette` for video `palette=1`. <!-- A:REST-113 -->
`palette=0` reportedly gives the same answer (issue 240; not verified). <!-- A:REST-138 -->
Ultimate 64 Elite build `ea0ec543` (reports 3.15a) accepts `palette=1` for video and answers `400` `Palette must be 0 or 1 and is only valid for the video stream` for `palette=2` and for the audio stream. <!-- A:REST-113b -->
`ip` is an address, host name or multicast group; the route help names 232.0.0.0-239.255.255.255; the streamer sends 224.0.0.0-239.255.255.255 as multicast and 255.255.255.255 as broadcast. <!-- A:STRM-006 -->
Streams started with `:start` leave through the wired Ethernet port only (public source; C64U with WiFi: `c64://ultimate/hardware`, Data streams). <!-- A:REST-114 -->

### Wi-Fi Streams, Stream List and Screenshot

These calls exist in the firmware of pull request GideonZ/1541ultimate#1223 (open, in no release), whose REST API version is 1.1. C64 Ultimate 1.2.1 and Ultimate 3.15a do not have them.

| Method | Path | Parameters | Action |
| --- | --- | --- | --- |
| GET | `/v1/streams` | – | Lists the running streams: `stream`, `interface`, `source_ip`, `ip`, `stops_in_ms` and the options. | <!-- A:STRM-040 -->
| PUT | `/v1/streams/{stream}:start_wifi` | `ip`, `[frame_interval]`, `[palette]`, `[channel_mode]`, `[sample_rate]` | Starts `video` or `audio` over Wi-Fi to one receiver. `frame_interval` and `palette` are for video, `channel_mode` and `sample_rate` for audio. | <!-- A:STRM-036 -->
| PUT | `/v1/streams/{stream}:stop_wifi` | – | Stops `video` or `audio` over Wi-Fi. The wired stream keeps running. | <!-- A:STRM-036 -->
| GET | `/v1/machine:screenshot` | `[format]` | Returns the next complete VIC picture, 384 x 272 pixels in PAL and 384 x 240 in NTSC: `png` (default) or `raw`, 192 bytes per line with the left pixel in the low nibble. | <!-- A:REST-140 -->

### File Manipulation

| Method | Path | Parameters | Action |
| --- | --- | --- | --- |
| GET | `/v1/files/{path}:info` | – | File information such as size and extension; wildcards supported. Marked unfinished in firmware 3.11 alpha. | <!-- A:REST-120 -->
| PUT | `/v1/files/{path}:create_d64` | `[tracks]`, `[diskname]` | Creates a D64 image. Tracks default to 35; the source accepts 35 to 41 (the official guide says 35 or 40); 41 measured on the C64U and the U64, not on the U2 or the U64E2. Optional disk name overrides the header title. | <!-- A:REST-121 -->
| PUT | `/v1/files/{path}:create_d71` | `[diskname]` | Creates a D71 image with 70 tracks. Optional disk name overrides the header title. | <!-- A:REST-122 -->
| PUT | `/v1/files/{path}:create_d81` | `[diskname]` | Creates a D81 image of 3200 blocks of 256 bytes (819,200 bytes). Optional disk name overrides the header title. | <!-- A:REST-123 -->
| PUT | `/v1/files/{path}:create_dnp` | `tracks`, `[diskname]` | Creates a DNP image. `tracks` required, 1 to 255, 256 sectors per track. Optional disk name overrides the header title. | <!-- A:REST-124 -->

`{path}` is the full path on the device and must be URL encoded. <!-- A:REST-125 -->
A `create_*` call on an existing file answers 500 `FILE EXISTS`. <!-- A:REST-126 -->
