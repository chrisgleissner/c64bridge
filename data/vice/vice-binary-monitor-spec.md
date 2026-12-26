# VICE Binary Monitor Specification

## Purpose

This document is a concise implementation reference for C64 Bridge maintainers and LLM agents that need to understand how the VICE backend maps to the VICE binary monitor protocol.

For normal MCP use, agents should call the existing C64 Bridge tools instead of constructing VICE packets directly.

Scope: the facts below describe VICE 3.10 (`x64sc`, C64). They follow the 3.10 source file `src/monitor/monitor_binary.c` and experiments on `x64sc` 3.10. The VICE manual (`vice.texi`) differs in places; this document names those places. Other VICE versions are not verified.

Recommended C64 Bridge entry points:

| Need | C64 Bridge tool | Typical operation |
|---|---|---|
| Select the VICE backend | `c64_select_backend` | `select` |
| Read or write memory | `c64_memory` | `read`, `write`, `read_screen`, `wait_for_text` |
| Debug registers and checkpoints | `c64_debug` | `get_registers`, `set_registers`, `create_checkpoint`, `list_checkpoints`, `step`, `step_return` |
| Send keyboard or joystick input | `c64_input` | `write_text`, `key`, `joystick` |
| Capture emulator display | `c64_graphics` | `capture_frame` |
| Reset or continue execution | `c64_system`, `c64_debug` | `reset`, `continue_execution` |
| Read or write VICE resources | `c64_vice` | `resource_get`, `resource_set` |

---

## Core Protocol Rules

- The monitor is enabled with `-binarymonitor` (resource `BinaryMonitorServer`). <!-- A:MON-001 -->
- `-binarymonitoraddress` (resource `BinaryMonitorServerAddress`) sets the listen address; the default is `ip4://127.0.0.1:6502`. <!-- A:MON-002 -->
- Every packet starts with `STX = 0x02`. <!-- A:MON-003 -->
- There is no packet terminator. Packet boundaries are determined by the length field in the frame header. <!-- A:MON-004 -->
- A command header carries API version `0x01` or `0x02`. Every response header carries `0x02`. <!-- A:MON-005 -->
- A command whose API version byte is neither `0x01` nor `0x02` is dropped without any response, so error `0x82` is not sent for it. <!-- A:MON-006 -->
- VICE has read only the `STX`, the version and the body length of a dropped command. The rest of the frame (request ID, command type, body) stays in the stream and is scanned for the next `0x02`, so a body that contains `0x02` can be parsed as a new command. <!-- A:MON-135 -->
- All multibyte integers are little-endian. <!-- A:MON-007 -->
- Boolean fields use `0x00 = false`; any other value is true. <!-- A:MON-008 -->
- Direct responses, including error responses, echo the command `request_id`. <!-- A:MON-009 -->
- Responses with `request_id = 0xffffffff` are asynchronous events. <!-- A:MON-010 -->
- Register IDs and bank IDs are machine-dependent. Do not hard-code them. <!-- A:MON-011 -->
- Use `REGISTERS_AVAILABLE` and `BANKS_AVAILABLE` to resolve IDs. <!-- A:MON-012 -->
- Many array items include an item-size field. Use it to skip future extensions. <!-- A:MON-013 -->

### Emulation state and events

- Commands may cause asynchronous monitor-entry events before the direct command response. <!-- A:MON-014 -->
- A command that arrives while the machine runs stops the CPU. Before the direct response the server sends two events: `0x31 Register Info` (memspace 0) and `0x62 Stopped` with the current PC. This applies to every command, including the read-only `0x81 Ping` and `0x85 VICE Info`: the CPU then stays stopped until `0xaa Exit` or until the client disconnects, so a polling loop stops the emulator. <!-- A:MON-014 -->
- While the machine runs, the monitor checks for incoming data once per frame, so a command is handled at the next frame boundary. <!-- A:MON-015 -->
- While the CPU is stopped it does not advance, and further commands are answered without new events. <!-- A:MON-016 -->
- `0xaa Exit`: the direct response comes first, then a `0x63 Resumed` event; the CPU runs until the next stop. <!-- A:MON-017 -->
- `0x71 Advance Instructions`: response, then `0x63 Resumed`; after the requested instructions the server sends `0x31` and `0x62` on its own, without a client command. <!-- A:MON-018 -->
- A checkpoint that stops the CPU before the last of these instructions leaves the step armed: after `0xaa Exit` it stops the CPU once more, without a checkpoint event. `0x71` with a count of 0 continues the CPU, replaces the armed step and causes no further stop. <!-- A:MON-018b -->
- `0x73 Execute Until Return`: response, then `0x63 Resumed`; `0x31` and `0x62` follow when the `RTS` or `RTI` is reached. <!-- A:MON-019 -->
- `0xcc Reset` with a type other than `0x08..0x0b` resumes the CPU: response, then `0x63 Resumed`. A drive reset (`0x08..0x0b`) leaves the CPU stopped. <!-- A:MON-020 -->
- `0xdd Autostart` resumes the CPU: response, then `0x63 Resumed`. The monitor is not entered again by itself after a PRG or disk autostart. <!-- A:MON-021 -->
- A checkpoint with the stop flag, when hit: `0x11 Checkpoint Info` with `hit = 1`, then `0x31` and `0x62`. A temporary checkpoint is deleted by its first hit. <!-- A:MON-022 -->
- A checkpoint without the stop flag sends `0x11` with `hit = 1` on every hit and does not stop the CPU, so a frequently executed address floods the connection with events. <!-- A:MON-023 -->
- CPU JAM: `0x61 Jam` is sent with an empty body (no PC), followed by `0x31` and `0x62`. It is sent only when the resource `JAMAction` is `0` (ask). The default is `1` (continue), which sends no event. Per the source, `2` enters the monitor without a `0x61` event (`0x31` and `0x62` only), `3` resets the CPU, `4` power-cycles and `5` quits VICE; values 2 to 5 are not tested and the mock does not model them. <!-- A:MON-024 -->
- Only the first JAM since the last reset or power cycle is reported, whatever `JAMAction` was at that time. After a JAM with `JAMAction` `1`, setting `JAMAction` to `0` gives no event until the machine is reset; the CPU keeps executing the JAM opcode. <!-- A:MON-133 -->
- After a JAM the CPU history (`0x86`) records nothing more until a reset, also when the program goes on. <!-- A:MON-133b -->
- `0x62 Stopped` and `0x63 Resumed` carry the PC as `u16`. <!-- A:MON-025 -->
- Closing the connection leaves the monitor and lets the CPU run. <!-- A:MON-026 -->
- Only one client is served at a time. A second TCP connection is accepted by the operating system but receives nothing until the first client has disconnected. <!-- A:MON-027 -->
- Keyboard text fed while the CPU is stopped is typed only after the CPU runs again; `kbdbuf_feed` writes the first 10 characters into the KERNAL keyboard buffer ($0277, count at $C6) at once, the rest follows at the next frames, and nothing is written before the KERNAL has run its start-up cycles. <!-- A:MON-028 -->

