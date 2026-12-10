# Ultimate Command Interface (UCI)

**Summary:** UCI is a polled register interface at `$DF1C-$DF1F`, with the IEC device number at `$DF1B`. <!-- A:UCI-001 -->
A loaded EasyFlash `.crt` moves it to `$DE1C-$DE1F`. <!-- A:UCI-002 -->
Through it a C64 program asks the Ultimate to read and write files, open sockets, make HTTP requests, load files straight into RAM or REU, change the palette (U64 family only) and reboot. <!-- A:UCI-003 -->
It is off by default. <!-- A:UCI-004 -->
Commands are `<target> <command> <args>`; replies are data bytes plus a status string. <!-- A:UCI-005 -->
Targets: 1/2 DOS, 3 Network, 4 Control, 5 SoftwareIEC, 6 HTTP. <!-- A:UCI-006 -->
**Read when:** a game must load levels or data from the Ultimate's storage, save high scores, change the palette, use the network, or detect an Ultimate.

Sources: firmware `software/io/command_interface/`, `software/filemanager/dos.cc`, `software/io/network/network_target.cc` and the gateware `fpga/io/command_interface/vhdl_source/command_protocol.vhd` of GideonZ/1541ultimate master. Firmware 3.15a is the tag `v3.15a`; a behaviour that master has and 3.15a lacks is marked "master". Device labels: "U64 3.15a-reported" (also "measured U64") = Ultimate 64 Elite reporting firmware 3.15a, build not recorded; "U64 `ea0ec543`" = the same device on a master build that reports 3.15a but has master behaviour; "C64U 1.2.1" (also "measured C64U") = C64 Ultimate firmware 1.2.1. "Since YYYY-MM-DD" = commit date in the public master; a device can run older firmware. No statement in this file was measured on the Ultimate 64 Elite II.
No UCI version command exists: send the command and check for the unknown-command status of its target (see Status strings). <!-- A:UCI-007 -->
Docs: https://1541u-documentation.readthedocs.io/en/latest/uci/index.html. SDK (MIT licence): https://github.com/barryw/ultimate-uci-sdk. <!-- A:UCI-008 -->
The setting is `Command Interface` in `C64 and Cartridge Settings` (`Disabled` or `Enabled`); `c64_config` can set it. <!-- A:UCI-009 -->

## Registers (polled, with an optional completion IRQ)

