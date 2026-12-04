# Host Test Server and UCI Network Fixture

**Summary:** `c64_test` `run_scenario` can start a leaderboard and matchmaking server on this host for the length of a run and return its request log. A program on an Ultimate reaches it through UCI TCP sockets (`c64://ultimate/uci`, target 3). The fixture `test/fixtures/gd2/ultimate/uci-leaderboard.asm` is a self-contained program that posts one score and shows the reply. <!-- A:ULT-144 -->
The server and the fixture are tested on the host, against a model of the UCI interface and in VICE; the fixture is not verified on hardware. <!-- A:ULT-145 -->
**Read when:** a game posts high scores or looks for an opponent over the network and the run must assert on what the program sent.

## Starting the server

`run_scenario` argument `server: { kind: "leaderboard", port, bind? }`. <!-- A:ULT-146 -->

- `port`: required, TCP port 1 to 65535. The program under test has its port patched in before the run, so the server cannot choose one. <!-- A:ULT-147 -->
- `bind`: `"loopback"` (default, 127.0.0.1) or one IPv4 address of a network interface of this host. `0.0.0.0`, IPv6, names and addresses that are not on this host are refused with a validation error before anything starts. A program on an Ultimate can only reach an interface address of the LAN, so a hardware run names that address; VICE cannot reach it at all, so on VICE the server is only useful for host-side clients. <!-- A:ULT-148 -->
- The server starts inside the run, after the scenario and the bind address have been validated and the machine is held, and stops when the run ends, also on errors and cancellation. The result carries `server: { kind, host, port, requests, truncated }`. <!-- A:ULT-149 -->
- Security: while the run lasts, a TCP port is open on the chosen address. With `bind` set to a LAN address any device on that network can connect, send requests and add scores. The server has no authentication. It keeps state in memory only (at most 1000 scores, 256 paired players, 16 connections, 128-byte lines), closes a connection after 10 s without data or when its unread replies exceed 4 KiB, writes no file and runs no command. Use loopback unless a device has to reach it. <!-- A:ULT-150 -->

## Protocol

ASCII lines ending in LF (a preceding CR is dropped). One reply line per request line. Names are 1 to 16 characters of `A-Z a-z 0-9 _ -`; scores are decimal, 0 to 4294967295. <!-- A:ULT-151 -->

| Request | Reply |
|---|---|
| `SCORE <name> <score>` | `OK <rank> <count>`; rank 1 is the highest score, equal scores rank by arrival | <!-- A:ULT-152 -->
| `TOP <n>` | `TOP <k> <name> <score> ...` with k = min(n, 10, stored scores) | <!-- A:ULT-152 -->
| `MATCH <name>` | `WAIT <ticket>` for the first player, `PAIR <opponent> <ticket>` once a second name asks; both players then get the same ticket on a repeated `MATCH` | <!-- A:ULT-152 -->
| invalid | `ERR BAD ARGUMENT`, `ERR UNKNOWN`, `ERR TOO LONG` or `ERR FULL` | <!-- A:ULT-152 -->

Request log entry: `seq` (from 1), `atMs` (milliseconds since the server started), `peer` (`address:port`), `request` (line without terminator, at most 128 characters), `response`. At most 1000 entries; `truncated` is true when more requests arrived. <!-- A:ULT-153 -->

## Fixture program

`test/fixtures/gd2/ultimate/uci-leaderboard.asm` (PRG at `$0801`, `SYS 2061`) needs `Command Interface` enabled. It detects UCI (`$DF1D & $7F = $49`), drains and clears a stuck interface (DATA_ACC while STATE is data-last or data-more, then ABORT and clear error), waits for STATE idle before every command, then sends `03 07 <port> <host>` (OPEN_TCP), `03 11 <handle> <request>` (WRITE_SOCKET), up to 100 times `03 10 <handle> 00 02` (READ_SOCKET, count and payload) and `03 09 <handle>` (CLOSE_SOCKET). Every wait is bounded by 25 s of jiffy time (a failed OPEN_TCP takes about 18 s), which needs the KERNAL interrupt, so the program does not mask interrupts. Of a reply the program keeps the first 255 bytes (the 2-byte count and 253 payload bytes), so longer replies are truncated, and `res_text` holds at most 60 characters of the payload up to the LF. The reply goes to screen row 12 and the outcome to the result block. <!-- A:ULT-154 -->

| Label | Address | Content | <!-- A:ULT-155 -->
|---|---|---|
| `cfg_port` | `$0810` | port, little-endian (default 6464) |
| `cfg_hostlen`, `cfg_host` | `$0812`, `$0813` | length and ASCII text of the host, 32 bytes reserved (default `127.0.0.1`) |
| `cfg_reqlen`, `cfg_req` | `$0833`, `$0834` | length and ASCII text of the request including LF, 64 bytes reserved (default `SCORE C64 1234`) |
| `res_code` | `$0340` | 0 not finished, 1 reply received, 2 UCI not detected, 3 OPEN_TCP failed, 4 WRITE_SOCKET failed, 5 no reply, 6 command timeout (25 s) |
| `res_len`, `res_text` | `$0341`, `$0342` | reply length and text up to the LF (at most 60 bytes) |
| `res_stat` | `$037E` | first two characters of the last UCI status |

Patch the parameter block in the PRG before the run (a host address of the LAN instead of 127.0.0.1). On a machine without UCI, including VICE, the program ends with `res_code` 2. <!-- A:ULT-156 -->