### x64sc 3.10 register and bank IDs

Measured on `x64sc` 3.10 (main CPU, memspace 0). Other machines and VICE versions assign other IDs; resolve them with `0x83` and `0x82`. <!-- A:MON-029 -->

| Register | ID | Bits |
|---|---:|---:|
| `A` | 0 | 8 |
| `X` | 1 | 8 |
| `Y` | 2 | 8 |
| `PC` | 3 | 16 |
| `SP` | 4 | 8 |
| `FL` | 5 | 8 |
| `LIN` | 0x35 | 16 |
| `CYC` | 0x36 | 16 |
| `00` | 0x37 | 8 |
| `01` | 0x38 | 8 |

Bank IDs of `x64sc` 3.10 (`0x82`): `default` 0, `cpu` 0, `ram` 1, `rom` 2, `io` 3, `cart` 4. Two bank names share ID 0. <!-- A:MON-030 -->

A bank ID that is not in the list is rejected with `0x81` for memspace 0. Drive memspaces ignore the bank ID. <!-- A:MON-031 -->

---

## Notation

| Notation | Meaning |
|---|---|
| `u8` | 1 byte unsigned |
| `u16` | 2 byte unsigned, little-endian |
| `u32` | 4 byte unsigned, little-endian |
| `u64` | 8 byte unsigned, little-endian |
| `bytes[N]` | exactly `N` bytes |
| `str[N]` | `N` bytes, not null-terminated unless stated otherwise |
| `FIELD?` | optional field |
| `ITEM[N]` | `N` repeated items |

---

## Common Values

### Memspace <!-- A:MON-032 -->

| Value | Meaning |
|---:|---|
| `0x00` | Main machine memory |
| `0x01` | Drive 8 |
| `0x02` | Drive 9 |
| `0x03` | Drive 10 |
| `0x04` | Drive 11 |

Any other memspace value is rejected with `0x02` by the commands that take a memspace. <!-- A:MON-033 -->

### Generic Errors <!-- A:MON-034 -->

| Code | Meaning |
|---:|---|
| `0x00` | OK |
| `0x01` | Object does not exist |
| `0x02` | Invalid memspace |
| `0x80` | Incorrect command length |
| `0x81` | Invalid parameter value |
| `0x82` | Unsupported API version |
| `0x83` | Unknown command type |
| `0x8f` | General failure after basic validation |

Always check the response error code before decoding the body.

An error response has response type `0x00`, the error code in byte 7, the request ID of the command and an empty body. It does not carry the command's response type. <!-- A:MON-035 -->

An unknown command type is answered with error `0x83`. <!-- A:MON-036 -->

`0x82` is sent only by `0x72 Keyboard Feed` and `0x84 Display Get` when the command header has API version `0x01`. <!-- A:MON-037 -->

`0x51 Resource Get` with a name length of 0 answers `0x80`. <!-- A:MON-038 -->

`0x51 Resource Get` with a name length of 1 or more and a body shorter than the name sends `0x80` without returning, so VICE reads the name from stale buffer contents: it then answers a second time, with the value of the name the previous command left in its buffer. <!-- A:MON-134 -->

Errors by command (VICE 3.10 `monitor_binary.c`): <!-- A:MON-039 -->

| Command | Error codes it can return |
|---|---|
| `0x01` Memory Get | `0x02`, `0x80`, `0x81` |
| `0x02` Memory Set | `0x02`, `0x80`, `0x81` |
| `0x11` Checkpoint Get | `0x01`, `0x80` |
| `0x12` Checkpoint Set | `0x02`, `0x80` |
| `0x13` Checkpoint Delete | `0x01`, `0x80` |
| `0x14` Checkpoint List | none |
| `0x15` Checkpoint Toggle | `0x01`, `0x80` |
| `0x22` Condition Set | `0x01`, `0x80`, `0x8f` |
| `0x31` Registers Get | `0x02`, `0x80` |
| `0x32` Registers Set | `0x01`, `0x02`, `0x80` |
| `0x41` Dump | `0x80`, `0x8f` |
| `0x42` Undump | `0x80`, `0x8f` |
| `0x51` Resource Get | `0x01`, `0x80` |
| `0x52` Resource Set | `0x01`, `0x80`, `0x81`, `0x8f` |
| `0x71` Advance Instructions | `0x80` |
| `0x72` Keyboard Feed | `0x80`, `0x82` |
| `0x73` Execute Until Return | none |
| `0x74` Keymatrix Set | `0x80`, `0x81` |
| `0x81` Ping | none |
| `0x82` Banks Available | `0x8f` |
| `0x83` Registers Available | `0x02`, `0x80` |
| `0x84` Display Get | `0x80`, `0x81`, `0x82`, `0x8f` |
| `0x85` VICE Info | none |
| `0x86` CPU History | `0x02`, `0x80`, `0x81` |
| `0x91` Palette Get | `0x80`, `0x8f` |
| `0xa2` Joyport Set | `0x01`, `0x80`, `0x81`, `0x8f` |
| `0xa3` Joystick Set | `0x80`, `0x81` |
| `0xb2` Userport Set | `0x80`, `0x81`, `0x8f` |
| `0xaa` Exit | none |
| `0xbb` Quit | none |
| `0xcc` Reset | `0x80` |
| `0xdd` Autostart | `0x80`, `0x8f` |

