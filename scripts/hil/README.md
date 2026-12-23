# Hardware-in-the-loop release gate

Runs every tool operation that is not skipped (see below) of the built server (`dist/`) against VICE, a U64 Elite, a C64 Ultimate and an Ultimate II+L, over MCP stdio. <!-- A:TOOL-858 -->

```
npm ci && npm run build
npm run hil                                   # 3 full runs; stops at the first failing run
node scripts/hil/gate.mjs --runs 1 --keep-going --backends vice,u64
node scripts/hil/run.mjs --backends vice --only c64_memory    # one backend, selected operations
npm run hil:coverage                          # lists operations without a case; touches no device
```

`--no-flash` leaves out the two cases that save settings to the flash of a device.

A failing case is run a second time unless `--no-retry` is given. A case that passes on the retry is recorded as `pass` with `flaky: true`, counted as `flaky` in the run summary, and does not fail the gate, so three passing runs can include flaky cases. Reports (JSON and markdown) go to `~/.c64bridge/hil/reports/`. Host files go under `~/.c64bridge/hil/`; the harness sets `C64BRIDGE_ALLOWED_DIRS` to that folder. <!-- A:TOOL-861 -->

## Cases

Each file in `cases/` exports `{ "tool.op": { run(ctx), skip?, needsRunner?, weak?, last?, noReset?, timeoutMs? } }`. A key that starts with `(` is an extra case that is not tied to one operation. An operation without a case or a skip fails the run. `skip` is `{ backend | hw | "*": reason }`. Operations that `c64://platform/status` lists as unsupported for a backend are skipped automatically. <!-- A:TOOL-862 -->

A case that needs the device REST API to start a PRG sets `needsRunner`. If a preflight `run_prg` fails, those cases are reported as `blocked`, which counts as a failure unless `--allow-blocked` is given. <!-- A:TOOL-863 -->

## Rig prerequisites

- Devices: VICE (`/usr/local/bin/x64sc`), U64 Elite at 192.168.1.13, C64 Ultimate at 192.168.1.146, U2+L at `u2`. No other session may use them during a run. <!-- A:TOOL-864 -->
- The U2 sits in the C64U's cartridge port. The C64U setting `C64 and Cartridge Settings / Cartridge Preference` is set to `External` while the U2 cases run, because with `Auto` the U2 runners are reported to fail (TOOL-009, not verified on hardware; the harness has no run with `Auto`). The harness sets it to `External` at runtime (not saved to flash) before the U2 phase and sets the original value back afterwards, resetting the C64U after each change (whether a reset is required is not verified), then checks the C64U configuration against a snapshot (`(harness).u2-rig-restore`). <!-- A:TOOL-865 A:TOOL-009 -->
- The C64U and the U2 share one machine, so their phases never run at the same time. <!-- A:TOOL-866 -->
- Upload folder: `/USB2/_hil-c64bridge` (U64, C64U) and `/USB0/_hil-c64bridge` (U2). It is removed through FTP at the end of a run. The cases also reset and reboot the machine, write memory and debug registers, change configuration (including saving some categories to flash with `save_flash` and loading a drive ROM from `/Flash`), mount images and start streams. The `save_flash` case writes the original value back in a `finally` block, so the touched category is restored even when the case fails, unless the device cannot be reached. <!-- A:TOOL-867 -->
- `c64_system poweroff` is not run on the U64 and C64U (it leaves the machine off until its outlet is switched). `power_cycle` is not run either: on the C64U it drives the Ultimate Tool Menu and is not automated, and on the U64 Elite MK1 it has no menu item and stops with an error (TOOL-063). <!-- A:TOOL-868 -->
- At the start of each backend run the configuration is snapshotted; at the end it is restored and the diff must be empty. This does not apply with `--only`: the harness then neither restores nor diffs, so take a `c64_config` snapshot before and restore it after. <!-- A:TOOL-869 -->

## Argument coverage

Besides operations, the gate checks arguments. Each run records which arguments the cases pass (`usedArgs`) and which arguments the supported operations have (`allArgs`). An argument that no case passes on any backend must be listed in `arg-baseline.json` with a reason, otherwise the gate fails ("arguments without a case"). `node scripts/hil/gate.mjs --runs 1 --write-arg-baseline` rewrites the list from a run and keeps existing reasons. Cases for the arguments that change behaviour are in `cases/15-*` to `cases/20-*`. <!-- A:TOOL-870 -->
