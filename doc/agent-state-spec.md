# c64bridge agent state specification

This document describes how c64bridge persists its interval ("background") tasks. Call tasks (detached runs of allowlisted operations such as `c64_memory.wait_until`) are held in memory only and are not persisted; see [hardening-behavior.md](hardening-behavior.md#tasks). The implementation is `src/tools/meta/background.ts`; the state files are written under the state root.

## 1. Directory layout

The state root is `C64BRIDGE_STATE_DIR`, default `~/.c64bridge`. <!-- A:TOOL-776 -->
`C64_TASK_STATE_FILE` moves the registry file; the `tasks/` folder is then created beside that file. <!-- A:TOOL-777 -->

```text
<state root>/
 ├─ tasks.json                  # registry of interval tasks
 ├─ tasks.json.lock/            # claim files of the registry lock
 └─ tasks/
     └─ background/
         └─ <task id>/
             ├─ task.json
             ├─ result.json
             └─ log.txt
```

Only interval tasks have a folder. There are no foreground task folders and no `session.json`. <!-- A:TOOL-778 -->

## 2. Task identity

`id` is `<session UUID>_<counter>_<name>`. The UUID is generated once per server process, and the counter starts at 1 in each process. <!-- A:TOOL-779 -->
`name` is chosen by the caller. It is 1 or more characters from `A-Z a-z 0-9 _ . - ` and space, and does not start with `.`, `-` or a space. <!-- A:TOOL-780 -->
Names are unique among running tasks, interval and call tasks together. Starting a task with the name of a running task is a validation error, also when that task runs in another live server process. Starting a task with the name of a finished task replaces it and removes the old folder. <!-- A:TOOL-781 -->
`folder` is `tasks/background/<id>`, relative to the state root. A folder path that would leave `tasks/background/` is refused. <!-- A:TOOL-782 -->

## 3. Operations and limits

An interval task repeats one of `read`, `write`, `read_screen` or `menu_button` (also `read_memory` and `write_memory`, which are normalised to `read` and `write`). <!-- A:TOOL-783 -->
`arguments.address` accepts the address forms of `c64_memory` `read`. A label is resolved once at the start and stored as its number, so a later program start does not change the address of the task. <!-- A:TOOL-783b -->
`intervalMs` is an integer from 100 to 86,400,000 (default 1000). <!-- A:TOOL-784 -->
`maxIterations` is an integer from 1 to 100,000; when it is omitted the task runs until it is stopped. <!-- A:TOOL-785 -->
At most 16 tasks can be running per process (the limit of the shared task engine). <!-- A:TOOL-786 -->
The registry keeps all running tasks and the 200 most recently updated finished tasks; older finished tasks and their folders are removed. <!-- A:TOOL-787 -->
Status changes are persisted at once. Repeated iteration updates are written at most once per second per task. <!-- A:TOOL-788 -->

## 4. tasks.json

The file is a JSON object `{ "tasks": [ ... ] }`. It is written through a temporary file in the same directory and a rename. <!-- A:TOOL-789 -->
Access is serialised among server processes in the same PID namespace by a lock directory `tasks.json.lock/` with one claim file per contender. A suspended owner retains its claim. Dead owners are reclaimed, including recorded process identities that Linux procfs shows were replaced. A legacy foreign claim or one whose process identity cannot be verified may block access until its PID exits. <!-- A:TOOL-904 -->
A missing file is created with an empty list. An unreadable or malformed file is moved aside as `tasks.json.corrupt-<timestamp>` and the registry starts empty. <!-- A:TOOL-791 -->

Each entry has these fields:

| Field | Type | Meaning |
|---|---|---|
| `id`, `name` | string | Identity (section 2). | <!-- A:TOOL-792 -->
| `type` | string | Always `"background"`. | <!-- A:TOOL-793 -->
| `operation`, `args` | string, object | The repeated operation and its arguments. | <!-- A:TOOL-794 -->
| `intervalMs`, `maxIterations`, `iterations` | number | Interval, optional iteration limit and iterations completed. | <!-- A:TOOL-795 -->
| `status` | string | `running`, `completed`, `stopped` or `error`. | <!-- A:TOOL-796 -->
| `startedAt`, `updatedAt` | string | ISO 8601 UTC timestamps, as produced by `Date.toISOString()`. | <!-- A:TOOL-797 -->
| `stoppedAt`, `nextRunAt` | string or null | Time the task ended, and time of the next iteration while it runs. | <!-- A:TOOL-798 -->
| `lastError` | string or null | Error message of a failure or interruption. | <!-- A:TOOL-799 -->
| `lastResult` | any or null | Result of the latest iteration, stored in full when its JSON is at most 2100 characters (a 40x25 screen always fits), otherwise `{ "truncated": true, "preview": "<first 2100 characters>" }`. | <!-- A:TOOL-800b -->
| `folder` | string | Relative task folder (section 2). | <!-- A:TOOL-801 -->
| `backendId` | string or null | Backend the task was pinned to when it started. | <!-- A:TOOL-802 -->
| `ownerPid`, `ownerSession` | number, string | Process and session that own the task. | <!-- A:TOOL-803 -->

A task whose owner process is gone while its status is `running` is set to `stopped` the next time a server reads the registry, with `lastError` "Interrupted by MCP server restart; start the task again to resume monitoring." <!-- A:TOOL-804 -->
A server does not stop, delete or overwrite a running task that is owned by another live server process. <!-- A:TOOL-805 -->

## 5. Task folder

`task.json` holds the registry entry plus `resultPath`, the relative path of `result.json`. <!-- A:TOOL-806 -->
`result.json` is rewritten on each persisted change with `id`, `type` (`"task"`), `name` (the operation), `created`, `updatedAt`, `status`, `iterations`, `lastResult` and `lastError`. <!-- A:TOOL-807 -->
`log.txt` holds lines `[<ISO timestamp>] <message>`. When it grows past 256 KiB, only the last 256 KiB (from the next line start) are kept. <!-- A:TOOL-808 -->
`delete_task` removes a finished task that this process owns from the registry and deletes its folder. A running task must be stopped first. <!-- A:TOOL-809 -->

## 6. Status mapping

The task engine has the states `working`, `completed`, `failed` and `cancelled`. The registry stores them as `running`, `completed`, `error` and `stopped`. <!-- A:TOOL-810 -->
