# C64 REST API Reference


Use the c64bridge tools; they cover this API. Only when writing your own REST client, fetch `http://<device>/openapi.yaml` with `GET` (send `X-Password` if set) for that firmware's specification. This was supplied for C64 Ultimate 1.2.1, Ultimate 64 build ea0ec5432 and Ultimate II+L build bc1e47f85 on 2026-12-05; independent verification by the conformance case is pending (not verified). Older firmware may not serve it; use the committed specification in that case. <!-- A:REST-139 -->

This document is a concise version of the official [Ultimate REST API guide](https://1541u-documentation.readthedocs.io/en/latest/api/api_calls.html), checked against the route declarations in GideonZ/1541ultimate `software/api/` at `8094c166` (2026-12-03) and at tag `v3.15a`. The machine-readable table of those routes is `test/fixtures/knowledge/rest/route-table-8094c166.json`. The C64 Ultimate runs closed firmware (1.2.1 when this was checked) that was built from an older source base: for it, a route or parameter is listed as present only where the entry says it was measured.

## HTTP Basics

- REST access starts from Ultimate firmware 3.11. <!-- A:REST-002 -->
  The C64 Ultimate numbers its firmware 1.x, so the 3.x thresholds in this document do not apply to it: firmware 1.2.1 answers `/v1/version` and `/v1/info` (measured 2026-12-03). <!-- A:REST-132 -->
- URLs follow the form `/v1/{route}/{path}:{command}?{arguments}`. <!-- A:REST-003 -->

| Verb | Meaning |
| --- | --- |
| GET | Retrieves information without changing state. |
| PUT | Sends information or performs an action using the information in the URL or in a referenced file. |
| POST | Performs an action using information attached to the request. |

- JSON responses include an `errors` array. <!-- A:REST-004 -->
  Binary success responses (`machine:readmem`, `machine:menu_screen`, `machine:measure`) are `application/octet-stream`, and an error from such a call is JSON with `errors`. <!-- A:REST-005 -->
- Firmware 3.12 introduces the optional Network Password. <!-- A:REST-006 -->
  When it is set, include `X-Password: {your-password}` in every request. <!-- A:REST-007 -->
  The firmware returns `403 Forbidden` when the header is missing or incorrect. <!-- A:REST-008 -->
  Supplying the header on an unsecured unit is accepted and ignored. <!-- A:REST-009 -->
- An argument that the route does not declare is answered with `400` and the text `Function <command> does not have parameter <name>` (`software/api/routes.h:389`). <!-- A:REST-010 -->
  A required argument that is missing is also a `400`. <!-- A:REST-011 -->
- A call that a product cannot perform is registered and answers 501 (`machine:poweroff`, `machine:input` and `machine:measure` where the hardware lacks them, `runners:modplay` without a sampler); the measured C64U 1.2.1 and U64 `ea0ec543` answer 501 to `machine:measure`. <!-- A:REST-012 -->

## Routes

The sections below follow the order and wording of the RST reference, with the additions the source shows.

### About

| Method | Path | Parameters | Action |
| --- | --- | --- | --- |
| GET | `/v1/version` | – | Returns the current version of the REST API. | <!-- A:REST-020 -->
| GET | `/v1/info` | – | Returns basic information about the Ultimate device. Available from firmware 3.12. | <!-- A:REST-021 -->
| GET | `/v1/help` | `command` | Returns a fixed HTML page; the value of `command` is not used. | <!-- A:REST-022 -->

`/v1/info` carries `product`, `firmware_version`, `git_commit_hash`, `fpga_version`, `core_version` (Ultimate 64 class only), `hostname`, `unique_id` (left out when the device has none) and `ethernet_mac` and `wifi_mac` (each left out when the device has no such interface, or when that interface has not started yet and its address still reads as zero, so a missing `wifi_mac` does not show that the device has no Wi-Fi). <!-- A:REST-023 -->
`git_commit_hash`, `ethernet_mac` and `wifi_mac` are present in tag `v3.15a`; earlier releases were not checked. <!-- A:REST-024 -->

Example for `/v1/version`:

```json
{
  "version": "0.1",
  "errors": []
}
```

Example for `/v1/info` from the official guide (pre-release format: firmware 3.12 already formats `core_version` as `1.%02x` and `fpga_version` as `1%02x`, for example `1.50` and `126` on the C64U 1.2.1, and later firmware adds the fields listed above; `routes.cc:198-202`): <!-- A:REST-133 -->

```json
{
  "product": "Ultimate 64",
  "firmware_version": "3.12",
  "fpga_version": "11F",
  "core_version": "143",
  "hostname": "Terakura",
  "unique_id": "8D927F",
  "errors": []
}
```

### Runners

| Method | Path | Parameters | Action |
| --- | --- | --- | --- |
| PUT | `/v1/runners:sidplay` | `file`, `[songnr]` | Requests playback of a SID file located on the Ultimate. The player loads the optional song lengths file from `SONGLENGTHS`. | <!-- A:REST-030 -->
| POST | `/v1/runners:sidplay` | `[songnr]` | Requests playback of an attached SID file. A second attachment may supply song lengths. | <!-- A:REST-031 -->
| PUT | `/v1/runners:modplay` | `file` | Requests playback of an Amiga MOD file located on the Ultimate. It loads the module into the REU, overwriting it, and answers 501 when the FPGA has no sampler. The sampler check comes before the file load, so a path that does not exist answers 501 (no sampler) or 404 (sampler present) and changes nothing; an existing file overwrites the REU and starts the player, so do not use one as a probe. | <!-- A:REST-032 -->
| POST | `/v1/runners:modplay` | – | Requests playback of an attached Amiga MOD file. The body is streamed into the REU before the handler runs, so this is never a probe. | <!-- A:REST-033 -->
| PUT | `/v1/runners:load_prg` | `file` | Resets the machine and DMA-loads a PRG from the Ultimate file system into memory. The program does not run automatically. | <!-- A:REST-034 -->
| POST | `/v1/runners:load_prg` | – | Resets the machine and DMA-loads the attached PRG into memory. The program does not run automatically. | <!-- A:REST-035 -->
| PUT | `/v1/runners:run_prg` | `file` | Resets the machine, DMA-loads the specified PRG, and then runs it. | <!-- A:REST-036 -->
| POST | `/v1/runners:run_prg` | – | Resets the machine, DMA-loads the attached PRG, and then runs it. | <!-- A:REST-037 -->
| PUT | `/v1/runners:run_crt` | `file` | Resets the machine with the specified cartridge active. Configuration remains unchanged. | <!-- A:REST-038 -->
| POST | `/v1/runners:run_crt` | – | Resets the machine with the attached cartridge active. Configuration remains unchanged. | <!-- A:REST-039 -->

`songnr` counts from 1; omitted or 0 plays the start song named by the file. <!-- A:REST-040 -->
After a `load_prg` the DMA load has set `$2D-$32` and `$AE/$AF` to the end address, `$90` to `$40` and `$35/$36` to `$A000`. <!-- A:REST-130 -->
The BASIC relink (`jsr $A533`) is not part of the DMA load; the boot-cart runner does it afterwards, in `load_prg` as well as `run_prg`, and skips it only in its exit-to-BASIC mode. Read in the source, not measured. <!-- A:REST-131 -->

### Configuration

| Method | Path | Parameters | Action |
| --- | --- | --- | --- |
| GET | `/v1/configs` | – | Returns every configuration category. | <!-- A:REST-050 -->
| GET | `/v1/configs/{category}` | – | Returns all items in the supplied category. The path depth is 1 and supports wildcards. | <!-- A:REST-051 -->
| GET | `/v1/configs/{category}/{item}` | – | Returns the specified configuration items. The path depth is 2 and supports wildcards. | <!-- A:REST-052 -->
| PUT | `/v1/configs/{category}/{item}` | `value` | Sets a configuration item to the supplied value. The full path is required and accepts wildcards; the first match wins. The value is either the `value` argument or a third path element, not both. | <!-- A:REST-053 -->
| POST | `/v1/configs` | – | Updates configuration items in batch. Submit JSON matching the GET structure, at most 32 KB, with exact names; one bad item does not stop the others. | <!-- A:REST-054 -->
| PUT | `/v1/configs:load_from_flash` | – | Restores configuration from non-volatile storage. | <!-- A:REST-055 -->
| PUT | `/v1/configs:save_to_flash` | – | Saves the current configuration to non-volatile storage. | <!-- A:REST-056 -->
| PUT | `/v1/configs:reset_to_default` | – | Resets the current configuration to factory defaults without altering the flash copy. | <!-- A:REST-057 -->

A change made with PUT or POST takes effect at once and lives only in memory until `configs:save_to_flash` is called. <!-- A:REST-058 -->
The three `configs:` commands also accept one category in the path (`/v1/configs/{category}:save_to_flash`); a deeper path is answered with 400 `Path depth exceeds 1.` <!-- A:REST-059 -->

Example for `/v1/configs` (the categories differ between products and firmware versions):

```json
{
  "categories": [
    "Audio Mixer",
    "SID Sockets Configuration",
    "UltiSID Configuration",
    "SID Addressing",
    "C64 and Cartridge Settings",
    "U64 Specific Settings",
    "Clock Settings",
    "Network settings",
    "WiFi settings",
    "Modem Settings",
    "LED Strip Settings",
    "Data Streams",
    "Software IEC Settings",
    "User Interface Settings",
    "Tape Settings",
    "Drive A Settings",
    "Drive B Settings"
  ],
  "errors": []
}
```

Example for `/v1/configs/drive%20a%20settings`:

```json
{
  "Drive A Settings": {
    "Drive": "Enabled",
    "Drive Type": "1541",
    "Drive Bus ID": 8,
    "ROM for 1541 mode": "1541.rom",
    "ROM for 1571 mode": "1571.rom",
    "ROM for 1581 mode": "1581.rom",
    "Extra RAM": "Disabled",
    "Disk swap delay": 1,
    "Resets when C64 resets": "Yes",
    "Freezes in menu": "Yes",
    "GCR Save Align Tracks": "Yes",
    "Leave Menu on Mount": "Yes"
  },
  "errors": []
}
```

Example for `/v1/configs/drive%20a*/*bus*`:

```json
{
  "Drive A Settings": {
    "Drive Bus ID": {
      "current": 8,
      "min": 8,
      "max": 11,
      "format": "%d",
      "default": 8
    }
  },
  "errors": []
}
```

### Machine

| Method | Path | Parameters | Action |
| --- | --- | --- | --- |
| PUT | `/v1/machine:reset` | – | Sends a reset to the machine. Configuration remains unchanged. | <!-- A:REST-070 -->
| PUT | `/v1/machine:reboot` | – | Restarts the machine and re-initialises the cartridge configuration. | <!-- A:REST-071 -->
| PUT | `/v1/machine:pause` | – | Pulls the DMA line low at a safe moment, stopping the CPU while timers continue. | <!-- A:REST-072 -->
| PUT | `/v1/machine:resume` | – | Releases the DMA line so the CPU resumes execution. Calling it on a machine that is not paused is not an error. | <!-- A:REST-073 -->
| PUT | `/v1/machine:poweroff` | – | Powers off the machine. Ultimate 64 class only: a cartridge answers 501. Responses are not guaranteed, and no REST call turns the machine back on. Not verified on the C64 Ultimate. On the Ultimate 64 Elite II the power switch turns the machine on again, and so does a Wake-on-LAN magic packet for `wifi_mac` when `Wake On Wi-Fi` (U64 Specific Settings, default `Disabled`) is `Enabled` (public source; not verified on the C64 Ultimate). A cut and restore of outlet power starts the C64 Ultimate and the Ultimate 64 Elite II only when `Power On After Power Loss` (U64 Specific Settings, default `Off`) is `On`, because `Last State` counts a power-off as off (C64U: inferred from the Elite II control-module source, not measured; Ultimate 64 Elite II: source only, not measured). | <!-- A:REST-074 A:ULT-184 A:ULT-185 A:TOOL-069 A:TOOL-903 -->
| PUT | `/v1/machine:menu_button` | – | Toggles the Ultimate menu just like the physical button. | <!-- A:REST-075 -->
| GET | `/v1/machine:menu_screen` | – | Returns the menu screen as exactly 2000 bytes (1000 character bytes for 40 x 25 cells, then 1000 colour bytes) while a menu is on screen, and 404 otherwise. | <!-- A:REST-076 -->
| PUT | `/v1/machine:writemem` | `address`, `data` | Writes data to C64 memory through DMA using the currently selected memory map. The official guide says that a write to the 6510 I/O registers (`$0000`, `$0001`) is not possible; whether such a write reaches the CPU port is not verified. Up to 128 bytes are written; the write may not pass `$FFFF`. | <!-- A:REST-077 -->
| POST | `/v1/machine:writemem` | `address` | Writes attached binary data (up to 65,536 bytes) starting at the supplied address. The data must not wrap beyond `$FFFF`. | <!-- A:REST-078 -->
| GET | `/v1/machine:readmem` | `address`, `[length]` | Performs a DMA read and returns binary data. The length is 1 to 65,536; the default length is 256 bytes. The read may not pass `$FFFF`. | <!-- A:REST-079 -->
| GET | `/v1/machine:debugreg` | – | Reads `$D7FF` and returns the value field in hexadecimal. Ultimate 64 family (U64, Elite, Elite II, C64U; 200 measured on the C64U 1.2.1). | <!-- A:REST-080 -->
| PUT | `/v1/machine:debugreg` | `value` | Writes the hexadecimal value to `$D7FF`, then reads it back. Ultimate 64 family (U64, Elite, Elite II, C64U; not verified on the C64U). | <!-- A:REST-081 -->
| GET / POST | `/v1/machine:input` | – | Reads or injects keyboard, joystick and mouse state; Ultimate 64 class only (501 on a cartridge). The JSON format is in the official guide. | <!-- A:REST-082 -->
| GET | `/v1/machine:measure` | – | Returns a VCD capture of the cartridge bus timing, or 501 when the FPGA build does not support it (no `CAPAB_BUS_MEASURE`); the C64U 1.2.1 and the U64 `ea0ec543` answered 501 (measured). | <!-- A:REST-083 -->
| GET | `/v1/machine:heap` | – | Returns the firmware heap figures `free`, `min_ever_free` and `total`. | <!-- A:REST-084 -->

The 1000 character bytes of `machine:menu_screen` are the menu's own characters in ASCII order, not C64 screen codes: a cell holds the byte the menu printed, with bit 7 set for reverse text (on the C64U the title `ULTIMATE`), and frame graphics use `$00-$1F`. Each colour byte is the foreground in bits 0-3 and the background in bits 4-7 (`software/io/c64/screen.cc:291-297`). Measured on the C64 Ultimate 1.2.1, the Ultimate 64 Elite build `ea0ec543` and the Ultimate II+L build `bc1e47f8` with the main menu open; the firmware's own API description says "screen codes". <!-- A:REST-127 -->
On the C64 Ultimate and the Ultimate 64 the selected menu line is the only line with a non-zero background (for example `$61`). Measured on the C64U 1.2.1 and the U64 `ea0ec543`, 2026-12-04. <!-- A:REST-134 -->
On the Ultimate II+L no line has a background colour; the selected entry is the only list line with a white foreground (colour 1), the other entries are grey (12). Measured on the U2+L `bc1e47f8` in a C64U, 2026-12-04. <!-- A:REST-135 -->

A `machine:input` joystick `port` is the port before the `Joystick Swapper` setting (`U64 Specific Settings`): with it `Swapped`, fire on REST port 2 appeared on `$DC01` bit 4 (C64 port 1), with it `Normal` on `$DC00` bit 4 (C64 port 2); a keyboard tap of `a` put screen code `$01` at the cursor and left no key held (measured on a C64 Ultimate 1.2.1, 2026-12-03). <!-- A:REST-129 -->

Example for `/v1/machine:writemem`:

```text
PUT /v1/machine:writemem?address=D020&data=0504
```

This sequence writes `05` to `$D020` and `04` to `$D021`. <!-- A:REST-085 -->
`address` and `data` are hexadecimal, two characters per byte; the write is decoded through the bank configuration in force, so a write to `$D020` reaches the VIC register only while I/O is mapped in. <!-- A:REST-086 -->
`PUT machine:writemem?address=0001&data=37` answers 200 `0001-0001`, and `GET machine:readmem?address=0000&length=2` then returns `$37` at `$0001` (measured on the U64 and the C64 Ultimate 1.2.1). <!-- A:REST-136 -->
The KERNAL reset writes `$2F` to the direction register at `$0000`. <!-- A:MEM-001 -->
On the U64 build `ae97834cc` and the C64 Ultimate 1.2.1, REST `writemem` and `readmem` of `$0000-$0001` address the RAM below the 6510 port, not the port: after REST wrote `$36` to `$0001`, REST read `$36` there, while a program on the 6510 still read `$37` at `$01` and BASIC ROM at `$A000`; at `$0000` REST read `$2F` after the reset on the U64 and `$00` on the C64 Ultimate. <!-- A:REST-137 -->

### Floppy Drives

`{drive}` is `a`, `b` or `softiec`. <!-- A:REST-090 -->

| Method | Path | Parameters | Action |
| --- | --- | --- | --- |
| GET | `/v1/drives` | – | Returns information about every internal drive, including mounted images and referenced paths. | <!-- A:REST-091 -->
| PUT | `/v1/drives/{drive}:mount` | `image`, `[type]`, `[mode]` | Mounts an existing image. Valid `type` values are `d64`, `g64`, `d71`, `g71`, `d81`. Valid `mode` values are `readwrite`, `readonly`, `unlinked`. | <!-- A:REST-092 -->
| POST | `/v1/drives/{drive}:mount` | `[type]`, `[mode]` | Mounts an attached image. The optional arguments match the PUT variant. | <!-- A:REST-093 -->
| PUT | `/v1/drives/{drive}:reset` | – | Resets the selected drive. | <!-- A:REST-094 -->
| PUT | `/v1/drives/{drive}:remove` | – | Removes the mounted image from the drive; answers 403 when the disk was modified and not saved. | <!-- A:REST-095 -->
| PUT | `/v1/drives/{drive}:on` | – | Turns on the selected drive and resets it if already on. | <!-- A:REST-096 -->
| PUT | `/v1/drives/{drive}:off` | – | Turns off the selected drive. | <!-- A:REST-097 -->
| PUT | `/v1/drives/{drive}:unlink` | – | Keeps the disk in the drive but stops writing changes back to the image file. | <!-- A:REST-098 -->
| PUT | `/v1/drives/{drive}:load_rom` | `file` | Loads a 16K or 32K ROM from the Ultimate file system into the selected drive. The load is temporary. | <!-- A:REST-099 -->
| POST | `/v1/drives/{drive}:load_rom` | – | Loads an attached 16K or 32K ROM into the selected drive. The load is temporary. | <!-- A:REST-100 -->
| PUT | `/v1/drives/{drive}:set_mode` | `mode` | Changes the drive mode to `1541`, `1571`, or `1581`. The firmware also loads the corresponding ROM. Hardware that only has the 1541 answers 405. | <!-- A:REST-101 -->

Example for `/v1/drives`:

```json
{
  "drives": [
    {
      "a": {
        "enabled": true,
        "bus_id": 8,
        "type": "1581",
        "rom": "1581.rom",
        "image_file": "",
        "image_path": ""
      }
    },
    {
      "b": {
        "enabled": false,
        "bus_id": 9,
        "type": "1541",
        "rom": "1541.rom",
        "image_file": "",
        "image_path": ""
      }
    },
    {
      "softiec": {
        "enabled": false,
        "bus_id": 11,
        "type": "DOS emulation",
        "last_error": "73,U64IEC ULTIMATE DOS V1.1,00,00",
        "partitions": [
          {
            "id": 0,
            "path": "/Temp/"
          }
        ]
      }
    }
  ],
  "errors": []
}
```

### Data Streams (Ultimate 64)

| Method | Path | Parameters | Action |
| --- | --- | --- | --- |
| PUT | `/v1/streams/{stream}:start` | `ip`, `[palette]` | Starts the selected stream (`video`, `audio`, or `debug`). Supply an IP address and optional port (defaults: `video` 11000, `audio` 11001, `debug` 11002). Starting the video stream stops the debug stream. | <!-- A:REST-110 -->
| PUT | `/v1/streams/{stream}:stop` | – | Stops the selected stream (`video`, `audio`, or `debug`). | <!-- A:REST-111 -->

`palette=1` (video only) asks for runtime VIC palette packets; `palette` is accepted by public master (pull request 871, merged 2026-10-23) and not by tag `v3.15a`. <!-- A:REST-112 -->
C64 Ultimate firmware 1.2.1 answers `400` with `Function start does not have parameter palette` for video `palette=1` (measured 2026-12-04). <!-- A:REST-113 -->
`palette=0` was reported to give the same answer (issue 240; not verified). <!-- A:REST-138 -->
The Ultimate 64 Elite build `ea0ec543` (master of 2026-11-09, which reports firmware 3.15a) accepts `palette=1` for video and answers `400` `Palette must be 0 or 1 and is only valid for the video stream` for `palette=2` and for the audio stream (measured 2026-12-03). <!-- A:REST-113b -->
`ip` is an address, a host name or a multicast group; the route help names 232.0.0.0-239.255.255.255, and the streamer sends to any address from 224.0.0.0 to 239.255.255.255 as multicast and to 255.255.255.255 as broadcast. <!-- A:STRM-006 -->
The streams leave through the wired Ethernet port only (public source; not verified on the C64 Ultimate, which also has WiFi). <!-- A:REST-114 -->

### File Manipulation

| Method | Path | Parameters | Action |
| --- | --- | --- | --- |
| GET | `/v1/files/{path}:info` | – | Returns file information such as size and extension. Supports wildcards. Marked unfinished in firmware 3.11 alpha. | <!-- A:REST-120 -->
| PUT | `/v1/files/{path}:create_d64` | `[tracks]`, `[diskname]` | Creates a D64 image. Tracks default to 35; the source accepts 35 to 41 (the official guide says 35 or 40); 41 measured on the C64U and the U64, not on the U2 or the U64E2. An optional disk name overrides the header title. | <!-- A:REST-121 -->
| PUT | `/v1/files/{path}:create_d71` | `[diskname]` | Creates a D71 image with 70 tracks. An optional disk name overrides the header title. | <!-- A:REST-122 -->
| PUT | `/v1/files/{path}:create_d81` | `[diskname]` | Creates a D81 image with 160 tracks (80 on each side, 3200 blocks of 256 bytes). An optional disk name overrides the header title. | <!-- A:REST-123 -->
| PUT | `/v1/files/{path}:create_dnp` | `tracks`, `[diskname]` | Creates a DNP image. Tracks are required (1 to 255, 256 sectors per track). An optional disk name overrides the header title. | <!-- A:REST-124 -->

`{path}` is the full path on the device and must be URL encoded. <!-- A:REST-125 -->
A `create_*` call on an existing file answers 500 `FILE EXISTS`. <!-- A:REST-126 -->