The table lists the errors of a VICE build with CPU history support. A build without it (no `FEATURE_CPUMEMHISTORY`) answers every CPU History command with `0x8f`. <!-- A:MON-141 -->

---

## Command Frame

```text
Offset  Size  Field
0       1     STX = 0x02
1       1     API version = 0x01 or 0x02
2       4     Command body length as u32
6       4     Request ID as u32
10      1     Command type as u8
11      N     Command body
```

`command_body_length = total_command_packet_length - 11` <!-- A:MON-040 -->

The command length excludes the whole command header.

---

## Response Frame

```text
Offset  Size  Field
0       1     STX = 0x02
1       1     API version = 0x02
2       4     Response body length as u32
6       1     Response type as u8
7       1     Error code as u8
8       4     Request ID as u32
12      N     Response body
```

`response_body_length = total_response_packet_length - 12` <!-- A:MON-041 -->

For asynchronous events, `request_id = 0xffffffff`.

---

## Forward-Compatible Arrays

Common array pattern:

```text
COUNT | ITEM[COUNT]
```

Common item pattern:

```text
IS:u8 | ITEM_BODY[IS]
```

`IS` is the item body size and excludes the `IS` byte itself. Use `IS` to skip unknown future fields.

---

# Commands

## `0x01` - Memory Get

Reads memory from inclusive range `[SA..EA]`.

```text
cmd: FX:u8 | SA:u16 | EA:u16 | MS:u8 | BI:u16
rsp: 0x01 | ML:u16 | MM:bytes[ML]
```

Wire layout as shown. <!-- A:MON-042 -->

| Field | Meaning                  |
| ----- | ------------------------ |
| `FX`  | Read causes side effects |
| `SA`  | Start address            |
| `EA`  | End address, inclusive   |
| `MS`  | Memspace                 |
| `BI`  | Bank ID                  |
| `ML`  | Memory length            |
| `MM`  | Memory bytes             |

For `$0000..$ffff`, `ML` is `0` and 65536 data bytes follow. <!-- A:MON-043 -->

`SA > EA` is rejected with `0x81`. <!-- A:MON-044 -->

A body shorter than 8 bytes is rejected with `0x80`. <!-- A:MON-045 -->

C64 Bridge mapping: <!-- A:MON-046 -->

| MCP tool     | Operation       |
| ------------ | --------------- |
| `c64_memory` | `read`          |
| `c64_memory` | `read_screen`   |
| `c64_memory` | `wait_for_text` |

---

## `0x02` - Memory Set

Writes memory to inclusive range `[SA..EA]`.

```text
cmd: FX:u8 | SA:u16 | EA:u16 | MS:u8 | BI:u16 | MM:bytes[EA-SA+1]
rsp: 0x02 | empty
```

Wire layout as shown. <!-- A:MON-047 -->

A payload shorter than `EA-SA+1` is rejected with `0x80`. <!-- A:MON-048 -->

Extra payload bytes are ignored. <!-- A:MON-049 -->

C64 Bridge mapping: <!-- A:MON-046 -->

| MCP tool     | Operation |
| ------------ | --------- |
| `c64_memory` | `write`   |

---

## `0x11` - Checkpoint Get

Gets a breakpoint, watchpoint, or tracepoint by checkpoint number.

```text
cmd: CN:u32
rsp: 0x11 | CHECKPOINT_INFO
```

Wire layout as shown. <!-- A:MON-050 -->

An unknown checkpoint number is rejected with `0x01`. <!-- A:MON-051 -->

C64 Bridge mapping: <!-- A:MON-046 -->

| MCP tool    | Operation        |
| ----------- | ---------------- |
| `c64_debug` | `get_checkpoint` |

---

## `0x12` - Checkpoint Set

Creates a breakpoint, watchpoint, or tracepoint.

```text
cmd: SA:u16 | EA:u16 | ST:u8 | EN:u8 | OP:u8 | TM:u8 | MS?:u8
rsp: 0x11 | CHECKPOINT_INFO
```

Wire layout as shown. <!-- A:MON-052 -->

| Field | Meaning                           |
| ----- | --------------------------------- |
| `ST`  | Stop when hit                     |
| `EN`  | Enabled                           |
| `OP`  | Operation bitmask                 |
| `TM`  | Temporary, delete after first hit |
| `MS`  | Optional memspace                 |

`OP`: `0x01 = load`, `0x02 = store`, `0x04 = exec`. <!-- A:MON-053 -->

The memspace byte is read only when the body has 9 bytes or more; otherwise memspace 0 is used. An invalid memspace is rejected with `0x02`. <!-- A:MON-054 -->

`EN = 0` creates the checkpoint disabled. <!-- A:MON-055 -->

Use `0x22 CONDITION_SET` after creation to add a condition.

C64 Bridge mapping: <!-- A:MON-046 -->

| MCP tool    | Operation           |
| ----------- | ------------------- |
| `c64_debug` | `create_checkpoint` |

---

## `0x13` - Checkpoint Delete

```text
cmd: CN:u32
rsp: 0x13 | empty
```

Wire layout as shown. <!-- A:MON-056 -->

An unknown checkpoint number is rejected with `0x01`. <!-- A:MON-051 -->

C64 Bridge mapping: <!-- A:MON-046 -->

| MCP tool    | Operation           |
| ----------- | ------------------- |
| `c64_debug` | `delete_checkpoint` |

---

## `0x14` - Checkpoint List

```text
cmd: empty
rsp: zero or more 0x11 CHECKPOINT_INFO, then 0x14 | CC:u32
```

`CC` is total checkpoint count. The `0x11` messages carry `CH = 0` and the request ID of the command. <!-- A:MON-057 -->

C64 Bridge mapping: <!-- A:MON-046 -->

