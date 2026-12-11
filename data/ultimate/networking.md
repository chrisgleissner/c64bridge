# Ultimate Networking: Host, Peer and Modem Paths

**Summary:** A C64 program on an Ultimate can reach a host or another Ultimate in four ways: UCI TCP/UDP client sockets, UCI HTTP requests to a peer's REST API, writes into its RAM or REU through TCP port 64 (the Ultimate DMA Service), and the ACIA modem emulation (dial-out and a TCP listener). <!-- A:NET-002 -->
**Read when:** a game needs multiplayer or high scores, a host must feed a running program, a program should act as a BBS or terminal, or two Ultimates must talk to each other.

Sources: GideonZ/1541ultimate `8094c166` (2026-12-03; "3.15a" = tag `v3.15a`; the registry has line references) and own measurements. Scope of measured values unless stated:
**U64** = Ultimate 64 Elite build `ea0ec543` (master of 2026-11-09, reports 3.15a), runs of 2026-12-03 to 2026-12-11 (2026-11-30: unrecorded build reporting 3.15a); **C64U** = C64 Ultimate 1.2.1 (`31687dbd`, earlier runs `3811a3e2`; closed firmware, stated only where measured), 2026-11-30 to 2026-12-11; **U2+L** = `bc1e47f8`, 2026-12-11; **master** = 1541ultimate `efaa8c75` of 2026-12-10, loaded into the U64's RAM over JTAG, 2026-12-11. One wired LAN. C64-side times: CIA 2 timers at PAL 985,248 Hz; host-timed values are marked. "Not verified on hardware" = from source or plan. U64E2 not measured. Register protocol: c64://ultimate/uci; REU: c64://ultimate/reu.

## Paths at a glance

Scope: U64, 2026-12-10, host as peer, medians unless stated. Port 64 from a host also on the C64U.

| Path | Direction | Configured on | Latency | Throughput | Notes |
|---|---|---|---|---|---|
| UCI TCP client to a host | both | the host runs a server | round trip 3.1 ms (1 byte), 10.8 ms (64 bytes), 95 ms (892 bytes) | limited by the C64 copy loop | needs only `Command Interface` | <!-- A:NET-010 -->
| UCI UDP client to a host | both, replies only from the opened address and port | the host | 3.1 ms (1 byte), 10.7 ms (64 bytes) | as above | delivery not guaranteed (0 of 240 lost in the run) | <!-- A:NET-011 -->
| UCI HTTP target to a peer's REST | C64 reads or writes the peer | peer REST enabled | `readmem` 30 ms median (27 to 38 ms; the U64 reading its own REST) | small | outside the frame loop | <!-- A:NET-012 -->
| Port 64 from a C64 program | C64 writes the peer's RAM or REU | peer `Ultimate DMA Service` (default Enabled) | 1-byte frame costs the sender about 1.7 ms (7-byte WRITE_SOCKET to a host server) | 892-byte UDP writes to a host (not to port 64): 21.6 KiB/s with a 40-cycle copy loop, 56 KiB/s with 14 cycles; receive rate into an REU not measured | no network read needed on the receiving side | <!-- A:NET-013 -->
| ACIA modem listener | host or peer connects in | `ACIA (6551) Mapping`, `Listening Port` | call answered (`RING`, `ATA`, `CONNECT`) 30 ms after the host connects (20 ms tuned); 1-byte round trip 20 ms (default), 10 ms (tuned) | 8 KiB echoed in 3 to 7 s (default), 2 to 4 s (tuned) | one connection at a time | <!-- A:NET-014 -->
| ACIA modem dialer | C64 connects out | as above | `CONNECT` about 5.5 ms after the last command character | as above | `ATDT host:port` | <!-- A:NET-015 -->
| Host relay | both | a server both devices dial | 3 to 11 ms per client for 1 to 64 bytes; two devices through one relay not measured | as the client sockets | usual design for more than two players | <!-- A:NET-016 -->

## UCI socket semantics and limits

