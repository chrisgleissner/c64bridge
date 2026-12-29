---
name: system-control
description: Use when the user wants to pause, resume, reset, reboot or power off the machine, manage background tasks, or read or change Ultimate configuration.
---

## Intent

Use this skill for pause/resume, reset, reboot, power, menu actions, background tasks, and configuration workflows.

## Inputs

- Desired machine action or configuration change.
- Any task name, configuration category, or configuration item involved.
- Whether state persistence or flash save is required.

## Execution

1. Use `c64_system` with `op: "pause"`, `op: "resume"`, `op: "reset"`, `op: "reboot"`, `op: "poweroff"`, `op: "power_cycle"`, or `op: "menu"` as needed (`menu` and `read_menu_screen` are c64u and u2 only). Further operations: `read_menu_screen`, `performance_report` and `stop_all_tasks`. `power_cycle` verifies Tool Menu screens between injected keys on the C64U and Elite II (the Elite MK1 has no Power Cycle item and returns an error) <!-- A:TOOL-063 -->
   `power_cycle` uses REST reboot on U2-family cartridges and a fresh VICE start on VICE.
   `reset`, `reboot` and `power_cycle` accept `waitForReady: true` (with `readyTimeoutMs`, default 15000) to wait for the BASIC READY. prompt; a timeout is reported as `ready=false`, not as an error. `pause` and `resume` also work on VICE: `pause` holds the binary monitor connection open, which stops the CPU, until `resume`. `reset`, `reboot`, `power_cycle` and `poweroff` end the pause.
2. Use `c64_system` task operations for background task lifecycle management. Stop running tasks before `op: "delete_task"`; deletion removes a finished task and its artifacts. Default state lives under `C64BRIDGE_STATE_DIR` (otherwise `~/.c64bridge`); concurrent server sessions own their tasks separately.
   To run one long operation in the background use `op: "start_task"`, then `op: "task_result"`: `#background-tasks`.
3. Use `c64_config` REST operations for all C64U/U64/U2 configuration reads, writes, snapshots, diffs, and status checks. `load_flash`, `save_flash` and `reset_defaults` take an optional `category` to limit the operation to one configuration category. Do not navigate configuration menus through injected keyboard input.
4. Use `c64_input` `key` only for single PETSCII/KERNAL-queue keys and `keyboard` only for physical C64 key chords on Ultimate REST input. Firmware-menu navigation is an exception only when REST has no equivalent, such as the machine code monitor, visual SID editor, or Tool Menu.

## Validation

1. Confirm the resulting machine or configuration state in the summary.
2. When configuration changes are involved, report the category and item that changed.

## Safety

- Require explicit confirmation before reset, reboot, poweroff, flash save, or destructive config resets.
- `poweroff` is not available on U2-family cartridges. On C64U/U64 it does not restore power by software. Before powering off, read the item back with `c64_config` `get` (store `U64 Specific Settings`, item `Power On After Power Loss`); if it is not `On` (it is `Off`, `Last State` or absent), say so and get confirmation that someone can switch the outlet. Tell the user that power must be restored at the outlet and that the machine then starts by itself only if "Power On After Power Loss" is `On` (C64 Ultimate, and Ultimate 64 Elite II from source, not measured; default `Off`). `Last State` does not restart it: the control module records `poweroff` as off (source-based, not measured on the C64U). <!-- A:TOOL-069 A:TOOL-903 -->
- Never leave the system paused without telling the user.
- The items `Ultimate DMA Service` and `Network Password` (store `Network Settings`) control remote memory access to the machine: report any change to them explicitly (`c64://ultimate/networking`). <!-- A:NET-030 A:NET-072 -->

## Background tasks

To run one long operation in the background (any client), use `op: "start_task"` with `operation` set to an allowlisted `tool.op` key and its `arguments`, then `op: "task_result"` with `name` and `waitMs` (0-60000) to collect the result. Keys: `c64_memory.wait_until`, `c64_memory.wait_for_text`, `c64_debug.wait_for_state`, `c64_debug.profile_frame`, `c64_sound.capture_samples`, `c64_sound.pipeline`, `c64_sidsource.convert`, `c64_sidsource.reconstruct`, `c64_sidsource.render`, `c64_sidsource.analyze_music`, `c64_sidsource.compare`, `c64_graphics.capture_frame`, `c64_graphics.record`, `c64_graphics.capture_sequence`, `c64_graphics.analyze_motion`, `c64_program.batch_run`, `c64_program.bundle_run`, `c64_test.run_scenario`, `c64_test.replay`, `c64_test.record`, `c64_test.fuzz`, `c64_test.matrix`, `c64_disk.upload`. <!-- A:TOOL-064 --> Example for `c64_system`: `{"op":"start_task","name":"wait-ready","operation":"c64_memory.wait_until","arguments":{"condition":{"type":"screen_text","text":"READY."},"timeoutMs":60000}}`, then `c64_system` `{"op":"task_result","name":"wait-ready","waitMs":30000}`. `stop_task` cancels it. A capture or batch task blocks conflicting writes, resets and capture calls on that backend until it ends. Tasks do not survive a server restart.
