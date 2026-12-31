---
name: hello-world
description: Use when the user asks for a one-line text greeting or smoke test on one backend, without screenshot or verification, for example 'print HELLO WORLD on VICE' or 'run this on hardware'.
---

## Intent

A one-line text greeting or smoke test without screenshot or verification. The greeting is a direct screen write (screen RAM, colour RAM and VIC registers; the text is wrapped over up to 21 rows with a drawn `READY.` line), not a program: nothing is placed in BASIC memory, `LIST` and `list_basic` show nothing, and a running program is not stopped.

A request for a BASIC program goes to `.github/skills/basic-program/SKILL.md`; several backends, a screenshot or a verification to `.github/skills/cross-platform-demo/SKILL.md`.

## Execution

1. Call `c64_program` with `op: "cross_platform_greeting"`, without reading documents first. Pass the text that the user gave as `messageTemplate`, unchanged.
2. Pass `platforms` (`vice`, `c64u`, `u2`) when the user names a backend: without it the greeting runs on every configured backend, not only the active one.
3. On `c64u` and `u2` pass `verify: false` and `captureScreenshot: false` unless the user wants them (`#screenshot-and-verification`).

## Validation

Trust the verification in the result. For a visible VICE the emulator window is the confirmation. Use `read_screen` only when the user asks for a check or the call fails.

## Safety

- Warn if a running session may be overwritten by the greeting.
- Do not add a reset unless the call fails and the user confirms it.

## Screenshot and verification

A single-backend VICE greeting takes the no-probe fast path (no screenshot, no verification) whenever `VICE_VISIBLE` is not `0`, `false` or `no`, `FORCE_XVFB` is not `1`, `true` or `yes` and the call has none of the keys `verify`, `captureScreenshot` and `outputPath` (even `verify: false` turns it off); the configuration key `visible` and a missing display are not considered there. On every other path `verify` and `captureScreenshot` default to true: a greeting on `c64u` (for example "run this on hardware" with `platforms: ["c64u"]`) verifies the screen, writes an output directory and starts a video stream when none runs; read-only mode refuses `cross_platform_greeting` altogether, because it is a write operation. Pass `verify: false` and `captureScreenshot: false` to avoid that; this does not give the VICE fast path, and a call with several backends and no `platforms` switches backends and writes to every one of them. Do not request screenshots or monitor-based verification unless the user explicitly asks for them (then pass `verify: true` and `captureScreenshot: true`, or use the cross-platform-demo skill). <!-- A:MEM-047 -->
`u2` gives no screenshot, and an explicit `captureScreenshot: true` is refused when `u2` is among the requested backends: pass `platforms` without `u2`, or keep `verify: true` and omit `captureScreenshot`.

## VICE window

With a graphical session VICE renders in a real visible emulator window (`VICE_VISIBLE` defaults to true). VICE runs without a window with `VICE_VISIBLE=false` or when no graphical session is detected (`DISABLE_XVFB=1` keeps the window on the current display in both cases), and with a window on Xvfb with `FORCE_XVFB=1` (the launcher accepts only the exact value `1`; `true` and `yes` switch off the greeting fast path but do not move VICE to Xvfb). <!-- A:TOOL-998 -->
Without a visible window the fast path still skips the verification, so pass `verify: true`.