- Client only: no listen, accept or DNS command; names are resolved inside the open commands. <!-- A:UCI-140 A:UCI-158 -->
  Public master since 2026-12-04 adds `OPEN_UDP_LOCAL` (`03 0A`), a UDP open from a local port the program chooses; 3.15a and C64U 1.2.1 do not have it (c64://ultimate/uci). <!-- A:UCI-243 A:UCI-247 -->
- At most 16 sockets (32 on master since 2026-12-10), all closed at a C64 reset (U64, C64U, U2+L). The lwIP netconns are the same 16 and the firmware services hold 7: a U64 program opened 9 TCP sockets (25 on master). With none left, REST and port 64 answered new connections with a reset and the program could not be stopped remotely (U64 3.15a, once; a firmware reload recovered it). Keep a few free. <!-- A:UCI-157 -->
  Close unneeded UDP sockets: each takes one lwIP UDP control block from a pool of 8 (12 on master since 2026-12-04); services hold 4, so 4 UDP sockets open (8 on master) and the next open answers `85,ERROR OPENING SOCKET` (U64, C64U, U2+L). <!-- A:NET-155 -->
  Check the status of every open and close; a failed open is not packet loss. <!-- A:NET-156 -->
  UDP sockets are connected: datagrams from any other address or port are dropped (0 of 100 datagrams from another port of the same host were delivered after the opened peer's datagram arrived; other source addresses not tried). <!-- A:UCI-159 -->
  Local UDP ports are allocated in sequence (62724, 62725, ... in eight opens; a TCP open in between took none; U64, 2026-12-05). By source, that build and 3.15a have no command that returns the local port, so two devices cannot arrange a UDP rendezvous without a third party. <!-- A:NET-020 -->
- READ_SOCKET on an empty socket waits 40 ms and returns `02,NO DATA: 11` (37.6 to 41.6 ms, TCP and UDP, C64U and U64, 2026-12-03); master since 2026-12-03 answers at once (2.1 to 2.5 ms, U64 `efaa8c75`). <!-- A:UCI-142b A:UCI-143 -->
  One command is in flight at a time, so a blocking READ in the frame loop costs two to three frames. <!-- A:NET-021 -->
  Push the READ and poll the status register once per frame, or read only after data is expected. <!-- A:UCI-144 -->
  A READ returns at most 1472 bytes; request at most 512 for older firmware (c64://ultimate/uci). <!-- A:UCI-145 A:UCI-146 -->
- A small command costs about 1.7 ms before any data moves (7-byte WRITE_SOCKET including the TCP send; IDENTIFY answers after 0.13 ms, 4.0 ms with the response copy); the rest is the C64's copy loop through `$DF1D/$DF1E`. <!-- A:NET-022 -->
  892-byte UDP writes to a host: 40 cycles per byte gave 21.6 KiB/s (40.3 ms), 14 cycles per byte 56.2 KiB/s (15.5 ms). <!-- A:NET-023 -->
- A command holds at most 895 bytes. <!-- A:UCI-047 -->
  WRITE_SOCKET `03 11 <h>` leaves 892 payload bytes. A longer command is cut to 895 bytes without an error. <!-- A:UCI-048 -->
- OPEN_TCP to an address that does not answer blocks for about 18 s (c64://ultimate/uci); open sockets behind a status screen, not in the game loop. <!-- A:UCI-155 -->
  A TCP open to a LAN peer took a median of 3.2 to 3.4 ms, C64-timed (U64, PAL, 2026-12-05). <!-- A:NET-024 -->
- Connecting to the device's own address depends on the firmware: c64://ultimate/uci (issue 239).
- Network commands run on their own firmware task since master commit `19d521876` (2026-11-07), which 3.15a and C64U 1.2.1 do not contain. After a C64 reset that aborted an OPEN_TCP to a silent host, the next command was not served within the 13.6 s the program waited on 3.15a (U64) and 14.0 s (C64U); master and the U2+L (`bc1e47f8`) served it after 2.9 s. REST answered in every run. <!-- A:NET-025 -->

## Waiting for socket data (one program for old and new firmware)

READ_SOCKET wait on an empty socket (source): none in v3.11, about 4 s in v3.12, 40 ms from v3.12a to 3.15a. <!-- A:UCI-242 -->
Public master since 2026-12-03 does not wait. <!-- A:UCI-143 -->
An empty socket always answers count `$FFFF` with status `02,NO DATA: 11`; a TCP connection closed by the peer: `01,CONNECTION CLOSED BY HOST`. <!-- A:NET-150 -->
In 3.15a and master, another number after `02,NO DATA:` is a socket error that waiting does not clear, for example `9` for a handle the network target does not own. <!-- A:NET-151 -->

Rules for a program that has to work on both:

- No READ count as timeout: 500 empty reads are about 20 s at 40 ms each and far less without the wait. <!-- A:NET-152 -->
- Bound each wait by time (frames, CIA time-of-day clock or KERNAL jiffy clock). <!-- A:NET-152 -->
- Status `02` (count `$FFFF`) = nothing yet, `01` = closed; check the status before using the count as a length. <!-- A:NET-152 -->
- No tight polling loop: READ once per frame or jiffy, or a fixed small number of times per frame. <!-- A:NET-152 -->
- Do not rely on the 40 ms wait to collect segments that arrive apart: append what each READ returns until the protocol unit (length, terminator, option sequence) is complete. <!-- A:NET-152 -->
- One READ right after a request is not enough: retry until the time limit. <!-- A:NET-152 -->
- Optional runtime detection: time one READ on a socket that cannot have data yet (a UDP socket before the first WRITE) and check that it answers `02`: two or more jiffies = the firmware waits, 0 or 1 = it answers at once. The program must not need the result to be correct. <!-- A:NET-153 -->

Pattern (uses `uci_cmd`, `cmdp`, `rbuf`, `sbuf` of the minimal routine in c64://ultimate/uci); one READ per jiffy at most; needs the KERNAL interrupt for the jiffy clock `$A2`. <!-- A:NET-154 -->
A waiting READ delays the return by up to its own length (40 ms, about 4 s on v3.12). <!-- A:UCI-242 -->

```
; in:  wd_cmd+2 = socket handle, X = time limit in jiffies (1..200, 1/60 s)
; out: C=0 data: count in rbuf, rbuf+1; bytes from rbuf+2 (at most 253)
;      C=1: A=0 time limit reached, A=1 closed by the peer, A=2 other status
JIFFY = $a2
wait_data:
        stx wd_limit
        lda JIFFY
        sta wd_start
wd_try: lda #<wd_cmd
        sta cmdp
        lda #>wd_cmd
        sta cmdp+1
        ldx #5
        jsr uci_cmd
        lda sbuf        ; status "0n,..."
        cmp #$30
        bne wd_err
        lda sbuf+1
        cmp #$30        ; 00,OK
        beq wd_data
        cmp #$34        ; 04,DATAGRAM TRUNCATED
        beq wd_data
        cmp #$31        ; 01,CONNECTION CLOSED BY HOST
        beq wd_closed
        cmp #$32        ; 02,NO DATA
        bne wd_err
        lda JIFFY
wd_tick: cmp JIFFY      ; next READ in the next jiffy
        beq wd_tick
        lda JIFFY
        sec
        sbc wd_start
        cmp wd_limit
        bcc wd_try
        lda #0
        sec
        rts
wd_data: clc
        rts
wd_closed: lda #1
        sec
        rts
wd_err: lda #2
        sec
        rts
wd_cmd: .byte $03, $10, 0, 253, 0       ; READ_SOCKET, handle, length 253
wd_limit: .byte 0
wd_start: .byte 0
```

A game does not call this in its frame loop: one pushed READ, status polled once per frame, frames counted. <!-- A:UCI-144 A:NET-152 -->

## Port 64: the Ultimate DMA Service

TCP port 64 accepts frames that act on the machine. <!-- A:NET-001 -->
The item `Ultimate DMA Service` in `Network Settings` defaults to `Enabled` (U64, U2+L; `Disabled` on the C64U 1.2.1, ULT-094). <!-- A:NET-030 -->
Frame layout: <!-- A:NET-031 -->

| Field | Size | Content |
|---|---|---|
| command | 2 bytes, little endian | `$FFxx` |
| length | 2 bytes, little endian | payload length; 3 bytes for mount, run image and run CRT |
| payload | length bytes | command specific |

| Command | Payload | Effect |
|---|---|---|
| `FF01` / `FF02` | program file | load / load and run | <!-- A:NET-032 -->
| `FF03` | text | write to the keyboard buffer: the payload is copied to `$0277` and the count to `$00C6` without a limit, so more than 10 bytes overwrite `$0281` and up (KERNAL buffer size 10) | <!-- A:NET-033 -->
| `FF04` | - | reset | <!-- A:NET-034 -->
| `FF05` | `length` bytes, ignored | wait: the firmware first reads `length` payload bytes like for every command, then waits `length` RTOS ticks (200 Hz); length 0 returns at once (keep-alive). C64U: length 200 with no payload consumed the next frame as its payload; with 200 filler bytes the next frame took effect 1,020 ms later (one run) | <!-- A:NET-035 -->
| `FF06` | `<addr:16 LE> <data>` | write C64 RAM | <!-- A:NET-036 -->
| `FF07` | `<offset:24 LE> <data>` | write REU; the offset wraps at 16 MB | <!-- A:NET-037 -->
| `FF08` | `<2 bytes> <image>` | install a KERNAL image (the first two payload bytes are skipped); not verified on hardware | <!-- A:NET-046 -->
| `FF09` | address | jump | <!-- A:NET-038 -->
| `FF0A` / `FF0B` | image | mount / mount and run a disk image | <!-- A:NET-039 -->
| `FF0C` | - | power off (U64 family; on a cartridge the firmware answers the equivalent request with "not implemented") | <!-- A:NET-040 -->
| `FF0D` | CRT file | run a cartridge image | <!-- A:NET-041 -->
| `FF0E` | - | identify; the reply is one length byte followed by the product string, on the same socket (`*** C64 Ultimate (V1.50) 1.2.1 ***`, C64U) | <!-- A:NET-042 -->
| `FF1F` | password | authenticate; the reply is one byte, 1 = accepted, 0 = refused (a refusal is delayed by 1 s and the connection is closed) | <!-- A:NET-043 -->
| `FF20`-`FF22` / `FF30`-`FF32` | stream parameters | start / stop the video, audio and debug streams; compiled for the U64 family only; the start payload is an optional 16-bit buffer size followed by the `address[:port]` text | <!-- A:NET-044 -->

Other commands exist in the source; they are not meant for programs. <!-- A:NET-045 -->

- Length field: 16 bits for every command except `FF0A`, `FF0B` and `FF0D`, which add a third length byte. <!-- A:NET-050 -->
  The payload of `FF06` starts with a 2-byte address and that of `FF07` with a 3-byte offset, so one frame carries at most 65,533 data bytes for `FF06` and 65,532 for `FF07`. <!-- A:NET-051 -->
  A larger transfer needs several frames. <!-- A:NET-052 -->
  A C64 program is further limited by the UCI command size (below). <!-- A:NET-053 -->
  The receive buffer holds 200,000 bytes: master since commit `bb4d0eddc` (2026-11-06) skips a larger payload; 3.15a and earlier master builds such as `ea0ec543` truncate it and then parse the rest as commands. <!-- A:NET-054 -->
  Master since commit `bb4d0eddc` (2026-11-06) gives up a frame after 30 s without progress (`SOCKET_DMA_STALL_MS`); 3.15a and earlier master builds such as `ea0ec543` have no such limit and act on a partial payload. <!-- A:NET-055 -->
- One client at a time: the service accepts, serves and closes one connection before it accepts the next. <!-- A:NET-060 -->
  A second client's write appeared only after the first connection went idle (C64U). <!-- A:NET-061 -->
- Firmware 3.15a closes a connection after about 1 s without data. <!-- A:NET-062 -->
  The next send is lost and the one after fails with `12,SEND ERROR` on the C64, or `Broken pipe` on a host. <!-- A:NET-063 -->
  Master since commit `bb4d0eddc` (2026-11-06) keeps an authenticated client open: its read loop waits without limit between commands, and TCP keep-alive (20 s idle, 3 probes 5 s apart) reaps dead peers. No release contains that commit yet. <!-- A:NET-064 -->
  On such a build one idle client blocks every other client until it disconnects or is reaped; a host tool that keeps the socket open can lock out a C64 program on another Ultimate. Measured on the U2+L test build `bc1e47f8` (contains the commit), 2026-12-04; not on a U64. <!-- A:NET-065 -->
  On 3.15a send a frame at least every 0.5 s (for example `FF05` with length 0) and reopen the socket after `12,SEND ERROR`. <!-- A:NET-066 -->
  C64U closes an idle connection as well, after about 1.0 to 1.2 s (1,005 to 1,216 ms from the connect; a second client's frame took effect only after that). <!-- A:NET-067 -->
  The U64 (`ea0ec543` does not contain `bb4d0eddc`) also closes after about 1 s (1,001 and 1,019 ms, 2026-12-04). <!-- A:NET-068 -->
- Largest `FF06` payload through one UCI write: 895 - 3 (UCI header) - 4 (frame header) - 2 (address) = 886 bytes. <!-- A:NET-070 -->
  An `FF06` frame with 888 data bytes (UCI command 3 + 4 + 2 + 888 = 897 bytes) was cut to 895 bytes; the target RAM had not changed before the next frame was sent, and that next frame was not executed, so the stream was out of step (through a host relay, U64, 2026-12-05). By source, the service waits for the 2 missing bytes and takes them from the next frame. <!-- A:NET-071 -->
- Security: anyone on the LAN who reaches port 64 can write memory, reset or power off the machine unless `Network Password` is set. <!-- A:NET-072 -->
  With a password the client sends `FF1F` first; any other first command closes the connection. <!-- A:NET-073 -->
  Set it for any networked game. <!-- A:NET-074 -->
- Host side: a 1-byte `FF06` was visible through REST `readmem` after 19.43 ms median over 50 writes; fastest REST read 13.68 ms (host-timed, U64, 2026-12-05). <!-- A:NET-075 -->

## Modem emulation (ACIA, SwiftLink)

Scope: U64 unless noted.

- Items (store `Modem Settings`): `Modem Interface`, `ACIA (6551) Mapping` (`Off`, `DE00/IRQ`, `DE00/NMI`, `DF00/IRQ`, `DF00/NMI`, `DF80/IRQ`, `DF80/NMI`), `Hardware Mode` (SwiftLink or Turbo232), `Listening Port` (default 3000), `Do RING sequence` (default Enabled), `Drop connection on DTR low` (default Enabled), `Set Socket Opt TCP_NODELAY` (default Disabled), `Loop Delay` (1 to 20 in steps of 10 ms, default 2 meaning 20 ms; 1 means 10 ms). <!-- A:NET-080 -->
  The mappings `DF00` and `DF80` overlap the REU and Ultimate Audio registers with no arbitration: with the REU enabled an ACIA at `DF00` delivered corrupted bytes, and with `Map Ultimate Audio $DF20-DFFF` enabled an ACIA at `DF80` lost characters; `ATI` was answered when the other device was off (U64 3.15a and master, C64U). <!-- A:NET-081 -->
- Inbound: a TCP connection to the listening port makes the firmware send `RING` (up to 10, about 3 s apart) while the C64 program holds DTR high. <!-- A:NET-082 -->
  The program answers `ATA`, or sets register S0 for auto answer, and receives `CONNECT 38400`. <!-- A:NET-083 -->
  The connecting host first receives a welcome text, or an offline text if DTR is low. <!-- A:NET-084 -->
  `+++` after a guard time returns to command mode. <!-- A:NET-085 -->
  When the peer hangs up the C64 receives `NO CARRIER`. <!-- A:NET-086 -->
  One connection at a time. <!-- A:NET-087 -->
- Outbound: `ATDT host:port` (default port 80). <!-- A:NET-088 -->
  The baud rate selected on the ACIA limits only the C64 side of the link. <!-- A:NET-089 -->
- Host as peer, ranges behind the table row (tuned = `Loop Delay` 1 and `Set Socket Opt TCP_NODELAY` enabled): the call is answered at the first `RING` 28 to 33 ms after the host connects (18 to 23 ms tuned); 1-byte round trip 18 to 22 ms (tuned 9 to 11); 8 KiB come back intact. Send a lone `CR` before the first AT command and stop echoing received characters at `NO CARRIER`: firmware 3.15a and C64U 1.2.1 drop the command after an `A` not followed by `T` (fixed on firmware master, PR #1190, 2026-12-10), so a stale `A` in a loop that echoes the modem's text swallows the next command. <!-- A:NET-090 -->
  Outbound `CONNECT` 5.1 to 5.8 ms after the command; C64-timed ping-pong medians 8 to 11 ms (default) and 6 to 7 ms (tuned), 0 of 100 lost per run (8 runs). <!-- A:NET-091 -->
  `ATI` answers with the modem layer name and version `V1.1`. <!-- A:NET-092 -->
- Pitfalls:
  - `ATD<ip>:<port>` without `T` or `P` dials the address without its first digit, because the parser skips one character after `D`. <!-- A:NET-093 -->
    Always write `ATDT` or `ATDP`. <!-- A:NET-094 -->
  - With the mapping `DE00/IRQ` the ACIA sets status bit 7 (interrupt) at `CONNECT` and again at hang-up, although the program disabled the receive and transmit interrupts in its command register; only a read of status register `$DE01` clears it, so a handler that does not read it is entered again and again (59.7 interrupts per second after `CONNECT` with a handler that read `$DE01`). <!-- A:NET-095 -->
    Every interrupt handler must read `$DE01`; otherwise run with `SEI` or set `DSR/DCD Behavior` to `Active (Low)`. <!-- A:NET-096 -->
    With an `/NMI` mapping `SEI` does not mask the interrupt, so use a handler that reads the status register (not verified on hardware for the NMI mappings). <!-- A:NET-097 -->
  - A program that reads the modem while it sends receives the whole local echo of a command; one that does not read while sending sees only its last few characters (at most 8 of 24), and the command still runs. <!-- A:NET-098 -->
- For games choose `Loop Delay` 1 and `Set Socket Opt TCP_NODELAY` enabled. <!-- A:NET-099 -->
  Restore the modem items after a test; a session that changed them must diff the configuration afterwards (c64://skills/system-control). <!-- A:NET-100 -->
- Not verified on hardware: Turbo232 throughput, and a call between two Ultimates. <!-- A:NET-101 -->

## Recipe: peer to peer between two Ultimates, no relay

Scope: U64 rows of "Paths at a glance"; host-to-C64U port 64 as in the next section. C64-to-C64 over port 64 was not measured on the C64U or on `ea0ec543`; the full two-way 50 Hz loop and its jitter were not run (not verified on hardware). <!-- A:NET-110 -->

1. Fix a mailbox address in both programs, for example `$0340-$037F`: remote frame counter, input, state, and a sequence byte the sender writes last.
2. At start check `Command Interface` (c64://ultimate/uci, Detection); the peer needs `Ultimate DMA Service` enabled. Open `03 07 <64> "<peer IP>"` once, behind a "connecting" screen.
3. Each frame, or at least every 0.5 s, send one WRITE_SOCKET with an `FF06` frame: `06 FF <len+2 lo> <len+2 hi> <addr lo> <addr hi> <data>`, payload at most 886 bytes. A short frame costs the sender about 1.7 ms.
4. Read the own mailbox from RAM (no network READ). Compare the sequence byte before and after copying the block; discard a torn update.
5. On `12,SEND ERROR` close the socket and open it again.
6. For larger state on demand, use the HTTP target with `GET /v1/machine:readmem` (about 30 ms per call) outside the frame loop.

## Recipe: game through a relay (Raspberry Pi or PC)

1. The relay listens on one TCP or UDP port; each Ultimate dials out through a UCI socket. A UDP relay must answer from the port the device sent to. <!-- A:NET-120 -->
2. Round trip device to relay: 3 to 11 ms for small packets on a LAN (both legs add up for two devices). Keep packets small: the copy loop costs 14 to 40 cycles per byte plus 1.7 ms per command. <!-- A:NET-121 -->
3. Never block on READ in the frame loop (40 ms when empty on 3.15a); bound waits by time as in "Waiting for socket data". <!-- A:NET-122 -->
4. On UDP, number the packets and resend inputs, since datagrams can be lost (none of 240 lost in one run, quiet LAN, U64). On TCP nothing was lost, but a lost segment delays everything behind it. <!-- A:NET-123 -->
5. Variant without C64 network code: the relay writes each client's state into the other device's RAM through port 64. <!-- A:NET-124 -->
6. Common design in public READMEs of existing games: a lobby plus a relay of joystick input (links: c64://gamedev/references, Ultimate releases survey). <!-- A:NET-125 -->

## Recipe: a host feeds a running program

- Port 64 from the host: keep one connection, send `FF06` for RAM or `FF07` for the REU (up to 65,533 data bytes per `FF06` frame and 65,532 per `FF07` frame), write a flag byte last, and send a keep-alive at least every 0.5 s on 3.15a, C64U 1.2.1 and master builds before `bb4d0eddc`, or reconnect per burst. The C64 program polls the flag. <!-- A:NET-130 -->
  On master since `bb4d0eddc` close the connection when the burst is done so other clients can connect. <!-- A:NET-131 -->
- REST: a `machine:writemem` call costs about 13 ms as `PUT` with `data=` (up to 128 bytes; `c64_memory` `write` sends small writes this way) and about 55 ms as `POST` with a binary body, which the firmware first stores in a temporary file (by source); host-timed medians of 50 one-byte writes (U64, 2026-12-05). <!-- A:NET-132 -->
  REST cannot write arbitrary REU data. <!-- A:REU-116 -->
- Pull model: the program opens a UCI TCP socket to the host and reads blocks, or uses the HTTP target for small documents. <!-- A:NET-133 -->
- Port 64 writes and the program race: use the flag byte, double buffers, and write only memory the program is not using. <!-- A:NET-134 -->

## Recipe: modem link between programs

One device listens through the modem emulation, the other dials `ATDT<ip>:3000` or connects with a UCI TCP socket to the same port. SwiftLink programs (terminal, BBS software) work unchanged. Listener and dialer were measured against a host peer only; a link between two Ultimates is not verified. <!-- A:NET-140 -->

## Not verified

| Claim | What would settle it |
|---|---|
| A call from one Ultimate's ACIA modem to the other's listener, and a UCI socket connected to the modem port | run on U64 and C64U with both devices configured, then restore the settings |
| Two-way 50 Hz loop through port 64 between two devices over five minutes: one-way latency and jitter | frame counter comparison on both sides |
| Turbo232 throughput; UCI completion interrupt (`$21` written to `$DF1C`) for socket reads | measure on U64 |
| READ_SOCKET wait, `OPEN_UDP_LOCAL` and port 64 idle behaviour on a build that contains the master changes: the source removes the 40 ms wait (commit `338dc7793`), adds command `$0A` and keeps an idle authenticated client open; none is measured on hardware | rerun the READ_SOCKET timing (`uci-read-socket-wait`), open a fixed-port socket and run the idle test on such a build |
