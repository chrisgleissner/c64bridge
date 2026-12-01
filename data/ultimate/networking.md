# Ultimate Networking: Host, Peer and Modem Paths

**Summary:** A C64 program on an Ultimate can reach a host or another Ultimate in four ways: UCI TCP/UDP client sockets, UCI HTTP requests to a peer's REST API, writes into its RAM or REU through TCP port 64 (the Ultimate DMA Service), and the ACIA modem emulation (dial-out and a TCP listener). This file lists each path with measured latency and throughput, the frame format of port 64, the pitfalls found on hardware, and recipes for peer-to-peer, relay and host-fed programs.
**Read when:** a game needs multiplayer or high scores, a host must feed a running program, a program should act as a BBS or terminal, or two Ultimates must talk to each other.

Sources: public firmware GideonZ/1541ultimate (HEAD `076acb7d5`, 2026-11-27; paths below are relative to it) and own measurements. "Measured U64" = Ultimate 64 Elite, firmware 3.15a (`ea0ec5432`), "measured C64U" = C64 Ultimate, firmware 1.2.1 (`3811a3e2`), both 2026-11-30, host and devices on one wired LAN. C64-side times come from CIA 2 timers at the PAL clock (985,248 Hz), written in own test programs; host-timed values are marked. Statements marked "not verified on hardware" come from reading the source or from a plan, not from a run. The register protocol is in c64://ultimate/uci, REU use in c64://ultimate/reu.

## Paths at a glance

| Path | Direction | Configured on | Latency | Throughput | Notes |
|---|---|---|---|---|---|
| UCI TCP client to a host | both | the host runs a server | 1-byte round trip 7.4 ms, 64 bytes 12.4 ms, 892 bytes 89.6 ms (measured U64) | limited by the C64 copy loop | works without any setting except `Command Interface` |
| UCI UDP client to a host | both, replies only from the opened address and port | the host | 7 to 11 ms for 1 to 64 bytes (measured U64) | as above | 6 of 240 datagrams from the U64 never reached the host in one run (2.5 %); cause not established |
| UCI HTTP target to a peer's REST | C64 reads or writes the peer | peer REST enabled | `readmem` 33.5 to 40.3 ms; `PUT writemem` 240 ms on the C64U (measured U64, C64U) | small | outside the frame loop |
| Port 64 from a C64 program | C64 writes the peer's RAM or REU | peer `Ultimate DMA Service` (default Enabled) | 1-byte frame costs the sender 1.37 to 1.41 ms | 23.3 to 23.6 KiB/s with 880-byte frames, both directions (measured U64, C64U) | no network read needed on the receiving side |
| ACIA modem listener | host or peer connects in | `ACIA (6551) Mapping`, `Listening Port` | `RING` after 30 to 90 ms; 1-byte round trip 20 ms (default), 10 ms (tuned) (measured U64, host as peer) | 2.5 KiB/s default, 3.7 KiB/s tuned at 38400 baud | one connection at a time |
| ACIA modem dialer | C64 connects out | as above | `CONNECT` in 20 to 50 ms | as above | `ATDT host:port` |
| Host relay | both | a server both devices dial | 7 to 12 ms for small packets on a LAN | as the client sockets | the usual design for more than two players |

## UCI socket semantics and limits

