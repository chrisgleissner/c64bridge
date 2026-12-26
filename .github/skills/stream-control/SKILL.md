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
   With firmware that has a stream list, `status` also returns `streams`: every running stream with its `interface` and `receiver`. <!-- A:STRM-040 -->
4. Confirm the stream target and the interface after each action; the result of `start` names both.
5. Leave `interface` out: `start` uses Ethernet when the device reaches the target over it, else Wi-Fi. `interface: "ethernet"` or `"wifi"` selects one. <!-- A:TOOL-764b -->
   Options over Wi-Fi: `channelMode` (`auto`, `stereo`, `mono`) and `sampleRate` (48000, 24000) for audio, `frameInterval` (1 to 255) for video; `palette: true` sends the VIC palette with video on both interfaces. <!-- A:TOOL-764d -->
   Wi-Fi needs the firmware of pull request GideonZ/1541ultimate#1223 (open, in no release). <!-- A:STRM-036 -->
   The debug stream exists over Ethernet only. <!-- A:STRM-037 -->
   Each link serves one receiver per stream, and a stream in use is not interrupted. When `start` finds no free link, tell the user who receives what; `stop` with `target` ends such a stream when the user asks for it. <!-- A:TOOL-766c -->
6. Wired streams leave through the wired Ethernet port only (C64U with WiFi: unicast starts often 404, use 232.x/239.x) and exist on U64-class devices (c64bridge: C64U/U64 only). <!-- A:TOOL-087 -->
   Starting video stops debug first. <!-- A:TOOL-088 -->
   Default ports without an explicit port: 11000 video, 11001 audio, 11002 debug. <!-- A:TOOL-089 -->
   Over Ethernet, `palette` adds palette packets on firmware that has the parameter: public master since PR 871. C64 Ultimate 1.2.1 answers 400 (`c64://ultimate/hardware`, Data streams). <!-- A:TOOL-090 -->
   These UDP streams only leave the device. To send data into a running program (port 64 DMA service, REST `writemem`) see `c64://ultimate/networking`; this skill does not cover it.

## Validation

1. Summarize the stream type and target that the workflow attempted.
2. Report any failure so the user can adjust network or backend settings.

## Safety

- Remind the user to stop streams explicitly when capture is finished.
- Never start a multicast stream unasked: video runs at about 21.3 Mbit/s PAL and 22.4 Mbit/s NTSC including the 12-byte packet headers (payload alone 20.9 and 22.1 Mbit/s) and can flood a network without IGMP snooping. Starting one is an explicit `start` toward `239.0.1.64:11000`. <!-- A:TOOL-091 -->
- WSL2 in NAT mode, Docker on a bridge network and macOS without the Local Network permission often cannot receive LAN multicast (not verified here); `status` then reports no stream even when one runs, and capture falls back to starting its own stream. <!-- A:TOOL-092 -->