| MCP tool    | Operation          |
| ----------- | ------------------ |
| `c64_debug` | `list_checkpoints` |

---

## `0x15` - Checkpoint Toggle

```text
cmd: CN:u32 | EN:u8
rsp: 0x15 | empty
```

Wire layout as shown. <!-- A:MON-058 -->

An unknown checkpoint number is rejected with `0x01`. <!-- A:MON-051 -->

C64 Bridge mapping: <!-- A:MON-046 -->

| MCP tool    | Operation           |
| ----------- | ------------------- |
| `c64_debug` | `toggle_checkpoint` |

---

## `0x22` - Condition Set

Sets a text-monitor condition expression on an existing checkpoint.

```text
cmd: CN:u32 | EL:u8 | ES:str[EL]
rsp: 0x22 | empty
```

Wire layout as shown. <!-- A:MON-059 -->

`ES` is not null-terminated. Conditions cannot currently be retrieved. <!-- A:MON-060 -->

The server runs the monitor command `cond <CN> if ( <ES> )`. <!-- A:MON-061 -->

An unknown checkpoint is rejected with `0x01`; an expression that the monitor cannot parse with `0x8f`. <!-- A:MON-062 -->

C64 Bridge mapping: <!-- A:MON-046 -->

| MCP tool    | Operation       |
| ----------- | --------------- |
| `c64_debug` | `set_condition` |

---

## `0x31` - Registers Get

```text
cmd: MS:u8
rsp: 0x31 | REGISTER_INFO
```

Wire layout as shown. <!-- A:MON-063 -->

Flag pseudo-registers are not listed. <!-- A:MON-064 -->

C64 Bridge mapping: <!-- A:MON-046 -->

| MCP tool    | Operation       |
| ----------- | --------------- |
| `c64_debug` | `get_registers` |

---

## `0x32` - Registers Set

```text
cmd: MS:u8 | RC:u16 | ITEM[RC]
item: IS:u8 | RI:u8 | RV:u16
rsp: 0x31 | REGISTER_INFO
```

Register IDs are machine-dependent. Query `0x83 REGISTERS_AVAILABLE`.

Wire layout as shown. <!-- A:MON-065 -->

An item size below 3 or a body shorter than `3 + 4 * RC` is rejected with `0x80`; an unknown register ID with `0x01`. <!-- A:MON-066 -->

`0x83` lists the CPU port bytes `00` (`0x37`) and `01` (`0x38`), but `0x32` rejects them with `0x01` like an unknown ID. Write $00 and $01 with Memory Set. `LIN` and `CYC` are accepted. <!-- A:MON-142 -->

The response is the register list after the write. <!-- A:MON-067 -->

Items are applied one by one. At the first bad item (size below 3, unknown ID) the command stops with an error, and the items before it stay applied. <!-- A:MON-132 -->

C64 Bridge mapping: <!-- A:MON-046 -->

| MCP tool    | Operation       |
| ----------- | --------------- |
| `c64_debug` | `set_registers` |

---

## `0x41` - Dump

Saves emulator state to a snapshot file.

```text
cmd: SR:u8 | SD:u8 | FL:u8 | FN:str[FL]
rsp: 0x41 | empty
```

`SR = save ROMs`, `SD = save disks`. <!-- A:MON-068 -->

A snapshot that cannot be written is rejected with `0x8f`. <!-- A:MON-069 -->

C64 Bridge mapping: <!-- A:MON-046 -->

| MCP tool   | Operation       |
| ---------- | --------------- |
| `c64_vice` | `snapshot_save` |

---

## `0x42` - Undump

Loads emulator state from a snapshot file.

```text
cmd: FL:u8 | FN:str[FL]
rsp: 0x42 | PC:u16
```

Wire layout as shown. <!-- A:MON-070 -->

A snapshot that cannot be read is rejected with `0x8f`. <!-- A:MON-071 -->

C64 Bridge mapping: <!-- A:MON-046 -->

| MCP tool   | Operation          |
| ---------- | ------------------ |
| `c64_vice` | `snapshot_restore` |

---

## `0x51` - Resource Get

```text
cmd: NL:u8 | RN:str[NL]
rsp: 0x51 | RT:u8 | VL:u8 | RV:bytes[VL]
```

`RT`: `0x00 = string`, `0x01 = integer`. <!-- A:MON-072 -->

An integer resource is returned with `VL = 4` and a `u32` value. <!-- A:MON-073 -->

A string resource is returned with its length in `VL`. <!-- A:MON-074 -->

An unknown resource, or a string longer than 255 bytes, is rejected with `0x01`. <!-- A:MON-075 -->

C64 Bridge mapping: <!-- A:MON-046 -->

| MCP tool   | Operation      |
| ---------- | -------------- |
| `c64_vice` | `resource_get` |

---

## `0x52` - Resource Set

```text
cmd: RT:u8 | NL:u8 | RN:str[NL] | VL:u8 | RV:bytes[VL]
rsp: 0x52 | empty
```

`RT`: `0x00 = string`, `0x01 = integer`. <!-- A:MON-076 -->

An integer value must have `VL` of 1, 2 or 4; other lengths, and `NL` or `VL` of 0, are rejected with `0x80`. <!-- A:MON-077 -->

An `RT` other than 0 or 1 is rejected with `0x81`. <!-- A:MON-078 -->

An unknown resource is rejected with `0x01` when `RT` is `0x00` and with `0x8f` when `RT` is `0x01`. A value the resource refuses is rejected with `0x8f`. An integer value (`RT` `0x01`) for a string resource is also rejected with `0x8f`. <!-- A:MON-079 -->

A string value sent to an integer resource is converted. <!-- A:MON-080 -->

The conversion is `strtol` with base 0 and the whole text must be consumed: `16` is decimal, `0x10` hexadecimal and `010` octal, and text that is not entirely a number is rejected with `0x8f`. Not verified by an experiment. <!-- A:MON-130 -->

