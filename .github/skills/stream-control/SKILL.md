---
name: stream-control
description: Use when the user wants to start or stop a live video, audio or debug stream from an Ultimate 64-class device to another host.
---

## Intent

Use this skill when the user wants a live audio or video stream forwarded to another host.

## Inputs

- Stream type: video, audio or debug (`stream`).
- Destination `target`: host or IPv4 address with optional port.
- Whether the session should be stopped or started.

## Execution

1. Use `c64_stream` with `op: "start"`, `stream` and `target` to begin a stream.
2. Use `c64_stream` with `op: "stop"` and `stream` to terminate a stream.
3. Use `c64_stream` with `op: "status"` to check, without changing anything (it only reads the `Data Streams` setting), whether a video stream runs on the group set in `Data Streams` / `Stream VIC to` (firmware default `239.0.1.64:11000`; `stream` reports the group used; `running`, `framesPerSecond`, `newestPacketAgeMs`; a newest packet older than 200 ms means it has stopped). <!-- A:TOOL-059 -->
   `c64_graphics` `capture_frame` and `record` use such a running stream without touching the device. <!-- A:TOOL-050 -->
4. Confirm the stream target back to the user after each action.
5. Streams leave the device through the wired Ethernet port only (C64U 1.2.1 with WiFi connected: unicast starts answer 404, use a multicast group) and are available on U64-class devices (the c64bridge tool is C64U/U64 only). <!-- A:TOOL-087 -->
   Starting video stops debug first. <!-- A:TOOL-088 -->
   Default ports without an explicit port: 11000 video, 11001 audio, 11002 debug. <!-- A:TOOL-089 -->
   The REST parameter `palette=1` (not exposed by `c64_stream`, which never requests palette packets) adds palette packets on firmware that has the parameter: public master since PR 871 (2026-10-23). C64 Ultimate 1.2.1 answers 400 (`c64://ultimate/hardware`, Data streams). <!-- A:TOOL-090 -->
   These UDP streams only leave the device. To send data into a running program (port 64 DMA service, REST `writemem`) see `c64://ultimate/networking`; this skill does not cover it.

## Validation

1. Summarize the stream type and target that the workflow attempted.
2. Report any failure clearly so the user can adjust network or backend settings.

## Safety

- Remind the user to stop streams explicitly when capture is finished.
- Never start a multicast stream unasked: video runs at about 21.3 Mbit/s PAL and 22.4 Mbit/s NTSC including the 12-byte packet headers (payload alone 20.9 and 22.1 Mbit/s) and can flood a network without IGMP snooping. Starting one is an explicit `start` toward `239.0.1.64:11000`. <!-- A:TOOL-091 -->
- WSL2 in NAT mode, Docker on a bridge network and macOS without the Local Network permission often cannot receive LAN multicast (not verified here); `status` then reports no stream even when one runs, and capture falls back to starting its own stream. <!-- A:TOOL-092 -->
