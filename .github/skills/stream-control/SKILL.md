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
3. Use `c64_stream` with `op: "status"` to check, without changing anything (it only reads the `Data Streams` setting), whether a video stream runs on the default group `239.0.1.64:11000` (`running`, `framesPerSecond`, `newestPacketAgeMs`; a newest packet older than 200 ms means it has stopped). `c64_graphics` `capture_frame` and `record` use such a running stream without touching the device.
4. Confirm the stream target back to the user after each action.
5. Streams need a wired Ethernet link (U64-class only); starting video stops debug; defaults ports 11000 video, 11001 audio, 11002 debug; a video start with `palette=1` adds palette packets on firmware that has the parameter: public master since PR 871 (2026-10-23), not C64 Ultimate 1.2.1, which answers 400 (`c64://ultimate/hardware`, Data streams). These UDP streams only leave the device. To send data into a running program (port 64 DMA service, REST `writemem`) see `c64://ultimate/networking`; this skill does not cover it.

## Validation

1. Summarize the stream type and target that the workflow attempted.
2. Report any failure clearly so the user can adjust network or backend settings.

## Safety

- Remind the user to stop streams explicitly when capture is finished.
- Never start a multicast stream unasked: video runs at about 20 Mbit/s and can flood a network without IGMP snooping. Starting one is an explicit `start` toward `239.0.1.64:11000`.
- WSL2 in NAT mode, Docker on a bridge network and macOS without the Local Network permission often cannot receive LAN multicast; `status` then reports no stream even when one runs, and capture falls back to starting its own stream.