An integer value of 1 or 2 bytes is zero-extended, so `0xff` is 255. An integer value of 4 bytes is a signed 32-bit number, so a negative value needs 4 bytes. <!-- A:MON-131 -->

C64 Bridge mapping: <!-- A:MON-046 -->

| MCP tool   | Operation      |
| ---------- | -------------- |
| `c64_vice` | `resource_set` |

---

## `0x71` - Advance Instructions

Steps over a number of instructions.

```text
cmd: SO:u8 | IC:u16
rsp: 0x71 | empty
```

`SO` means step over subroutines. <!-- A:MON-081 -->

C64 Bridge mapping: <!-- A:MON-046 -->

| MCP tool    | Operation |
| ----------- | --------- |
| `c64_debug` | `step`    |

---

## `0x72` - Keyboard Feed

Adds PETSCII text to the keyboard buffer.

```text
cmd: TL:u8 | TC:bytes[TL]
rsp: 0x72 | empty
```

Wire layout as shown. <!-- A:MON-082 -->

Requires API version `0x02` in the command header (otherwise `0x82`). <!-- A:MON-037 -->

The text is treated as a C string: it ends at the first `0x00` byte. <!-- A:MON-083 -->

VICE keeps a queue of 16384 characters. It moves characters into the KERNAL keyboard buffer only when that buffer is completely empty, and then at most as many as the buffer holds (10), not one by one as single slots become free. A feed that does not fit the queue is dropped, and the server still answers with success; the same happens when the keyboard buffer feature is disabled in VICE. <!-- A:MON-084 -->

C64 Bridge mapping: <!-- A:MON-046 -->

| MCP tool    | Operation    |
| ----------- | ------------ |
| `c64_input` | `write_text` |
| `c64_input` | `key`        |

On VICE, both operations send their PETSCII bytes with BM `0x72`; `run_prg` and `upload_run_*` use it to type `RUN` or `SYS`. <!-- A:MON-085 -->

---

## `0x74` - Keymatrix Set

Presses or releases one key of the keyboard matrix (VICE 3.11).

```text
cmd: RW:u8 | CL:u8 | ST:u8 | FR:u16
rsp: 0x74 | empty
```

`RW` is the matrix row and `CL` the column, both 0 to 7 on a C64; `RW` `0xff` selects RESTORE. `ST` 1 presses and 0 releases. `FR` is the number of frames after which VICE releases a pressed key; 0 holds it until it is released. A state above 1 or a position outside the matrix is rejected with `0x81`. <!-- A:MON-143 -->

C64 Bridge does not send it. <!-- A:MON-046 -->

---

## `0x73` - Execute Until Return

Continues execution until just after the next `RTS` or `RTI`.

```text
cmd: empty
rsp: 0x73 | empty
```

Equivalent to the text monitor `return` command. <!-- A:MON-086 -->

C64 Bridge mapping: <!-- A:MON-046 -->

| MCP tool    | Operation     |
| ----------- | ------------- |
| `c64_debug` | `step_return` |

---

## `0x81` - Ping

```text
cmd: empty
rsp: 0x81 | empty
```

Wire layout as shown. <!-- A:MON-087 -->

C64 Bridge does not send it. <!-- A:MON-088 -->

---

## `0x82` - Banks Available

Lists machine-specific bank IDs and names.

```text
cmd: empty
rsp: 0x82 | BC:u16 | ITEM[BC]
item: IS:u8 | BI:u16 | NL:u8 | BN:str[NL]
```

Wire layout as shown. <!-- A:MON-089 -->

Required for banked memory support; C64 Bridge uses it to resolve the `bank` argument of `c64_memory` `read`. <!-- A:MON-090 -->

---

## `0x83` - Registers Available

Lists machine-specific register IDs and names.

```text
cmd: MS:u8
rsp: 0x83 | RC:u16 | ITEM[RC]
item: IS:u8 | RI:u8 | RS:u8 | NL:u8 | RN:str[NL]
```

`RS` is register size in bits. <!-- A:MON-091 -->

C64 Bridge mapping: <!-- A:MON-046 -->

| MCP tool    | Operation        |
| ----------- | ---------------- |
| `c64_debug` | `list_registers` |

---

## `0x84` - Display Get

Gets the current display buffer.

```text
cmd: VC:u8 | FM:u8
rsp: 0x84 | FL:u32 | DW:u16 | DH:u16 | XO:u16 | YO:u16 | IW:u16 | IH:u16 | BP:u8 | BL:u32 | BD:bytes[BL]
```

Wire layout as shown. <!-- A:MON-092 -->

| Field     | Meaning                                                  |
| --------- | -------------------------------------------------------- |
| `VC`      | C128 only: true = VIC-II, false = VDC. Ignored otherwise |
| `FM`      | Format. `0x00 = indexed 8-bit`                           |
| `FL`      | Length of the fields from `DW` to `BP`: 13               |
| `DW`,`DH` | Size of the whole display buffer                         |
| `XO`,`YO` | Offset of the inner display area                         |
| `IW`,`IH` | Inner display area size                                  |
| `BP`      | Bits per pixel                                           |
| `BD`      | Display buffer                                           |

`FM` other than `0x00` is rejected with `0x81`. <!-- A:MON-093 -->

Requires API version `0x02` in the command header (otherwise `0x82`). <!-- A:MON-037 -->

`BL` is `DW * DH` and the response body holds all `BL` bytes of `BD` (VICE 3.11). A VICE 3.9 or 3.10 body ends 4 bytes before the end of `BD`. <!-- A:MON-094 -->

Measured on `x64sc` 3.10 PAL with the default resource `VICIIBorderMode` 0 (normal borders): `DW` 504, `DH` 312, `XO` 136, `YO` 51, `IW` 320, `IH` 200, `BP` 8. <!-- A:MON-095 -->

The 320 x 200 inner area does not start at buffer row `YO` but one row above it, at row 50: `XO` is the column of its first pixel, `YO - 1` is its first row. In the buffer, the pixel at (136, 50) is the first pixel of the inner area and the row 250 is already below it. A crop with `XO`, `YO`, `IW` and `IH` loses the first row of the inner area and takes one row of the border below it. This offset is recorded with `VICIIBorderMode` 0 only; for the other border modes the offset is not verified (the source suggests it differs: the buffer row L shows a different raster line in full-border mode). <!-- A:MON-136 -->