I/O must be visible (`$01` bit 2 set) to reach the registers. <!-- A:UCI-010 -->
A loaded `.crt` decides the location (c64://ultimate/hardware, I/O area). EasyFlash CRTs of subtype 1 get `$DE1B-$DE1F` and have UCI switched on even when `Command Interface` is `Disabled`; for other EasyFlash subtypes the UCI is at `$DE1C` only in firmware master since 2026-09-29, and 3.15a ends with the UCI off (c64://ultimate/hardware, I/O area). <!-- A:UCI-011 -->
C128 std-IO CRT subtypes 1 and 2 get `$DF1C` switched on. <!-- A:UCI-012 -->
Other CRT types whose definition prohibits `$DF00-$DFFF` switch UCI off. <!-- A:UCI-013 -->
A PRG sees `$DF1C`. <!-- A:UCI-014 -->
A CRT program probes `$DE1D` and `$DF1D`. <!-- A:UCI-015 -->
The firmware slot base values are `$47` = `$DF1C`, `$07` = `$DE1C`, `$7F` = `$DFFC`. No CRT type selects `$DFFC`; the built-in SID and MUS player cartridges do. <!-- A:UCI-016 -->

| Addr | Read | Write |
|---|---|---|
| `$DF1B` | KERNAL device number of the SoftwareIEC drive: `Soft Drive Bus ID` (8-30, default 11) while `IEC Drive` = `Enabled` | - | <!-- A:UCI-017 -->
| `$DF1C` | Status | Control (bits are commands) | <!-- A:UCI-018 -->
| `$DF1D` | Identification `$C9` (`$49` while UCI interrupt pending) | Command byte | <!-- A:UCI-019 -->
| `$DF1E` | Response data byte | - | <!-- A:UCI-020 -->
| `$DF1F` | Status data byte | - | <!-- A:UCI-021 -->

Firmware 3.15a reports the bus ID at `$DF1B` also when `IEC Drive` = `Disabled`. <!-- A:UCI-240 -->
Public 1541ultimate master since 2026-09-23 (not in 3.15a; in the bench U64 build `ea0ec543`) has `IEC Drive` = `UCI Only`, `Enabled`, `Disabled`: `UCI Only` keeps the bus ID at `$DF1B`, `Disabled` sets it to 31. Not verified on the C64U, whose firmware is not public. <!-- A:UCI-239 -->

Control (write, literal values only):
- `$01` PUSH_CMD. <!-- A:UCI-022 -->
- `$02` DATA_ACC (release block). <!-- A:UCI-023 -->
- `$04` ABORT. <!-- A:UCI-024 -->
- `$08` CLR_ERR. <!-- A:UCI-025 -->
- `$20` IRQ on completion (gateware since 2026-03-08). <!-- A:UCI-026 -->
  It is latched only together with PUSH_CMD, so write `$21`. <!-- A:UCI-027 -->
  It asserts IRQ, not NMI, while STATE is data-last or data-more. <!-- A:UCI-028 -->
  A read of `$DF1E` or `$DF1F`, or DATA_ACC, clears it. <!-- A:UCI-029 -->
  `$DF1D` reads `$49` while it is asserted. <!-- A:UCI-030 -->
- `$80` DMA freezes the C64 bus at once and `$40` TRIGGER freezes it at the next write to `$FF00`; both are latched only with PUSH_CMD and released when the command is done. <!-- A:UCI-031 -->
  Neither is a speed-up for UCI transfers: 40 ECHO commands of 800 bytes took the same time with PUSH_CMD `$01` and `$81` (ratio 1.0008, about 82,100 cycles per ECHO; measured C64U 1.2.1, other devices not verified). <!-- A:UCI-032 -->

Status (read; `fpga/io/command_interface/vhdl_source/command_protocol.vhd:54-61,131-170`):
- bit0 CMD_BUSY (new command pending; poll STATE, not this bit), bit1 DATA_ACC, bit2 ABORT_P. <!-- A:UCI-033 -->
- bit3 ERROR: set by PUSH_CMD while STATE was not idle; cleared by writing `$08`. <!-- A:UCI-034 -->
- bits 4-5 STATE: `$00` idle, `$10` busy, `$20` data-last, `$30` data-more. <!-- A:UCI-035 -->
- bit6 STAT_AV (byte at `$DF1F`), bit7 DATA_AV (byte at `$DF1E`); both are set only in a data state and while ABORT_P is clear. <!-- A:UCI-036 -->

## Exchange

1. Wait STATE = idle. 2. Write command bytes to `$DF1D` (target first). 3. Write `$01` to `$DF1C`. 4. Poll until STATE leaves busy. <!-- A:UCI-037 -->
5. Read `$DF1E` while DATA_AV, then `$DF1F` while STAT_AV. 6. Write `$02`. data-last returns to idle; data-more returns to busy for another block (back to 4). <!-- A:UCI-038 -->

- Never read-modify-write `$DF1C` (reads return status, not control). No `inc`/`ora`/`asl` on it. <!-- A:UCI-039 -->
- Use absolute addressing for UCI/REU registers. A read of `$DF1E` or `$DF1F` advances the response or status pointer. <!-- A:UCI-040 -->
  Indexed stores do a dummy read: `sta $DC00,x` with X = `$0D` cleared a pending CIA 1 flag, `sta $DBFF,x` with X = `$0E` (page crossing, dummy read at `$DB0D`) did not (measured C64U 1.2.1, U64 `ea0ec543` and VICE 3.10). <!-- A:CPU-001 -->
- Only a command whose first byte has bit 7 set (no-reply flag, e.g. `$84 $05`) has no data phase: the firmware returns STATE to idle. <!-- A:UCI-041 -->
  A zero-length PUSH_CMD ends in data-last with no bytes; write `$02`. <!-- A:UCI-042 -->
  REBOOT (`04 06`) restarts the C64, so the program does not see the end of the exchange. <!-- A:UCI-043 -->
- Target = first byte `& $0F`. <!-- A:UCI-044 -->
  Second byte = command; `$01` is IDENTIFY on every implemented target (SoftwareIEC answers `$05` when `IEC Drive` is `Disabled`). <!-- A:UCI-045 -->
  Unimplemented targets answer IDENTIFY with `NO TARGET` and any other command with `21,UNKNOWN COMMAND`. <!-- A:UCI-046 -->
- Limits: command 895 bytes. The buffer holds 896; a byte beyond the 895th is written to the last position and is not counted, so it is lost without an error. <!-- A:UCI-047 -->
  For WRITE_SOCKET `03 11 <h>` that leaves at most 892 payload bytes, and a longer write is silently cut, which desynchronises a framed stream such as port 64 (measured U64 build `ea0ec543`: 892 payload bytes arrive, a 897-byte command is cut to 895). <!-- A:UCI-048 -->
  Response block 895 bytes, status 255 bytes. Bound every read loop by these sizes. <!-- A:UCI-049 -->
- Strings in network commands need no terminator: the firmware appends one. <!-- A:UCI-050 -->
  The file name of LOAD_CONFIG (`04 50`) and of U64_SAVEMEM (`04 0F`) must end with `$00`: the firmware does not append a terminator, so the name is followed by whatever the previous command left in the command buffer. <!-- A:UCI-051 -->
  Without `$00` LOAD_CONFIG answered `88,CANNOT OPEN CONFIG FILE` for an existing file in 5 of 5 calls (after an ECHO of 600 bytes) and `00,OK` in 5 of 5 calls with it, measured on the C64U 1.2.1 and on the U64 `ea0ec543`, 2026-12-04. <!-- A:UCI-052 -->
  Names and URLs are ASCII: convert from PETSCII. <!-- A:UCI-053 -->
  cc65 string literals arrive case-swapped (not verified). <!-- A:TCH-001 -->
- Stuck interface (data-more after an abandoned read): write `$02` until STATE < data-last, then `$04`, then `$08`. Do this at startup too (a crashed program can leave half-written command bytes). <!-- A:UCI-054 -->
  Then poll `$DF1C` bit 2 (ABORT_P) until it clears, for at most 50 frames (1 s PAL), before sending the next command; if it stays set, report a recovery failure (not verified). <!-- A:UCI-054d -->
  Immediately after the sequence STATE can be idle and ERROR clear while `$DF1C` still reads `$04` (ABORT_P set) (measured C64U 1.2.1 and U64 `ea0ec543`). <!-- A:UCI-054b -->
  After an abandoned multi-block READ_DIR (107 entries, STATE data-more) the sequence left `$DF1C` at `$16` (STATE busy, ERROR clear); the next IDENTIFY answered normally and `$DF1C` then read `$00` (measured C64U 1.2.1). A loop that waits for idle after the sequence needs a deadline. <!-- A:UCI-054c -->
- The firmware sets no timeout that the C64 can see. Network and HTTP commands wait for the remote side. <!-- A:UCI-055 -->
  Bound every poll loop with a deadline from the jiffy clock (`$A0-$A2`, advanced 60 times per second by the KERNAL IRQ from CIA 1). <!-- A:KRN-001 -->
  The jiffy clock keeps its rate under turbo: 601 or 602 jiffies in 10 s at 1 MHz and at the top speed (48 MHz on the U64, 64 MHz on the C64U), three runs each (measured C64U 1.2.1 and U64 `ea0ec543`, 2026-12-04). A loop counter ran 63.89 times as fast at 64 MHz as at 1 MHz on the C64U and 47.61 times as fast at 48 MHz on the U64: 63 or 47 cycles per phi2 plus the smaller share of the fixed-cycle KERNAL IRQ. <!-- A:ULT-001 -->
- One command in flight; an IRQ handler may run but must not use UCI. <!-- A:UCI-056 -->
  During SoftwareIEC loads and U64_SAVEMEM the machine is halted (music and raster IRQs stop). <!-- A:UCI-057 -->
- A C64 reset aborts the command in flight and closes all network sockets (`command_intf.cc:46-53,185-190`; sockets closed since 2026-08-29). <!-- A:UCI-058 -->
  A C64 reset frees all HTTP header and body handles (`http_target.cc:1141-1144`; master since 2026-10-04, not in 3.15a, and the official HTTP document says handles survive a reset). Measured: freed on U64 `ea0ec543` and U2+L `bc1e47f8`, kept on C64U 1.2.1 (Target 6). <!-- A:UCI-059 -->
  The DOS targets keep their current directory; master since 2026-11-22 also closes the open file at a C64 reset, 3.15a keeps it open. <!-- A:UCI-060 -->
  Measured: after a REST reset, READ_DATA without a new OPEN still returned the file's bytes on C64U 1.2.1 and on U64 `ea0ec543`, which predates that change. <!-- A:UCI-060b -->
  At startup send DOS CLOSE_FILE (`84` = nothing open is fine). <!-- A:UCI-061 -->

## Detection

- `$DF1D & $7F = $49`: UCI on (at `$DE1D` instead when running as an EasyFlash CRT). <!-- A:UCI-062 -->
  One read is not enough: with UCI off the read returns whatever was last on the bus (UCI-063b), so it can match by chance. Read `$DF1D` many times in a row (for example 256 reads, every one `$49` after `and #$7F`) and then send IDENTIFY with a deadline before relying on UCI. <!-- A:UCI-238 -->
  Anything else: absent or off. With UCI off the Ultimate does not drive `$DF1D`, so the value read is open bus (the Ultimate's own REU does not drive `$DF18-$DF1F` either). Tell the user to enable `Command Interface`. <!-- A:UCI-063 -->
  Measured with UCI off (4096 reads each): `$DF1D` was never `$C9` or `$49`; the values are whatever was last on the bus, so their distribution depends on the run (runs of 2026-12-04: VICE 3.10 87 % `$00`, 11 % `$FF`; C64U 1.2.1 41 % `$44`, 35 % `$00`; U64 `ea0ec543` 81 % `$00`, 10 % `$FF`); `$DF1B` and `$DF1C` are not driven either: 256 reads of each returned 18 and 12 different values on the C64U 1.2.1 (`$11`, `$12`, `$20`, `$44`, `$55` and others), 4 and 4 on the U64 `ea0ec543` (`$00`, `$0D`, `$FF` and one other) and `$00` and `$FF` in VICE 3.10, so no value is guaranteed. <!-- A:UCI-063b -->
- Then IDENTIFY (`<target> 01`) once per target used; `NO TARGET` = absent. <!-- A:UCI-064 -->
- Unlock by program: cartridge software can switch the UCI on without the menu setting: write `$AB` to `$D038`, then `$CD` to `$D036` with no other access in between, wait (the firmware needs an interrupt to act; the firmware cartridge that uses it loops about 65,000 times), then expect `$DF1D` = `$C9` (source `software/6502/megabyter/megabyter.tas:69-75,342-350`, the 3.15 release notes in the 1541u-documentation repository (`howto/release_3.15.md:52`)). <!-- A:UCI-065 -->
  The enabling fix `8596576fc` is contained in the tag `v3.15a`, not in `v3.15`, although the 3.15 release notes list the unlock. <!-- A:UCI-066 -->
  From a PRG the result depends on the firmware: on C64U 1.2.1 the sequence switched the UCI on (`$DF1D` = `$C9` in 4096 of 4096 reads) while the `Command Interface` setting still read `Disabled`; on U64 `ea0ec543` `$DF1D` stayed open bus (measured). The 3.15a release was not measured. A program must not rely on it; detect UCI and tell the user to enable `Command Interface`. <!-- A:UCI-067 -->

## Status strings

| Form | Used by | Success |
|---|---|---|
| `NN,TEXT` | DOS, Network, Control; SoftwareIEC CLOSE and CHKOUT | `00,OK`; DOS READ_DATA blocks, FREEZE and REBOOT send no status bytes | <!-- A:UCI-068 -->
| `NNN TEXT` | HTTP target errors | `000 OK`; after an exchange: server response line plus headers (up to 255 bytes) | <!-- A:UCI-069 -->
| 1 binary byte (LOAD_EX: 3 bytes) | SoftwareIEC LOAD, SAVE, partition commands; CHKIN after the first block | `$00` | <!-- A:UCI-070 -->
| bare text (`DISK IS FULL`, `WRITE PROTECTED`, ...) | DOS filesystem failures | non-digit first char = failure | <!-- A:UCI-071 -->

Codes mean different things per target, so key on target plus code. <!-- A:UCI-072 -->
The unknown-command status differs per target: `21,UNKNOWN COMMAND` on DOS, Network and Control, `$04` on SoftwareIEC, `400 BAD COMMAND` on HTTP. <!-- A:UCI-073 -->

| Target | Codes |
|---|---|
| DOS | `01` dir empty, `02` request truncated, `81` NOT IN DATA MODE, `82` file not found, `83` no such directory, `84` no file to close, `85` no file open, `86` can't read directory, `87` internal error, `88` no information (defined, not returned by the pinned source), `89` not a disk image, `90` drive not present, `91` incompatible image, `98` function prohibited (defined, not returned by the pinned source), `99` not implemented | <!-- A:UCI-074 -->
| Network | `01` connection closed by host, `02,NO DATA: <errno>`, `03` more data not supported, `04,DATAGRAM TRUNCATED: <n>`, `11,ERROR ON CONNECT: <errno>`, `12,SEND ERROR` / `ERROR ON CLOSE`, `81` invalid params, `82` parameter out of range (READ_SOCKET length above 1472), `83` interface not available, `84` unresolved host, `85` error opening socket, `86` internal error | <!-- A:UCI-075 -->
| Control | `81` invalid params, `82` errors on track, `83` not in data mode, `84` REU not enabled, `85` REU file cannot be opened, `86` REU offset > size (not saved), `87,DISK ERR: ...` (U64_SAVEMEM), `88` cannot open config file, `89` config file had errors, `8A,MENU NOT RELEASED` (REBOOT; master since 2026-11-25) | <!-- A:UCI-076 -->

## Target 1 and 2: DOS (files, directories, images, REU files, clock)

Instances 1 and 2 are independent (own current directory, own open file): use 2 for a second stream. <!-- A:UCI-077 -->
`/Temp` is a RAM file system, lost at power-off. <!-- A:UCI-078 -->
Volume names depend on the device and port (the measured U64 named its USB stick `USB2`): list the root with CHANGE_DIR `/`, OPEN_DIR, READ_DIR and use the names returned. <!-- A:UCI-079 -->

| Cmd | Name | Args | Reply |
|---|---|---|---|
| 01 | IDENTIFY | - | `ULTIMATE-II DOS V1.2` | <!-- A:UCI-080 -->
| 02 | OPEN_FILE | `<attrib> <name>` | status; a second OPEN closes the file opened before it (master since 2026-11-22) | <!-- A:UCI-081 -->
| 03 | CLOSE_FILE | - | status | <!-- A:UCI-082 -->
| 04 | READ_DATA | `<len:16>` little-endian | data in blocks of 512 bytes; the last block is shorter or ends `len`; no status bytes on success | <!-- A:UCI-083 -->
| 05 | WRITE_DATA | `00 00 <data>` | data starts at byte 4; up to 891 bytes per command, but on a USB drive a command must not cover a whole 512-byte sector of the file (see below) | <!-- A:UCI-084 -->
| 06 | FILE_SEEK | `<pos:32>` little-endian | status | <!-- A:UCI-085 -->
| 07 | FILE_INFO | - | info record of open file | <!-- A:UCI-086 -->
| 08 | FILE_STAT | `<name>` | info record; `82` if missing | <!-- A:UCI-087 -->
| 09-0B | DELETE / RENAME / COPY_FILE | `<name>` / `<old> 00 <new>` / `<src> 00 <dst>` | status | <!-- A:UCI-088 -->
| 11 | CHANGE_DIR | `<dir>` | `.`/`..` work; also enters .D64 etc. so OPEN_FILE reads inside the image | <!-- A:UCI-089 -->
| 12 | GET_PATH | - | path | <!-- A:UCI-090 -->
| 13 | OPEN_DIR | - | `01` if empty; snapshots the directory | <!-- A:UCI-091 -->
| 14 | READ_DIR | - | one block per entry: `<attrib> <long name>`; last carries `00,OK` | <!-- A:UCI-092 -->
| 16 | CREATE_DIR | `<dir>` | status | <!-- A:UCI-093 -->
| 15 / 17 | COPY_UI_PATH / COPY_HOME_PATH | | 15 answers `99`; 17 copies the home path | <!-- A:UCI-094 -->
| 21 | LOAD_REU | `<addr:32> <len:32>` (little-endian) | file to REU from open file, no C64 involvement; text `$xxxxxx BYTES LOADED TO REU $xxxxxx` (space-padded hex, 35 bytes) | <!-- A:UCI-095 -->
| 22 | SAVE_REU | `<addr:32> <len:32>` (little-endian) | REU to open file; text `$xxxxxx BYTES SAVED FROM REU $xxxxxx` (36 bytes) | <!-- A:UCI-096 -->
| 23 | MOUNT_DISK | `<id> <image>` | id = IEC address of a powered drive, 0 = last mounted drive (drive A if none); no match: `90` | <!-- A:UCI-097 -->
| 24 / 25 | UMOUNT / SWAP_DISK | `<id>` | | <!-- A:UCI-098 -->
| 26 | GET_TIME | `[fmt]` | 19 bytes `yyyy/mm/dd hh:mm:ss` (fmt 1: weekday prefix, 23 bytes) | <!-- A:UCI-099 -->
| 27 | SET_TIME | `<y-1900> <mon> <day> <h> <min> <s>` | message length 8, else status `21` and reply = the length as two digits; sets the Ultimate clock and the RTC chip, then replies weekday and time (23 bytes) | <!-- A:UCI-100 -->
| 41 / 42 | LOAD_INTO_RAMDISK / SAVE_RAMDISK | | RAM disk image transfer (not for games) | <!-- A:UCI-101 -->
| F0 | ECHO | any bytes | returns the command bytes: liveness and throughput test | <!-- A:UCI-102 -->

**WRITE_DATA corrupts whole sectors on USB (firmware defect).** `DOS_CMD_WRITE_DATA` passes a pointer into the command interface buffer (`CMD_IF_RAM_BASE`, I/O space) to `file->write`. <!-- A:UCI-103 -->
When one write covers a complete, 512-byte-aligned sector of the file, FatFS hands that buffer unchanged to the block device. <!-- A:UCI-104 -->
On USB, `UsbScsi::write` calls `exec_command`, which reaches `UsbBase::bulk_out`; that function gives the pointer to a DMA engine that reads SDRAM, not the command interface RAM. The sector is then written from other memory. <!-- A:UCI-105 -->
Parts of a write that fall inside a sector are copied by the CPU first and are correct. <!-- A:UCI-106 -->
The status is `00,OK`, so the program cannot see the error. Measured on a U64 (3.15a, build ea0ec543) with a file on a USB drive, one `WRITE_DATA` per file, data compared after reading it back over FTP. The C64U 1.2.1 measurement of issue 238 (2026-11-30, same method) covers 508, 512 and 891 data bytes only: 508 correct, 512 and 891 with bytes 0-511 wrong and the rest correct (no count of wrong bytes given). The table gives the U64 figures; a wrong byte is one that differs from the data sent, and 3 of the 512 replaced bytes equal the test data (byte i = 7i+3 mod 256) by chance: <!-- A:UCI-107 -->

| Writes | Wrong bytes | Where |
|---|---|---|
| 100, 508 or 511 data bytes | 0 | - | <!-- A:UCI-108 -->
| 512 data bytes (516-byte command) | 509 of 512 | offsets 0-511 | <!-- A:UCI-109 -->
| 600 or 891 data bytes in one command | 509 | offsets 0-511; the rest is correct | <!-- A:UCI-110 -->
| 300 + 300, or 508 + 508, in two commands | 0 | no write covers a whole sector | <!-- A:UCI-111 -->
| 891 + 891 | 1,020 | the sectors at file offsets 0 and 1024 | <!-- A:UCI-112 -->
| 512, then 100 in a second command | 509 | offsets 0-511 (the first command covers sector 0) | <!-- A:UCI-113 -->
| 100, then 512 in a second command | 0 | the second write starts at offset 100, so it covers no whole aligned sector | <!-- A:UCI-114 -->

The wrong content was the same in every file and is not the data sent. It starts `3a e8 3e 10 17 00 80 80` on the U64 (reported, issue 238) and `13 05 09 00 83 a7 07 07` on the C64U 1.2.1 (build 31687dbd, 2026-12-10; data sizes 512, 600 and 891). <!-- A:UCI-115 -->
Measured again on USB with one `WRITE_DATA` of 600 bytes: bytes 0-511 of the file were wrong (508 of 512 on C64U 1.2.1, 509 on U64 `ea0ec543`) and bytes 512-599 correct; two writes of 508 bytes were correct on both. <!-- A:UCI-115b -->
The RAM disk `/Temp` is not affected (100 to 891 data bytes were all correct; a 600-byte write was correct on both devices): its block device (`BlockDevice_Ram::write`) copies the sector with `memcpy`, which the CPU can read from the command interface buffer. <!-- A:UCI-116 -->
SD cards should not be affected either: `sdio_write_block` sends each sector to the SPI data register in a CPU loop, without DMA. This follows from the source; no SD card was available to measure it (none was fitted in either device). <!-- A:UCI-117 -->
The safe rule: keep a `WRITE_DATA` to 508 data bytes or fewer, or make sure no single command spans a complete aligned 512-byte sector of the file (for example, write 300 bytes per command). <!-- A:UCI-118 -->
This is a firmware defect and not a documented limit; once firmware fixes it, the rule is no longer needed. Do not read the 895-byte command limit as a safe write size. The official DOS document suggests 512 bytes per WRITE_DATA, which triggers the defect on USB. <!-- A:UCI-119 -->

- OPEN attrib bits: `$01` read, `$02` write, `$04` create new (fails with `FILE EXISTS` when the file exists), `$08` create always (truncates an existing file; writing `ABC` over a longer file left 3 bytes, measured C64U 1.2.1 and U64 `ea0ec543`). <!-- A:UCI-120 -->
  Read `$01`; create a new file `$06`; write or overwrite `$0A` (the official document gives `$0E`, which fails with `FILE EXISTS` when the file exists, in the pinned source and measured C64U 1.2.1 and U64 `ea0ec543`). <!-- A:UCI-121 -->
  Always CLOSE before opening another file. <!-- A:UCI-122 -->
- Info record: size:32, FAT date:16, FAT time:16, ext 3, attrib 1, name (reply length minus 12; the name is cut at 63 characters). <!-- A:UCI-123 -->
  READ_DIR attrib: `$01` read-only, `$02` hidden, `$04` system, `$08` volume, `$10` directory, `$20` archive. <!-- A:UCI-124 -->
- A directory walk is one live exchange: no other command until it ends, or abort. <!-- A:UCI-125 -->
- LOAD_REU/SAVE_REU: addr uses bits 23-0, len bits 24-0; `addr + len` above 16 MB is cut to the end with status `02,REQUEST TRUNCATED`. <!-- A:UCI-126 -->
  The command addresses a 16 MB REU whatever `REU Size` says (the official document: "assumes a 16 MB REU configuration"). With `REU Size` 512 KB, LOAD_REU to `$080000` answered `$000010 BYTES LOADED TO REU $080000`; the C64 saw the data only after `REU Size` was set to 16 MB (measured C64U 1.2.1 and U64 `ea0ec543`). <!-- A:UCI-127 -->
  One command moves up to 16 MB minus addr. <!-- A:UCI-128 -->
  A load stops on ABORT (status `02`); a save always runs to the end. See c64://ultimate/reu. <!-- A:UCI-129 -->

## Target 3: Network (client only)

Command numbers are hexadecimal: READ_SOCKET is `$10` (`03 10`) and WRITE_SOCKET is `$11` (`03 11`), not decimal 10 and 11 (`03 0B` is not a command and answers `21,UNKNOWN COMMAND`). <!-- A:UCI-130 -->

| Cmd (hex) | Name | Args | Reply |
|---|---|---|---|
| 01 | IDENTIFY | - | `ULTIMATE-II NETWORK INTERFACE V1.0` | <!-- A:UCI-131 -->
| 02 | GET_INTERFACE_COUNT | - | count | <!-- A:UCI-132 -->
| 03 | SET_INTERFACE | - | not implemented (the handler is commented out in the source): answers `21,UNKNOWN COMMAND` | <!-- A:UCI-133 -->
| 04-06 | GET_NETADDR / GET_IPADDR / SET_IPADDR | `<if> [12 bytes]` | MAC (6); IP, mask, gateway (4 each) | <!-- A:UCI-134 -->
| 07 | OPEN_TCP | `<port:16> <host or IP>` | socket handle | <!-- A:UCI-135 -->
| 08 | OPEN_UDP | `<port:16> <host or IP>` | handle (connected socket) | <!-- A:UCI-136 -->
| 09 | CLOSE_SOCKET | `<h>` | status | <!-- A:UCI-137 -->
| 0A | OPEN_UDP_LOCAL (master since 2026-12-04) | `<remote port:16> <local port:16> <host or IP> [$00]` | handle, bound local port:16 | <!-- A:UCI-243 -->
| 10 | READ_SOCKET | `<h> <len:16>` | `<count:16>` then payload | <!-- A:UCI-138 -->
| 11 | WRITE_SOCKET | `<h> <data>` | 2-byte count sent | <!-- A:UCI-139 -->

- OPEN_TCP and OPEN_UDP resolve host names themselves. <!-- A:UCI-140 -->
  Interfaces are numbered from 0; query each with GET_IPADDR and use one whose IP is not `0.0.0.0`. <!-- A:UCI-141 -->
- READ_SOCKET on a socket with nothing waiting, by source: v3.11 does not wait, v3.12 waits about 4 s, v3.12a to 3.15a wait 40 ms; each then returns `02,NO DATA: <errno>`. <!-- A:UCI-242 -->
  The C64U 1.2.1 waits as well: TCP 39.6 to 40.4 ms, UDP 37.6 to 40.1 ms, status `02,NO DATA: 11` with the count bytes `$FFFF`; U64 `ea0ec543` gave TCP 39.7 to 41.6 ms and UDP 37.7 to 39.9 ms (five runs each). <!-- A:UCI-142b -->
  Master since 2026-12-03 (not in 3.15a or C64U 1.2.1) answers at once with the same status. <!-- A:UCI-143 -->
  Do not issue READ_SOCKET inside the frame loop unless data is known to be waiting: push the command and poll the status register once per frame, or read every few frames. How to wait so that one program works with and without the 40 ms wait: c64://ultimate/networking, "Waiting for socket data". <!-- A:UCI-144 -->
  The source (since 2026-08-27, in 3.15a) accepts up to 1472 bytes per read and returns them in several reply blocks; a longer request gives `82`; a UDP datagram longer than the request gives `04,DATAGRAM TRUNCATED: <n>`. <!-- A:UCI-145 -->
  Request at most 512 bytes so that older firmware answers in one block. <!-- A:UCI-146 -->
- After `01,CONNECTION CLOSED BY HOST` the handle is already released. <!-- A:UCI-147 -->
- OPEN_TCP blocks until the connection is made or fails; open sockets before the game loop, behind a status screen. <!-- A:UCI-148 -->
  Connecting to the device's own address depends on the firmware. C64 Ultimate firmware 1.1.0 refused it (`11,ERROR ON CONNECT: 113` for its IP, `118` for `127.0.0.1`; RunStopRestored, issue 239, not verified: no 1.1.0 device). <!-- A:UCI-149 -->
  C64U 1.2.1 (build 31687dbd, 2026-12-10) accepts both: OPEN_TCP to the device's own IP, `127.0.0.1` or `localhost`, port 80, returns a handle, and WRITE_SOCKET/READ_SOCKET carry an HTTP exchange with the device's own REST API (`GET /v1/info` returned `HTTP/1.1 200 OK` and the JSON body; port 21 answers the FTP greeting `220`). After the HTTP response CLOSE_SOCKET answers `12,ERROR ON CLOSE: 9` (handle already released); on port 21 it answers `00,OK`. <!-- A:UCI-150 -->
  The next READ_SOCKET answers `01,CONNECTION CLOSED BY HOST` and CLOSE_SOCKET then answers `12,ERROR ON CLOSE: 9`, because the handle is already released (U64 build `ea0ec543`). <!-- A:UCI-151 -->
  The HTTP target (`06`) reaches `http://127.0.0.1/v1/info` as well (about 54 ms median, 53 to 63 ms, on the U64 build `ea0ec543`). <!-- A:UCI-152 -->
  The public source builds lwIP with `LWIP_NETIF_LOOPBACK` set, which loops a packet addressed to the interface's own IP back into the stack. <!-- A:UCI-153 -->
  Do not rely on this on older firmware. As a precaution (not tested), keep such a request away from REST calls that reset or power off the same machine. <!-- A:UCI-154 -->
  Timing of the call (measured U64 build `ea0ec543`, CIA 2): `03 07 50 00 "192.0.2.1"` (TEST-NET-1, no host answers) returned `11,ERROR ON CONNECT: 113` after 18.0 to 18.3 s (3 runs). <!-- A:UCI-155 -->
  `03 07 50 00 "h6-nohost.invalid"` returned `84,UNRESOLVED HOST` within 50 ms (9 to 12 ms in 5 runs with this LAN's resolver). <!-- A:UCI-156 -->
- 16 sockets (`NET_MAX_SOCKETS`), all closed at a C64 reset. <!-- A:UCI-157 -->
  UCI has no inbound listener: a UCI socket cannot accept a connection. <!-- A:UCI-158 -->
  OPEN_UDP makes a connected socket, so datagrams from any other address or port are dropped (after the datagram from the opened peer arrived, 0 of 100 datagrams from another port of the same host were delivered; other source addresses not tried; measured U64 build `ea0ec543`). <!-- A:UCI-159 -->
  Inbound paths that do exist are the ACIA modem listener and writes from a peer to TCP port 64; see c64://ultimate/networking. <!-- A:NET-001 -->
  With 3.15a or C64U 1.2.1, multiplayer through UCI alone needs a relay or a peer that writes through port 64; with `OPEN_UDP_LOCAL` (master) two devices that know each other's address and agree on ports can send UDP to each other directly. <!-- A:UCI-248 -->
- `OPEN_UDP_LOCAL` is in public master since 2026-12-04 (merge `125b90bdc` of pull request 1016), not in 3.15a, which answers `21,UNKNOWN COMMAND`; C64U 1.2.1 does not have it either. Not measured on a master build. <!-- A:UCI-247 -->
  A TCP listen command is requested in issue 1136 and not implemented. <!-- A:UCI-162 -->
- Wire: `03 07 <portlo> <porthi> <host>`; `03 10 <h> 00 02` reads 512. <!-- A:UCI-163 -->

### OPEN_UDP_LOCAL (`$0A`, public master since 2026-12-04)

- Message: `03 0A <remote lo> <remote hi> <local lo> <local hi> <host> [00]`; the host is an IPv4 address or a name of 1 to 253 bytes, with at most one trailing `$00` and nothing after it. <!-- A:UCI-243 -->
- Local port 0 takes any free port. The reply is 3 bytes: socket handle, bound local port low, high. READ, WRITE and CLOSE work on the handle as on an OPEN_UDP socket, and a C64 reset closes it and frees the port. <!-- A:UCI-243 -->
- The socket is bound and then connected, so it receives only from the given remote address and port. <!-- A:UCI-243 -->
- Checks in this order: no-reply bit or malformed command `81,INVALID PARAMS`; remote port 0 `82,PARAMETER(S) OUT OF RANGE`; local port 64, 68 or 53248 `89,PORT IN USE` (reserved for firmware services, whether they run or not); unresolved host `84`; no socket `85`; local port taken `89,PORT IN USE`, other bind failure `85`; connect failure `11,ERROR ON CONNECT: <errno>`; bound port not readable `86`. A refused open returns no data. <!-- A:UCI-244 -->
- Support probe without side effects: `03 0A 00 00 00 00 30` (remote port 0, host `0`) answers `82` where the command exists and `21,UNKNOWN COMMAND` where it does not. An empty host answers `81` instead. <!-- A:UCI-245 -->
- Host `0.0.0.0` (with a non-zero remote port) gives a receive-only socket: it accepts datagrams from any address whose source port is that remote port, including broadcasts; WRITE answers `12,SEND ERROR: <errno>` with reply `FF FF` and sends nothing. <!-- A:UCI-246 -->
- The same change raises the lwIP UDP control block pool from 8 to 12; firmware services use some of them, and an open without a free one fails, so close sockets you no longer need. <!-- A:UCI-249 -->

## Target 4: Control

| Cmd | Name | Args | Notes |
|---|---|---|---|
| 01 | IDENTIFY | - | `CONTROL TARGET V1.1` | <!-- A:UCI-164 -->
| 05 | FREEZE | - | opens the Ultimate menu; send as no-reply `84 05` | <!-- A:UCI-165 -->
| 06 | REBOOT | - | reboots the C64 (`MENU_C64_REBOOT`); no status bytes on success, `8A,MENU NOT RELEASED` when the menu cannot be released (master since 2026-11-25) | <!-- A:UCI-166 -->
| 03 | FINISH_CAPTURE | - | ends a tape capture (not for games) | <!-- A:UCI-167 -->
| 08 / 09 | LOAD_REU / SAVE_REU | `<3+ filler bytes>` | no filename is read: `08` loads the file set in `REU Preload Image` into the REU at `REU Preload Offset` (up to `REU Size` minus offset; needs `RAM Expansion Unit` Enabled, `REU Preload` may be Disabled); `09` writes the REU back to that file (an existing file is renamed `.bu`). Reply: 4-byte little-endian result (bytes moved; -1 file error, -2 REU disabled; for `09` -3 offset past `REU Size`; for `08` an offset past `REU Size` moves 0 bytes with status `00`) plus the upper-case log text; statuses `81` (command shorter than 5 bytes), `84`, `85`, `86` for `09` only. DOS `21`/`22` take any file and offset | <!-- A:UCI-168 -->
| 0F | U64_SAVEMEM | `[<filename>]` | U64 family; saves the 64 KB RAM to the file (default `/temp/c64_memory.bin`) with the C64 halted; status `00,OK` or `87,DISK ERR: <text>` | <!-- A:UCI-169 -->
| 28 | GET_HWINFO | `[sub]` | 0 (or omitted) = product string; 1 = SID decoder list (count, 5 bytes each; c64://ultimate/multisid); other: `81` | <!-- A:UCI-170 -->
| 11 | DECODE_TRACK | | disk track tool (not for games) | <!-- A:UCI-171 -->
| 12 | ENCODE_TRACK | | defined, not implemented: answers `21,UNKNOWN COMMAND` | <!-- A:UCI-172 -->
| 20 | EASYFLASH | | EasyFlash sector tool (not for games) | <!-- A:UCI-173 -->
| 29 | GET_DRVINFO | `[mode]` | count, then 3 bytes per drive: type (`00` 1541, `01` 1571, `02` 1581, `0F` SoftwareIEC, `50` printer), IEC address (mode 1 or omitted: effective address; 0: configured address), power `00`/`01` | <!-- A:UCI-174 -->
| 30-35 | drive A/B power | - | `30` A on, `31` A off, `32` B on, `33` B off, `34`/`35` read power (`off`/`on `) | <!-- A:UCI-175 -->
| 40 | GET_RAMDISKINFO | | RAM disk info (not for games) | <!-- A:UCI-176 -->
| 50 | LOAD_CONFIG | `[<filename>]` | applies a `.cfg` (rule below); measured C64U and U64; not in the firmware tag `v3.15`, in `v3.15a` | <!-- A:UCI-177 -->
| 51 | GET_PALETTE | - | 48 bytes: 16 x R,G,B; message length must be 2 | <!-- A:UCI-178 -->
| 52 | SET_PALETTE | 48 bytes | message length must be 50 | <!-- A:UCI-179 -->
| 53 | SET_PALETTE_COLOR | `<idx 0-15> <r> <g> <b>` | message length must be 6 | <!-- A:UCI-180 -->
| 54 | RESET_PALETTE | - | restores the built-in default colours (`default_colors`); message length must be 2 | <!-- A:UCI-181 -->

Not available: reset without reboot, run PRG, change CPU speed, single config get/set, SID/mixer control except by LOAD_CONFIG, input injection, power off. READ_RTC `02` answers `21`. <!-- A:UCI-182 -->

**Palette `$51-$54`** (U64 family only, `#ifdef U64` in `control_target.cc:254-305`; U2 family answers `21`; public master since 2026-09-03, in `v3.15a`; a wrong length gives `81,INVALID PARAMS`): <!-- A:UCI-183 -->
each channel is one byte, the palette is applied to the whole display at once, and it is kept in RAM only (nothing is saved). <!-- A:UCI-184 -->
`04 53` and `04 54` measured U64. <!-- A:UCI-185 -->
On an idle C64U 1.2.1 (build 31687dbd, 2026-12-10) a palette command takes a mean of 0.37 ms (SET_PALETTE, including sending the 50 bytes) and 0.29 ms (GET_PALETTE) at 64 MHz, and 2.54 and 5.3 ms at 1 MHz; not measured under REST load. U64 (3.15a-reported) under 65 to 70 REST requests per second: up to about 10 ms (maintainer report, not verified); idle U64 figures: c64://ultimate/upic. <!-- A:UCI-186 -->
The command is blocking, so a program still issues it as a non-blocking step (push the command, check the status once per frame, one command in flight) or under a fade, and never per raster line. Send `04 54` on exit. <!-- A:UCI-187 -->
Raw: `04 53 02 FF FF FF` sets colour 2 to white. See also c64://ultimate/upic. <!-- A:UCI-188 -->

**LOAD_CONFIG** (`04 50 <name>`, default `/temp/uci_config.cfg`, parser `software/userinterface/configio.cc:230-434`) is the only way a C64 program changes settings. Write the `.cfg` with the DOS target, then send the command. <!-- A:UCI-189 -->
- Format: `[Store Name]` line, then `Item=value` lines; lines starting with `#` or `;` are comments; at most 319 characters per line, item names at most 40. Only the listed items change. <!-- A:UCI-190 -->
  Enum values compare case-insensitively with spaces before and after ignored; string values are taken exactly; number items are read with `%d`. <!-- A:UCI-191 -->
  Stores: `[C64 and Cartridge Settings]` (`Command Interface`, REU items), `[U64 Specific Settings]` (`Turbo Control`, `CPU Speed`, `Badline Timing`, `System Mode`, `Palette Definition`), `[Audio Mixer]`, `[SID Addressing]`. A `.cfg` saved from the menu is a correct template. <!-- A:UCI-192 -->
- Status `00,OK`: every line applied and the changed stores effectuated. An unknown `[store]` or item is skipped, logged and still gives `00`. <!-- A:UCI-193 -->
- Status `89,CONFIG FILE HAD ERRORS` when any line has an invalid enum value, a non-number for a number item, no `=`, an empty item name, more than 319 characters, or stands outside a store section. Then no store is effectuated: the values of the valid lines are stored in RAM and take effect at the next apply of their store (a later successful LOAD_CONFIG or a menu change). <!-- A:UCI-194 -->
  U64 (3.15a, build ea0ec543): one invalid line returned `89` with reply `Line 3: Value 'BOGUS' is not a valid choice for item Vol Drive 2`, and REST showed the valid line's new value. <!-- A:UCI-195 -->
  Fix the file and send it again. Turbo example: `CPU Speed=64` is invalid on a U64 / Elite MK1 and `CPU Speed=5` on an Elite II / C64U. <!-- A:UCI-196 -->
- Status `88,CANNOT OPEN CONFIG FILE` when the file is missing (U64 3.15a, build ea0ec543) or when the name is not terminated by `$00`. <!-- A:UCI-197 -->
- Reply data = the parse log, at most 511 bytes. <!-- A:UCI-198 -->
- The file-browser load and the `run_prg` sidecar `.cfg` apply the valid lines even when other lines fail (c64://gamedev/toolchain). <!-- A:UCI-199 -->
- Changes stay in RAM: lost at power-off unless saved from the menu or with REST `configs:save_to_flash`. Example and SID use: c64://ultimate/multisid. <!-- A:REST-001 -->

## Target 5: SoftwareIEC (fast load into C64 RAM)

| Cmd | Name | Args | Reply / status |
|---|---|---|---|
| 01 | IDENTIFY | - | `SOFTWARE IEC TARGET V1.0` | <!-- A:UCI-200 -->
| 10 | LOAD_SU | `<sec> <verify> <addr:16> 00 00 <name>` | 2 bytes: file load address; if sec = 0, `addr` is used | <!-- A:UCI-201 -->
| 11 | LOAD_EX | `<sec> <verify>` | copies into RAM; status `00` + end address:16 | <!-- A:UCI-202 -->
| 12 | SAVE | `<verify> <sec> <start:16> <end:16> <name>` | PRG file | <!-- A:UCI-203 -->
| 13 | OPEN | `<sec> <unused> <name>` | opens a channel of the SoftwareIEC drive; no status bytes | <!-- A:UCI-204 -->
| 14 | CLOSE | `<sec> <unused>` | status `00,OK` | <!-- A:UCI-205 -->
| 15 | CHKIN | `<sec> <unused>` | reply = bytes read from the channel (32 in the first block, then 256 per block); no status bytes on the first block, then `$00`, or `$03` without input channel. | <!-- A:UCI-206 -->
| 16 | CHKOUT | `<sec> <unused> <data>` | sends `<data>` to the channel; with `sec` = `$Fx` the data is a file name to open, with `$Ex` the channel is closed; status `00,OK` | <!-- A:UCI-207 -->
| 20-23 | ADD_PARTITION / DEL_PARTITION / GET_FATNAME / GET_IECNAME | | partition and name mapping (not for games) | <!-- A:UCI-208 -->

U64 (3.15a, build ea0ec543): after the command `UI` (CHKOUT with `sec` `$6F`), CHKIN 15 returned `73,U64HD ULTIMATE DOS V2.0,00,00` and CR, 33 bytes in two exchanges; before any command it returned `00, OK,00,00`. <!-- A:UCI-209 -->
Binary status: `00` OK, `01` not found, `02` save error, `03` no input channel, `04` unknown command, `05` IEC drive not available, `06` invalid params, `07` invalid name, `08` invalid partition, `09` invalid dir, `80` verify error. <!-- A:UCI-210 -->
The firmware stops the C64 during the copy, writes into the flat RAM view (RAM under I/O and ROM), and stops at 64 KB. <!-- A:UCI-211 -->
- `IEC Drive` (store `SoftIEC Drive Settings`, since 2026-09-23, master only): `UCI Only` (default), `Enabled` or `Disabled`; `Disabled` makes every command of this target answer `05`. Fall back to DOS OPEN/READ/CLOSE. <!-- A:UCI-212 -->

## Target 6: HTTP (firmware 3.15, 2026-05)

Header and body objects live in the Ultimate (16 slots each, `MAX_HTTP_HANDLES`, machine-wide). <!-- A:UCI-213 -->
On firmware 3.15a (source) and on C64U 1.2.1 (measured) a C64 reset leaves them allocated; a program that ends without a reset leaves them allocated as well (source; not checked on a device): send FREE_ALL at startup. Measured: after 16 HEADER_CREATE (the 17th answers `507 NO HEADER SLOT`) and a reset, the next HEADER_CREATE answered `507` on the C64U 1.2.1 and `000 OK` on U64 `ea0ec543`, which frees them like master (see Exchange). <!-- A:UCI-214 A:UCI-241 -->
An exchange keeps the command busy until name lookup, connect and transfer finish. <!-- A:UCI-215 -->
HTTPS is not supported: an `https://` URL only selects port 443 and the request goes out as plain HTTP over a TCP socket (`software/network/http_request.cc:6-60`; the request code has no TLS). Use `http://` or a relay you control. <!-- A:UCI-216 -->
No UCI command requests a byte range: the program reads the body in blocks and stops when its buffer is full. <!-- A:UCI-217 -->

| Cmd | Name | Args | Reply |
|---|---|---|---|
| 01 | IDENTIFY | - | `ULTIMATE HTTP TARGET V1.0` | <!-- A:UCI-218 -->
| 10 | FREE_ALL | - | | <!-- A:UCI-219 -->
| 11 / 12 | HEADER_CREATE / FREE | `<verb> <url>` / `<h>` | header handle; verbs GET 01 PUT 02 POST 03 PATCH 04 DELETE 05 HEAD 06 OPTIONS 07 CONNECT 08 TRACE 09 | <!-- A:UCI-220 -->
| 13 / 14 / 15 | HEADER_ADD / QUERY / LIST | `<h> "Key: value"` / `<h> <key>` / `<h> <index>` | | <!-- A:UCI-221 -->
| 21 / 22 | BODY_CREATE / FREE | `<fmt>` / `<h>` | formats: BINARY 01, JSON OBJECT 02, JSON ARRAY 03, URL ENCODED 04 | <!-- A:UCI-222 -->
| 23-27 | BODY_ADD_INT/BOOL/STRING/OBJECT/ARRAY | `<h> <keylen> <key> <value>` | | <!-- A:UCI-223 -->
| 2A | BODY_QUERY | `<h> <path>` | typed value; the Ultimate parses JSON, the C64 needs no parser | <!-- A:UCI-224 -->
| 28 / 29 / 2B | BODY_UP / REMOVE / MOVE | | edit the body tree | <!-- A:UCI-225 -->
| 2C-2E | BODY_ADD_BINARY / ADD / CLEAR | | binary: repeat to append | <!-- A:UCI-226 -->
| 31 | DO_EXCHANGE_OBJ | `<hdr> <body or FF>` | response header and body handles | <!-- A:UCI-227 -->
| 32 | DO_EXCHANGE_RAW | `<hdr> <body or FF>` | response body bytes in blocks; status = server response line plus headers | <!-- A:UCI-228 -->

HTTP errors: `400` bad command, request, index or JSON, `404` key/entry not found, `500` bad format or no more data, `503` service unavailable, `507` no free slot. <!-- A:UCI-229 -->
Minimal GET: `06 11 01 <url>` then `06 32 <hdr> FF`, read body blocks, `06 12 <hdr>`. URL `http://host[:port]/path`; Content-Type/Length are added automatically for bodies. <!-- A:UCI-230 -->

## Game use

- Levels: DOS open/seek/read 512-byte blocks (pack levels in one indexed file), SoftwareIEC LOAD for whole PRGs, or LOAD_REU once then DMA per level (c64://ultimate/reu). <!-- A:UCI-231 -->
- High scores: open `$0A` (a new file: `$06`), WRITE_DATA, CLOSE; read back with `$01`; FILE_STAT checks existence/size. Handle `DISK IS FULL`/`WRITE PROTECTED`. Do not use `/Temp` for persistence. On a USB drive keep each WRITE_DATA to 508 data bytes or fewer (see "WRITE_DATA corrupts whole sectors on USB"). <!-- A:UCI-232 -->
- Settings: write a `.cfg`, send LOAD_CONFIG, check for `00,OK` (any `89` applies nothing to the hardware; RAM only). <!-- A:UCI-233 -->
  Reload the REU at run time from the preload image with Control `04 08`. <!-- A:UCI-234 -->
  Network play: TCP/UDP relay or HTTP JSON; never block in the frame loop. <!-- A:UCI-235 -->

## Minimal 6502 routine (ca65 syntax, fresh example)

```
UCI_CTRL = $DF1C        ; write
UCI_STAT = $DF1C        ; read
UCI_CMD  = $DF1D
UCI_ID   = $DF1D
UCI_RESP = $DF1E
UCI_SDAT = $DF1F
; zp cmdp -> command bytes; rbuf, sbuf = reply buffers (256 bytes each; a longer reply is cut)

; presence: lda UCI_ID / and #$7F / cmp #$49 (Z set = present)
uci_cmd:                ; X = command length (1..255); returns A = final STATE bits
@idle:  lda UCI_STAT    ;  add a timeout in real code
        and #$30
        bne @idle
        ldy #0
@send:  lda (cmdp),y
        sta UCI_CMD
        iny
        dex
        bne @send
        lda #$01        ; literal PUSH_CMD
        sta UCI_CTRL
@busy:  lda UCI_STAT
        and #$30
        cmp #$10
        beq @busy
        ldy #0          ; response bytes, bounded at 256
@rd:    lda UCI_STAT
        bpl @st         ; bit 7 clear: no data
        lda UCI_RESP
        sta rbuf,y
        iny
        bne @rd
@st:    ldx #0
@sd:    lda UCI_STAT
        and #$40
        beq @done
        lda UCI_SDAT
        sta sbuf,x
        inx
        bne @sd
@done:  lda UCI_STAT
        and #$30        ; $20 data-last, $30 data-more, $00 no data phase
        pha
        lda #$02        ; DATA_ACC
        sta UCI_CTRL
        pla
        rts
```
Y after `@rd` is the byte count (0 = none or 256). For `$30` (more blocks) repeat from `@busy`. Example: `01 01` (DOS IDENTIFY) gives `ULTIMATE-II DOS V1.2`, status `00,OK`. Further reading: ultimate-uci-sdk (MIT). <!-- A:UCI-236 -->

## Not verified

| Claim | What would settle it |
|---|---|
| Not verified: on firmware 3.15 a READ_SOCKET of 800-1023 bytes takes the device off the network (reason for the 512-byte rule) | U64 request U-2 | <!-- A:UCI-237 -->