- Client only: the network target has no listen, bind, accept or DNS command; names are resolved inside OPEN_TCP and OPEN_UDP (`software/io/network/network_target.h:16-58`).
- 16 sockets, all closed at a C64 reset. UDP sockets are connected: datagrams from any other address or port are dropped (0 of about 490 delivered, measured U64). Local UDP ports are allocated one after the other (62520, 62521, ... in eight successive opens, a TCP open in between did not take one) and cannot be read back through UCI, so two devices cannot arrange a UDP rendezvous without a third party (measured U64).
- READ_SOCKET on an empty socket waits 40 ms and returns `02,NO DATA: 11` (measured 40.2 to 40.4 ms, TCP and UDP). One command is in flight at a time, so a blocking READ in the frame loop costs two to three frames. Either push the READ and poll the status register once per frame, or read only after data is expected. A READ returns at most 1472 bytes; request at most 512 for older firmware (see c64://ultimate/uci).
- Each command costs about 1.1 to 1.2 ms before any data moves; the rest is the C64's own copy loop through `$DF1D/$DF1E`. For 892-byte writes a loop of 40 cycles per byte gave 23.9 KiB/s (36.4 ms) and a loop of 14 cycles per byte gave 57.1 KiB/s (15.3 ms); IDENTIFY took 2.1 ms (measured U64).
- A command holds at most 895 bytes. WRITE_SOCKET `03 11 <h>` leaves 892 payload bytes. A longer command is cut to 895 bytes without an error.
- OPEN_TCP to an address that does not answer blocks for about 18 s (see c64://ultimate/uci); open sockets behind a status screen, not in the game loop. A TCP open to a peer on the LAN took 6 to 17 ms.
- Network commands run on their own firmware task since master commit `19d521876` (2026-11-07); older firmware may hang when a C64 reset aborts a command in flight. Not verified on hardware.

## Port 64: the Ultimate DMA Service

TCP port 64 accepts frames that act on the machine. The item `Ultimate DMA Service` in `Network Settings` defaults to `Enabled` (`software/network/network_config.cc:22`). Frame layout from `software/network/socket_dma.cc:28-57,120-215` and `socket_dma.h:16`:

| Field | Size | Content |
|---|---|---|
| command | 2 bytes, little endian | `$FFxx` |
| length | 2 bytes, little endian | payload length; 3 bytes for mount, run image and run CRT |
| payload | length bytes | command specific |

| Command | Payload | Effect |
|---|---|---|
| `FF01` / `FF02` | program file | load / load and run |
| `FF03` | text | write to the keyboard buffer |
| `FF04` | - | reset |
| `FF05` | - | wait (can be used as a keep-alive) |
| `FF06` | `<addr:16 LE> <data>` | write C64 RAM |
| `FF07` | `<offset:24 LE> <data>` | write REU; the offset wraps at 16 MB |
| `FF09` | address | jump |
| `FF0A` / `FF0B` | image | mount / mount and run a disk image |
| `FF0C` | - | power off |
| `FF0D` | CRT file | run a cartridge image |
| `FF0E` | - | identify; the reply comes back on the same socket (`*** C64 Ultimate (V1.50) 1.2.1 ***`, measured C64U) |
| `FF1F` | password | authenticate |
| `FF20`-`FF22` / `FF30`-`FF32` | stream parameters | start / stop the video, audio and debug streams |

Other commands exist in the source; they are not meant for programs and are not described here.

- Length field: 16 bits for every command except `FF0A`, `FF0B` and `FF0D`, which add a third length byte (`socket_dma.cc:520-540`). The payload of `FF06` starts with a 2-byte address and the payload of `FF07` with a 3-byte offset, so one frame carries at most 65,533 data bytes for `FF06` and 65,532 for `FF07`. A transfer larger than that needs several frames. A C64 program is further limited by the UCI command size (below). Stall timeout 30 s.
- One client at a time. A second client's write appeared only after the first connection went idle (measured U64).
- Firmware 3.15a closes a connection after about 1 s without data. The next send is lost and the one after fails with `12,SEND ERROR` on the C64, or `Broken pipe` on a host (measured U64). Master keeps an authenticated client open: its read loop waits without limit between commands and TCP keep-alive reaps dead peers (`socket_dma.cc:361-396,493`). Send a frame at least every 0.5 s (for example `FF05` with length 0) and reopen the socket after `12,SEND ERROR`. Whether C64 Ultimate 1.2.1 closes idle connections as well is not verified on hardware.
- Largest `FF06` payload through one UCI write: 895 - 3 (UCI header) - 4 (frame header) - 2 (address) = 886 bytes. A frame of 888 bytes was cut by the UCI limit, the target RAM did not change and the stream stayed out of step (measured U64).
- Security: anyone on the LAN who reaches port 64 can write memory, reset or power off the machine unless `Network Password` is set. With a password the client sends `FF1F` first. Recommend setting it for any networked game.
- Host side: a 1-byte `FF06` was visible through REST `readmem` after 18.9 ms median, of which one REST read takes at least 12.6 ms (host-timed, measured U64).

## Modem emulation (ACIA, SwiftLink)

From `software/io/acia/modem.cc:60-95,144-330,462-535,604-720`, `listener_socket.cc`, checked on the U64:

- Items (store `Modem Settings`): `Modem Interface`, `ACIA (6551) Mapping` (`Off`, `DE00/IRQ`, `DE00/NMI`, `DF00/...`, `DF80/...`), `Hardware Mode` (SwiftLink or Turbo232), `Listening Port` (default 3000), `Do RING sequence`, `Drop connection on DTR low`, `Set Socket Opt TCP_NODELAY`, `Loop Delay` (default 2, meaning 20 ms; 1 means 10 ms).
- Inbound: a TCP connection to the listening port makes the firmware send `RING` (up to 10, about 3 s apart) while the C64 program holds DTR high. The program answers `ATA`, or sets register S0 for auto answer, and receives `CONNECT 38400`. The connecting host first receives a welcome text. If DTR is low the peer gets an offline text. `+++` after a guard time returns to command mode. When the peer hangs up the C64 receives `NO CARRIER`. One connection at a time.
- Outbound: `ATDT host:port` (default port 80). The baud rate selected on the ACIA limits only the C64 side of the link.
- Measured U64 with the host as peer: `RING` after 0.03 to 0.09 s; `CONNECT` within 0.04 s of `ATA`; 1-byte round trip 20.3 ms median (16.4 to 69.3) with default settings and 10.0 ms median (6.6 to 29.0) with `Loop Delay` 1 and `Set Socket Opt TCP_NODELAY` enabled; 8 KiB echoed intact in 3.22 s (2.48 KiB/s each way) and in 2.18 s (3.67 KiB/s). Outbound `CONNECT` in 0.02 to 0.05 s; C64-timed ping-pong 23.0 and 28.7 ms (default), 14.2 ms (tuned), 0 of 100 lost. `ATI` answers with the modem layer name and version `V1.1`.
- Pitfalls found on hardware (measured U64):
  - `ATD<ip>:<port>` without `T` or `P` dials the address without its first digit, because the parser skips one character after `D` (`modem.cc:604-610`). Always write `ATDT` or `ATDP`.
  - With the mapping `DE00/IRQ` the C64 took an interrupt continuously after `CONNECT`, although the program had disabled the ACIA interrupts in its command register: the KERNAL interrupt handler ran about 4,400 times per second and the main loop stalled. A polling program must run with `SEI`, or acknowledge the ACIA in its handler. With an `/NMI` mapping `SEI` does not mask the interrupt, so use a handler that reads the status register (not verified on hardware for the NMI mappings).
  - Command characters sent back to back lost the first 12 to 14 characters of the local echo, but the command itself ran.
- For games choose `Loop Delay` 1 and `Set Socket Opt TCP_NODELAY` enabled. Restore the modem items after a test; a session that changed them must diff the configuration afterwards (c64://skills/system-control).
- Not verified on hardware: Turbo232 throughput, and a call between two Ultimates.

## Recipe: peer to peer between two Ultimates, no relay

Works on firmware 3.15a and C64 Ultimate 1.2.1 for the parts listed in "Paths at a glance". The full two-way 50 Hz loop and its jitter were not run (not verified on hardware).

1. Agree on a mailbox address in both programs, for example `$0340-$037F`: remote frame counter, remote input, remote state, and a sequence byte that the sender writes last.
2. At start check `Command Interface` (c64://ultimate/uci, Detection). The peer's `Ultimate DMA Service` must be enabled. Open `03 07 <64> "<peer IP>"` once, behind a "connecting" screen.
3. Each frame, or at least every 0.5 s, send one WRITE_SOCKET with an `FF06` frame: `06 FF <len+2 lo> <len+2 hi> <addr lo> <addr hi> <data>`, payload at most 886 bytes. A short frame costs the sender about 1.4 ms.
4. Read the program's own mailbox from RAM; no network READ is needed. Compare the sequence byte before and after copying the block and discard a torn update.
5. On `12,SEND ERROR` close the socket and open it again.
6. For larger state on demand, use the HTTP target with `GET /v1/machine:readmem` (33 to 40 ms per call) outside the frame loop.

## Recipe: game through a relay (Raspberry Pi or PC)

1. The relay listens on one TCP or UDP port; each Ultimate dials out through a UCI socket. A UDP relay must answer from the port the device sent to.
2. Expect 7 to 12 ms round trip on a LAN for small packets. Keep packets small: the copy loop costs 14 to 40 cycles per byte plus 1.1 ms per command.
3. Never block on READ in the frame loop (40 ms when empty).
4. On UDP, number the packets and resend inputs, since loss occurred (2.5 % in one run). On TCP nothing was lost, but a lost segment delays everything behind it.
5. Variant without C64 network code: the relay writes each client's state into the other device's RAM through port 64.
6. Public READMEs of existing games describe the common design as a lobby plus a relay of joystick input (see c64://gamedev/references, Ultimate releases survey, for links).

## Recipe: a host feeds a running program

- Port 64 from the host: keep one connection, send `FF06` for RAM or `FF07` for the REU (up to 65,533 data bytes per `FF06` frame and 65,532 per `FF07` frame), write a flag byte last, and send a keep-alive at least every second on 3.15a or reconnect per burst. The C64 program polls the flag.
- REST: `POST /v1/machine:writemem` with a binary body costs 12 to 20 ms per call on the U64 (`c64_memory` `write` does this). REST cannot write the REU.
- Pull model: the program opens a UCI TCP socket to the host and reads blocks, or uses the HTTP target for small documents.
- Port 64 writes and the program race: use the flag byte, double buffers, and write only memory the program is not using.

## Recipe: modem link between programs

One device listens through the modem emulation and the other dials `ATDT<ip>:3000`, or connects with a UCI TCP socket to the same port. Programs that already speak SwiftLink (terminal software, BBS software) work unchanged. The listener and dialer were measured against a host peer only.

## Not verified

| Claim | What would settle it |
|---|---|
| A call from one Ultimate's ACIA modem to the other's listener, and a UCI socket connected to the modem port | run on U64 and C64U with both devices configured, then restore the settings |
| Two-way 50 Hz loop through port 64 between two devices over five minutes: one-way latency and jitter | frame counter comparison on both sides |
| C64 Ultimate 1.2.1 closes an idle port 64 connection | idle test as on the U64 |
| Turbo232 throughput; UCI completion interrupt (`$21` written to `$DF1C`) for socket reads | measure on U64 |
| Cause of the 2.5 % UDP loss on the U64 send side | longer runs, packet capture on the host |
| Whether newer firmware (post 3.15a) changes the READ_SOCKET wait or the port 64 idle behaviour | rerun the READ_SOCKET timing and the idle test |