On `x64sc` PAL with `VICIIBorderMode` 0, pixels outside the displayed area (384 x 272) are 0; the border inside the displayed area holds real colour indices. The displayed area starts at (104, 15), so it covers the columns 104 to 487 and the rows 15 to 286. Colour index 0 is also black, so a black border pixel cannot be told from a pixel outside the displayed area. The row below the displayed area (row 287) is not zeroed by the branch that zeroes the rows above and below, and its content is not determined here. NTSC and PAL-N use other constants and are not measured. The other border modes change the displayed area (the source gives 408 x 293 at (92, 5) for full borders on PAL), while the canvas stays 504 x 312; this is derived from source and not measured. <!-- A:MON-096 -->

`c64_graphics` `capture_frame` returns this 504 x 312 canvas by default on VICE. Its argument `area` set to `displayed` crops each frame to the displayed area, which is 384 x 272, the size of the video stream frame of an Ultimate in PAL mode (measured on a U64; the C64U and NTSC stream sizes are not verified); that the displayed area and the stream show the same picture area at the same coordinates is not verified. The crop is known only for the 504 x 312 canvas; for another canvas size the whole canvas is returned with a warning. The tool does not read `VICIIBorderMode`: with a border mode other than 0 the canvas is still 504 x 312, so the crop for mode 0 is applied and the result is not the displayed area (not verified on VICE). <!-- A:MON-137 -->

C64 Bridge mapping: <!-- A:MON-046 -->

| MCP tool       | Operation       |
| -------------- | --------------- |
| `c64_graphics` | `capture_frame` |

---

## `0x85` - VICE Info

Gets VICE version information.

```text
cmd: empty
rsp: 0x85 | ML:u8 | MV:bytes[ML] | SL:u8 | SV:bytes[SL]
```

`MV` is the 4 bytes major, minor, build, patch: `03 0a 00 00` for VICE 3.10.0.0. <!-- A:MON-097 -->

`SV` is the SVN revision as `u32`, `0` in release builds. <!-- A:MON-098 -->

C64 Bridge mapping: <!-- A:MON-046 -->

| MCP tool   | Operation |
| ---------- | --------- |
| `c64_vice` | `version` |

---

## `0x86` - CPU History

Gets executed instruction history.

```text
cmd: MS:u8 | HC:u32
rsp: 0x86 | HC:u32 | HISTORY_ITEM[HC]

history_item:
IS:u8 | RC:u16 | REGISTER_ITEM[RC] | CL:u64 | IL:u8 | IB:bytes[IL]

register_item:
RS:u8 | REGISTER_INFO_BODY:bytes[RS]
```

`REGISTER_INFO_BODY` is:

```text
RI:u8 | RV:u16
```

Wire layout as shown. <!-- A:MON-099 -->

`CL` is CPU clock. `IB` is instruction bytes. <!-- A:MON-100 -->

In VICE 3.10 every item holds 8 registers: `PC`, `A`, `X`, `Y`, `SP`, `FL`, `LIN`, `CYC`. This is the order of the Registers Available (`0x83`) list without the CPU port bytes `00` and `01`; match them by register ID. `LIN` and `CYC` are `0xffff`. <!-- A:MON-101 -->

`IL` is 4: opcode, two operand bytes and `0xff`. <!-- A:MON-102 -->

`HC` in the response is the number of items returned. `HC` in the command must be at least 1 (otherwise `0x81`). <!-- A:MON-103 -->

VICE stores `HC` in 16 bits, so only values up to 65535 mean what they say: 65536 becomes 0 and is rejected with `0x81`, and 70000 is handled as 4464. <!-- A:MON-138 -->

C64 Bridge mapping: `c64_debug` uses it for CPU history in `diagnose`, `profile_frame`, `trace` and `try_run`. <!-- A:MON-046 -->

---

## `0x91` - Palette Get

Gets current palette colors.

```text
cmd: VC:u8
rsp: 0x91 | PC:u16 | ITEM[PC]
item: IS:u8 | RR:u8 | GG:u8 | BB:u8
```

Wire layout as shown. <!-- A:MON-104 -->

`VC` has the same C128 VIC-II/VDC meaning as `DISPLAY_GET`. <!-- A:MON-105 -->

`x64sc` 3.10 returns 16 entries with `IS = 3`. <!-- A:MON-106 -->

C64 Bridge does not send it; it converts frames with its own fixed C64 palette. <!-- A:MON-088 -->

---

## `0xa2` - Joyport Set

```text
cmd: PN:u16 | PV:u16
rsp: 0xa2 | empty
```

Wire layout as shown. <!-- A:MON-107 -->

`PN` is 0-based on a C64: 0 is control port 1, 1 is control port 2. <!-- A:MON-108 -->

An unknown port is rejected with `0x01`; a value above `0xff` with `0x81`. <!-- A:MON-109 -->

The command only drives the joyport device "I/O simulation" (device ID 37). <!-- A:MON-110 -->

C64 Bridge mapping: <!-- A:MON-046 -->

| MCP tool    | Operation  |
| ----------- | ---------- |
| `c64_input` | `joystick` |

On VICE, `c64_input` `joystick` first sets the resource `JoyPortNDevice` to the I/O simulation device, then sends BM `0xa2`, and restores the previous device on release. <!-- A:MON-111 -->

---

## `0xa3` - Joystick Set

Sets the joystick lines of a control port (VICE 3.11).

```text
cmd: PN:u8 | JV:u16 | FR:u16
rsp: 0xa3 | empty
```

`PN` is 1-based: 1 is control port 1, 2 is control port 2. Bits 0 to 4 of `JV` are up, down, left, right and fire, and a set bit is pressed. `FR` is the number of frames after which VICE releases the lines; 0 holds them until they are changed. An unknown port or a value above `0x0fff` is rejected with `0x81`. <!-- A:MON-144 -->

