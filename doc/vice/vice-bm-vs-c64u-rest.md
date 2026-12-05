# VICE Binary Monitor vs Ultimate REST API

This document compares the VICE Binary Monitor protocol of VICE 3.10 (reference: [`data/vice/vice-binary-monitor-spec.md`](../../data/vice/vice-binary-monitor-spec.md)) and the [Ultimate REST API](https://1541u-documentation.readthedocs.io/en/latest/api/api_calls.html). The REST column was checked against the route list and route descriptions of the public 1541ultimate firmware source (`software/api/route_*.cc`, master `8094c166`). The set of routes is the same in tag `v3.15a`, except the `palette` parameter of the video stream (see the palette row). Whether a route works depends on the product: cartridges (U2 family) answer `501` for `machine:poweroff` and `machine:input` and lack `machine:debugreg` and the stream routes (404), and `machine:input` needs an FPGA build that drives the keyboard and joystick lines. <!-- A:ULT-083 -->

Each row shows how to invoke the feature through either interface and highlights functional gaps.

Legend: 🟢 green light (full support or best option), 🟡 amber light (partial or indirect support), 🔴 red light (not available here). Indicators appear at the start of each platform cell.

## Memory and CPU State

| Capability | VICE Binary Monitor | Ultimate REST API | Notes |
| --- | --- | --- | --- |
| Memory read | 🟢 `0x01` Memory Get — body `[sidefx,start_lo,start_hi,end_lo,end_hi,memspace,bank_lo,bank_hi]`; response `0x01` with length and data block. | 🟡 `GET /v1/machine:readmem?address=ADDR&length=LEN` (DMA map, default length 256). | Binary monitor supports memspaces and banks; REST access is limited to the flattened DMA-visible map and must not wrap past `$FFFF`. | <!-- A:MON-042 A:VICE-009 -->
| Memory write | 🟢 `0x02` Memory Set — request extends Memory Get body with the payload bytes for `[start,end]`. | 🟡 `PUT /v1/machine:writemem?address=ADDR&data=...` or `POST /v1/machine:writemem` with binary attachment. | Monitor rejects a payload shorter than the range and offers side-effect control; REST writes up to 128 bytes per `PUT` call and up to 65536 with `POST`, using the current DMA mapping. | <!-- A:MON-047 A:VICE-010 -->
| Register snapshot | 🟢 `0x31` Registers Get — body `[memspace]`; response lists `(size,id,value_lo,value_hi)` tuples. | 🔴 Not available (except `GET /v1/machine:debugreg` for `$D7FF`). | REST lacks general-purpose register visibility; only the Ultimate 64 debug register is exposed. | <!-- A:MON-063 A:VICE-011 -->
| Register update | 🟢 `0x32` Registers Set — `[memspace,count_lo,count_hi,{size,id,value_lo,value_hi,...}]`; response is `0x31`. | 🔴 Not available. | Direct CPU register writes require the monitor. | <!-- A:MON-065 A:VICE-012 -->
| Banks enumeration | 🟢 `0x82` Banks Available — lists bank IDs and names for memspace 0. | 🔴 Not available. | REST cannot query cartridge banks; the monitor is needed for bank-aware tools. | <!-- A:MON-089 A:VICE-012 -->
| Register catalog | 🟢 `0x83` Registers Available — reports register IDs, bit widths, and names. | 🔴 Not available. | REST offers no equivalent metadata. | <!-- A:MON-091 A:VICE-012 -->
| VICE info | 🟡 `0x85` VICE Info — returns the version bytes (3.10.0.0) and a revision number. | 🟢 `GET /v1/version`, `GET /v1/info`. | REST delivers richer device metadata (product, firmware, FPGA); monitor only returns emulator build numbers. | <!-- A:MON-097 A:VICE-013 -->
| Ping | 🟢 `0x81` Ping — empty request/response. | 🟢 `GET /v1/version` (lightweight health check). | Monitor ping works with command API version `0x01` and `0x02`; a command with another version gets no response. | <!-- A:MON-087 A:MON-006 A:VICE-013 -->

## Breakpoints, Conditions, and Execution Flow

| Capability | VICE Binary Monitor | Ultimate REST API | Notes |
| --- | --- | --- | --- |
| Create checkpoint | 🟢 `0x12` Checkpoint Set — `[start,end,stop,enabled,op_mask,temporary,(optional)memspace]`; response `0x11`. | 🔴 Not available. | Only the monitor exposes code/data breakpoints. | <!-- A:MON-052 A:VICE-012 -->
| Query checkpoint | 🟢 `0x11` Checkpoint Get — `[checknum]`; response `0x11`. | 🔴 Not available. | REST has no breakpoint introspection. | <!-- A:MON-050 A:VICE-012 -->
| Delete checkpoint | 🟢 `0x13` Checkpoint Delete — `[checknum]`. | 🔴 Not available. | — | <!-- A:MON-056 A:VICE-012 -->
| Toggle checkpoint | 🟢 `0x15` Checkpoint Toggle — `[checknum,enable]`. | 🔴 Not available. | — | <!-- A:MON-058 A:VICE-012 -->
| List checkpoints | 🟢 `0x14` Checkpoint List — emits one `0x11` per entry then `0x14` with total count. | 🔴 Not available. | — | <!-- A:MON-057 A:VICE-012 -->
| Conditional breakpoint | 🟢 `0x22` Condition Set — `[checknum,len,expr_bytes]`. | 🔴 Not available. | Expressions use the VICE text monitor syntax. | <!-- A:MON-059 A:MON-061 A:VICE-012 -->
| Step/advance | 🟢 `0x71` Advance Instructions — `[step_over,count_lo,count_hi]`. | 🔴 Not available. | REST cannot single-step; use pause/resume only. | <!-- A:MON-081 A:VICE-012 -->
| Execute until return | 🟢 `0x73` Execute Until Return. | 🔴 Not available. | — | <!-- A:MON-086 A:VICE-012 -->
| Keyboard feed | 🟢 `0x72` Keyboard Feed (API header must be `0x02`). | 🟡 `POST /v1/machine:input` applies keyboard-matrix, joystick and mouse events; `GET /v1/machine:input` reads what is held. | Monitor feed types PETSCII through the KERNAL keyboard buffer; REST `machine:input` presses keys of the matrix. REST input needs Ultimate 64-class hardware with the FPGA block for it; cartridges answer `501`. | <!-- A:MON-082 A:VICE-014 -->
| Jam/stop/resume events | 🟢 Async responses `0x61/0x62/0x63` with request ID `0xffffffff`. | 🔴 Not available. | REST lacks push notifications; clients must poll status. | <!-- A:MON-125 A:MON-010 A:VICE-012 -->

## Machine Lifecycle

| Capability | VICE Binary Monitor | Ultimate REST API | Notes |
| --- | --- | --- | --- |
| Exit monitor | 🟢 `0xAA` Exit — releases control back to emulator loop. | 🟡 Not required. | Only `machine:pause` holds the CPU until `machine:resume` (measured on the C64U and the U64, not on the U2 or the U64E2); every `readmem`/`writemem` request stalls it for the DMA (c64://ultimate/hardware). | <!-- A:MON-113 A:VICE-015 A:ULT-183 -->
| Quit emulator/device | 🟡 `0xBB` Quit — terminates VICE. | 🟡 `PUT /v1/machine:poweroff` (Ultimate 64 family only), `PUT /v1/machine:reboot`. | Monitor quit terminates VICE. REST poweroff turns an Ultimate 64 off and cannot turn it on again; a cartridge answers `501`. REST reboot restarts the C64. | <!-- A:MON-114 A:VICE-016 -->
| Reset | 🟢 `0xCC` Reset — `[reset_type]` (1 power cycle, 8–11 drive IDs; any other value a soft reset). | 🟢 `PUT /v1/machine:reset` (system), `PUT /v1/drives/{drive}:reset` (per-drive). | Monitor supports fine-grained drive resets via type codes; REST splits drive resets per endpoint. | <!-- A:MON-116 A:MON-117 A:VICE-017 -->
| Pause/resume | 🟡 Resume controlled by exiting monitor; stop state signaled with `0x62/0x63`. | 🟢 `PUT /v1/machine:pause` / `PUT /v1/machine:resume`. | REST offers explicit pause control without entering a monitor (measured on the C64U and the U64, not on the U2 or the U64E2). | <!-- A:MON-025 A:VICE-015 -->
| Autostart/run program | 🟡 `0xDD` Autostart — `[run_flag,file_index,name_len,name_bytes]`. | 🟢 `PUT/POST /v1/runners:run_prg` (DMA load + run) or `...:load_prg` (load only). | Monitor autostart exits the monitor after queuing the autostart; the REST runners take the machine over, so whatever it was running stops. | <!-- A:MON-118 A:MON-021 A:VICE-018 -->

## Snapshots, Display, and Peripherals

| Capability | VICE Binary Monitor | Ultimate REST API | Notes |
| --- | --- | --- | --- |
| Save snapshot | 🟢 `0x41` Dump Snapshot — `[save_roms,save_disks,name_len,name_bytes]`. | 🔴 Not available. | REST has no snapshot API. | <!-- A:MON-068 A:VICE-012 -->
| Load snapshot | 🟢 `0x42` Undump Snapshot — `[name_len,name_bytes]`; response returns PC. | 🔴 Not available. | — | <!-- A:MON-070 A:VICE-012 -->
| Display capture | 🟢 `0x84` Display Get (API `0x02`) — `[vic_flag,format]` (the flag matters on a C128 only); response includes geometry metadata and pixel buffer. The buffer is the 504 x 312 canvas of x64sc PAL; its displayed area (384 x 272, the size of the U64 video stream in PAL; in NTSC the stream carries 384 x 240, not measured on the C64U) is at (104, 15) and its 320 x 200 inner area starts at row `YO - 1` (see the VICE specification). | 🟡 `PUT /v1/streams/video:start?ip=host[:port]` for live UDP streaming. | Monitor provides immediate framebuffer dumps; REST streams continuous video but no single-frame capture. Video streaming needs an Ultimate 64-family device; U2-family firmware has no stream routes. | <!-- A:MON-092 A:VICE-019 A:MON-095 A:MON-096 A:MON-136 A:STRM-015 A:STRM-035 A:STRM-018 -->
| Palette capture | 🟢 `0x91` Palette Get — `[vic_flag]`; returns RGB triples. | 🟡 Only as runtime palette packets in the video stream (`palette=1`). The parameter exists in public firmware master after release 3.15a (U64 build `ea0ec543` accepts it); it is not in 3.15a, and C64U 1.2.1 answers 400 `Function start does not have parameter palette`. | REST has no call that returns the palette. | <!-- A:MON-104 A:VICE-020 A:STRM-011 A:REST-113 A:REST-113b -->
| Joyport output | 🟢 `0xA2` Joyport Set — `[port_lo,port_hi,value_lo,value_hi]`. | 🟡 `machine:input` joystick events. | Monitor `0xA2` drives lines of the I/O simulation joyport device only; REST `machine:input` needs Ultimate 64-class hardware. | <!-- A:MON-107 A:MON-110 A:VICE-014 -->
| Userport output | 🟢 `0xB2` Userport Set — `[value_lo,value_hi]`. | 🔴 Not available. | — | <!-- A:MON-112 A:VICE-012 -->
| Keyboard injection | 🟢 `0x72` Keyboard Feed. | 🟡 `machine:input` keyboard events. | See "Keyboard feed". | <!-- A:MON-082 A:VICE-014 -->

## Configuration and Resources

| Capability | VICE Binary Monitor | Ultimate REST API | Notes |
| --- | --- | --- | --- |
| Resource read | 🟡 `0x51` Resource Get — `[name_len,name_bytes]`; response indicates type and value. | 🟡 `GET /v1/configs`, `GET /v1/configs/{category}`, `GET /v1/configs/{category}/{item}`. | Monitor accesses emulator resource system; REST targets Ultimate firmware settings. | <!-- A:MON-072 A:VICE-021 -->
| Resource write | 🟡 `0x52` Resource Set — `[type,name_len,name_bytes,value_len,value_bytes]`. | 🟡 `PUT /v1/configs/{...}?value=...`, `POST /v1/configs` (batch). | Resource namespaces differ: monitor affects VICE runtime options, REST changes Ultimate firmware configuration. | <!-- A:MON-076 A:VICE-021 -->
| Batch configuration | 🔴 Not available. | 🟢 `POST /v1/configs` (nested JSON). | — | <!-- A:VICE-022 -->
| Load/save config to flash | 🔴 Not available. | 🟢 `PUT /v1/configs:load_from_flash`, `PUT /v1/configs:save_to_flash`. | Flash persistence is firmware-specific. | <!-- A:VICE-023 -->
| Factory reset config | 🔴 Not available. | 🟢 `PUT /v1/configs:reset_to_default`. | — | <!-- A:VICE-024 -->

## Media, Drives, and Audio (REST Exclusive)

| Capability | VICE Binary Monitor | Ultimate REST API | Notes |
| --- | --- | --- | --- |
| SID playback | 🔴 Not available. | 🟢 `PUT/POST /v1/runners:sidplay`. | Hardware audio runners are outside the scope of the monitor. | <!-- A:VICE-025 -->
| MOD playback | 🔴 Not available. | 🟢 `PUT/POST /v1/runners:modplay`. | — | <!-- A:VICE-025 -->
| Cartridge/PRG DMA load | 🟡 Autostart (`0xDD`) accepts filenames from the host FS. | 🟢 `PUT/POST /v1/runners:run_crt`, `...:run_prg`, `...:load_prg`. | Monitor runs within VICE and uses its virtual FS; REST accesses the Ultimate storage or uploaded payloads. | <!-- A:MON-118 A:VICE-018 -->
| Drive management | 🔴 Not available, except the drive CPUs as memspaces 1 to 4, drive resets (`0xcc`), the drive types as resources, and attaching a disk image to drive 8 only through autostart (`0xdd`), which power-cycles the machine. | 🟢 `/v1/drives` (info), `/v1/drives/{drive}:mount`, `:remove`, `:on`, `:off`, `:set_mode`, `:load_rom`. | REST controls physical drive emulation directly. | <!-- A:MON-032 A:VICE-026 A:MON-116 A:MON-140 -->
| File image creation | 🔴 Not available. | 🟢 `PUT /v1/files/{path}:create_d64/d71/d81/dnp`. | Monitor has no disk image authoring commands. | <!-- A:VICE-027 -->
| Data streams | 🔴 Not available. | 🟢 `PUT /v1/streams/<stream>:start` / `PUT /v1/streams/<stream>:stop` (stream = `video`, `audio`, `debug`). | REST can export live video/audio/debug streams. | <!-- A:VICE-019 -->

## Observations

- The VICE Binary Monitor is the only interface that exposes low-level debugger primitives (breakpoints, register manipulation, single-stepping, single-frame display dumps, userport control). <!-- A:VICE-012 -->
- The Ultimate REST API focuses on machine orchestration and firmware-level services (DMA loading, media playback, drive management, persistent configuration, streaming, keyboard and joystick injection through `machine:input`). The binary monitor has no equivalent for media playback, persistent configuration, drive image creation or streaming. <!-- A:VICE-025 A:VICE-023 A:VICE-027 A:VICE-019 A:VICE-014 -->
- Memory access and reset operations overlap; however, the monitor supports banked address spaces and fine-grained CPU control, while the REST DMA endpoints operate on the flattened Ultimate memory view, stall the CPU for each request and offer coarse pause/resume semantics. <!-- A:MON-031 A:VICE-009 A:ULT-183 -->
- Integrations needing both precise debugging and system management typically combine the monitor for CPU/memory inspection with REST calls for device control and file management.