C64 Bridge does not send it. <!-- A:MON-046 -->

---

## `0xb2` - Userport Set

```text
cmd: UV:u16
rsp: 0xb2 | empty
```

Wire layout as shown. <!-- A:MON-112 -->

C64 Bridge does not send it. <!-- A:MON-088 -->

---

## `0xaa` - Exit

Exits the monitor and resumes emulation until the next breakpoint.

```text
cmd: empty
rsp: 0xaa | empty
```

Wire layout as shown. <!-- A:MON-113 -->

C64 Bridge mapping: <!-- A:MON-046 -->

| MCP tool     | Operation |
| ------------ | --------- |
| `c64_debug` | `continue_execution` |

---

## `0xbb` - Quit

Quits VICE.

```text
cmd: empty
rsp: 0xbb | empty
```

Wire layout as shown. <!-- A:MON-114 -->

C64 Bridge sends it to shut down a VICE process that it started; it is not an MCP operation. <!-- A:MON-115 -->

---

## `0xcc` - Reset

Resets system or drive.

```text
cmd: RS:u8
rsp: 0xcc | empty
```

`RS`: `0x00 = reset system`, `0x01 = power-cycle system`, `0x08..0x0b = reset drives 8..11`. <!-- A:MON-116 -->

Any other value also resets the system (soft reset). <!-- A:MON-117 -->

C64 Bridge sends only `0x00` (`c64_system` `reset` and `reboot`, which do the same on VICE) and `0x08..0x0b` (`c64_drive` `reset`); it never sends the power-cycle value `0x01` itself. <!-- A:MON-139 -->

C64 Bridge mapping: <!-- A:MON-046 -->

| MCP tool     | Operation |
| ------------ | --------- |
| `c64_system` | `reset`   |
| `c64_system` | `reboot`  |
| `c64_drive`  | `reset`   |

---

## `0xdd` - Autostart / Autoload

Loads a program and, when `RL` is set, runs it. The monitor exits so that the autostart can proceed.

VICE power-cycles the machine before it loads, with `RL` 0 as well as with `RL` 1, so RAM gets the power-up pattern (blocks of $FF and $00), not zeros. A disk image is attached to drive 8, whatever drive the caller has in mind, and the first program is loaded. When the image does not work in the current drive type, VICE also changes the resource `Drive8Type` (autostart.c:1792-1815); the change stays after the autostart. <!-- A:MON-140 -->

```text
cmd: RL:u8 | FI:u16 | FL:u8 | FN:str[FL]
rsp: 0xdd | empty
```

`RL` means run after loading. `FI` is file index inside disk image, use `0x0000` for default. <!-- A:MON-118 -->

A file that cannot be autostarted is rejected with `0x8f`. <!-- A:MON-119 -->

The VICE manual says autostart "returns to the monitor"; in VICE 3.10 that applies only to a snapshot, not to a PRG or disk image. <!-- A:MON-120 -->

C64 Bridge mapping: `c64_disk` `mount` on VICE uses it with `RL = 0` for disk images on drive 8. <!-- A:MON-046 -->

`run_prg` and `upload_run_*` do not use it; they write memory (`0x02`) and type `RUN` or `SYS` (`0x72`). <!-- A:MON-121 -->

---

# Shared and Event Responses

## `0x00` - Invalid / Error

```text
body: empty
```

Inspect the response header error code. <!-- A:MON-122 -->

---

## `0x11` - Checkpoint Info

```text
CN:u32 | CH:u8 | SA:u16 | EA:u16 | ST:u8 | EN:u8 | OP:u8 | TM:u8 | HC:u32 | IC:u32 | CE:u8 | MS:u8
```

The layout is 23 bytes. <!-- A:MON-123 -->

| Field     | Meaning                                |
| --------- | -------------------------------------- |
| `CN`      | Checkpoint number                      |
| `CH`      | Currently hit                          |
| `SA`,`EA` | Inclusive address range                |
| `ST`      | Stop when hit                          |
| `EN`      | Enabled                                |
| `OP`      | `0x01 load`, `0x02 store`, `0x04 exec` |
| `TM`      | Temporary                              |
| `HC`      | Hit count                              |
| `IC`      | Ignore count                           |
| `CE`      | Has condition                          |
| `MS`      | Memspace                               |

---

## `0x31` - Register Info

```text
RC:u16 | ITEM[RC]
item: IS:u8 | RI:u8 | RV:u16
```

`IS` is always 3. Query `0x83 REGISTERS_AVAILABLE` before interpreting `RI`. <!-- A:MON-124 -->

---

## `0x61` - JAM Event

```text
body: empty
```

Emitted with `request_id = 0xffffffff`. The VICE manual lists a `PC:u16` body; VICE 3.10 sends none. <!-- A:MON-125 -->

---

## `0x62` - Stopped Event

```text
PC:u16
```

Emitted with `request_id = 0xffffffff`. <!-- A:MON-126 -->

---

## `0x63` - Resumed Event

```text
PC:u16
```

Emitted with `request_id = 0xffffffff`. <!-- A:MON-127 -->

---

# Command Summary <!-- A:MON-128 -->

| Command              |    Hex |          Direct Response | C64 Bridge surface                                                                  |
| -------------------- | -----: | -----------------------: | ----------------------------------------------------------------------------------- |
| Memory Get           | `0x01` |                   `0x01` | `c64_memory.read`, `c64_memory.read_screen`, `c64_memory.wait_for_text`             |
| Memory Set           | `0x02` |                   `0x02` | `c64_memory.write`                                                                  |
| Checkpoint Get       | `0x11` |                   `0x11` | `c64_debug.get_checkpoint`                                                          |
| Checkpoint Set       | `0x12` |                   `0x11` | `c64_debug.create_checkpoint`                                                       |
| Checkpoint Delete    | `0x13` |                   `0x13` | `c64_debug.delete_checkpoint`                                                       |
| Checkpoint List      | `0x14` | many `0x11`, then `0x14` | `c64_debug.list_checkpoints`                                                        |
| Checkpoint Toggle    | `0x15` |                   `0x15` | `c64_debug.toggle_checkpoint`                                                       |
| Condition Set        | `0x22` |                   `0x22` | `c64_debug.set_condition`                                                           |
| Registers Get        | `0x31` |                   `0x31` | `c64_debug.get_registers`                                                           |
| Registers Set        | `0x32` |                   `0x31` | `c64_debug.set_registers`                                                           |
| Dump                 | `0x41` |                   `0x41` | `c64_vice.snapshot_save`                                                            |
| Undump               | `0x42` |                   `0x42` | `c64_vice.snapshot_restore`                                                         |
| Resource Get         | `0x51` |                   `0x51` | `c64_vice.resource_get`                                                             |
| Resource Set         | `0x52` |                   `0x52` | `c64_vice.resource_set`                                                             |
| Advance Instructions | `0x71` |                   `0x71` | `c64_debug.step`                                                                    |
| Keyboard Feed        | `0x72` |                   `0x72` | `c64_input.write_text`, `c64_input.key`                                             |
| Execute Until Return | `0x73` |                   `0x73` | `c64_debug.step_return`                                                             |
| Keymatrix Set        | `0x74` |                   `0x74` | not used                                                                            |
| Ping                 | `0x81` |                   `0x81` | not used                                                                            |
| Banks Available      | `0x82` |                   `0x82` | `c64_memory.read` with `bank`                                                       |
| Registers Available  | `0x83` |                   `0x83` | `c64_debug.list_registers`                                                          |
| Display Get          | `0x84` |                   `0x84` | `c64_graphics.capture_frame`                                                        |
| VICE Info            | `0x85` |                   `0x85` | `c64_vice.version`                                                                  |
| CPU History          | `0x86` |                   `0x86` | `c64_debug` history in `diagnose`, `profile_frame`, `trace`, `try_run`               |
| Palette Get          | `0x91` |                   `0x91` | not used                                                                            |
| Joyport Set          | `0xa2` |                   `0xa2` | `c64_input.joystick`                                                                |
| Joystick Set         | `0xa3` |                   `0xa3` | not used                                                                            |
| Userport Set         | `0xb2` |                   `0xb2` | not used                                                                            |
| Exit                 | `0xaa` |                   `0xaa` | `c64_debug.continue_execution`                                                      |
| Quit                 | `0xbb` |                   `0xbb` | managed VICE lifecycle                                                              |
| Reset                | `0xcc` |                   `0xcc` | `c64_system.reset`, `c64_system.reboot`, `c64_drive.reset`                          |
| Autostart / Autoload | `0xdd` |                   `0xdd` | `c64_disk.mount` (disk images, drive 8)                                             |

The last column names the C64 Bridge operations that send the command. <!-- A:MON-046 -->

---

# C64 Bridge Implementation Guidance

## Public MCP API First

LLM agents should prefer the public C64 Bridge MCP tools over raw VICE protocol details.

Examples:

| User intent                     | Prefer                                    |
| ------------------------------- | ----------------------------------------- |
| Read memory at `$0801`          | `c64_memory` with `op = read`             |
| Write bytes to RAM              | `c64_memory` with `op = write`            |
| Show the current text screen    | `c64_memory` with `op = read_screen`      |
| Type `LOAD"*",8,1` then Return  | `c64_input` with `op = write_text`        |
| Tap a function key or Return    | `c64_input` with `op = key`               |
| Simulate joystick fire or left  | `c64_input` with `op = joystick`          |
| Capture the current video frame | `c64_graphics` with `op = capture_frame`  |
| Set a breakpoint                | `c64_debug` with `op = create_checkpoint` |
| List breakpoints                | `c64_debug` with `op = list_checkpoints`  |
| List registers                  | `c64_debug` with `op = list_registers`    |
| Read PC and A                   | `c64_debug` with `op = get_registers`     |
| Step one instruction            | `c64_debug` with `op = step`              |
| Step until return               | `c64_debug` with `op = step_return`       |
| Continue execution              | `c64_debug` with `op = continue_execution` |
| Reset VICE                      | `c64_system` with `op = reset`            |
| Change a VICE setting           | `c64_vice` with `op = resource_set`       |

## Backend Selection

If both C64 Ultimate and VICE are configured, call `c64_select_backend` with these arguments before making VICE-specific requests:

```json
{
  "op": "select",
  "backend": "vice"
}
```

Use backend switching instead of assuming the active backend is already VICE.

## Internal VICE Backend Rules

A client of the binary monitor should:

- keep binary monitor request IDs internal;
- correlate direct replies by request ID;
- treat the protocol as asynchronous;
- buffer or route asynchronous events separately from command responses;
- decode binary data internally;
- cache register metadata from `REGISTERS_AVAILABLE`;
- cache bank metadata from `BANKS_AVAILABLE`;
- refresh cached metadata if the VICE machine type changes.

C64 Bridge returns memory and display payloads from MCP tools as hex strings or files, not raw byte arrays. <!-- A:MON-129 -->

## Suggested VICE Initialization

After connecting to the VICE binary monitor:

1. Send `PING` (optional; every command works as a liveness check).
2. Send `VICE_INFO`.
3. Send `BANKS_AVAILABLE`.
4. Send `REGISTERS_AVAILABLE` for main memspace.
5. Cache register and bank mappings.
6. Drain or classify any asynchronous monitor events. The first command stops the CPU; send `0xaa` when the machine should run.

---

# Attribution

This reference is derived from the VICE binary monitor documentation and the VICE 3.10 source.

VICE is licensed under GPL v2 or later. Copyright belongs to the VICE authors as listed here:

[https://vice-emu.sourceforge.io/index.html#copyright](https://vice-emu.sourceforge.io/index.html#copyright)

The VICE manual describes the protocol:

[https://vice-emu.sourceforge.io/vice_13.html](https://vice-emu.sourceforge.io/vice_13.html)

When this document and the manual disagree, this document follows the 3.10 source and experiments, and names the difference.
