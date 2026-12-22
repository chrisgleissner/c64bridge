---
name: drive-manager
description: Use when the user wants to mount, unmount, create, copy or inspect disk images or drive state (D64, D71, D81, drive slots, drive power).
---

## Intent

Use this skill for disk image mounts, blank media creation, drive resets, power changes, and mode changes.

For a C64 program that loads, saves or lists files itself, read `c64://drive/spec#files-in-a-program` and use `.github/skills/assembly-program/SKILL.md` or `.github/skills/basic-program/SKILL.md`.

## Inputs

- Desired action: inspect, mount, create, unmount, reset, power cycle, or mode change.
- Target drive slot.
- Any image path, format, or verification requirement.

## Execution

1. Call `c64_disk` with `op: "list_drives"` before any mutation. On VICE it also shows the directory of the image that this server mounted (at most 40 files) and its free blocks. <!-- A:TOOL-974 -->
2. For image mounts or unmounts, use `c64_disk` with `op: "mount"` or `op: "unmount"`. On VICE, `mount` attaches the image through autoload: the machine resets (RAM is cleared, the running program is lost) and the first program is loaded, not run (`loadedFirstProgram: false` for an empty image; if a checkpoint stops the CPU during the load, the result says `stopped` and the load may be unfinished), is limited to drive 8, takes no `type` override, and accepts disk-image extensions only; `unmount`, `create_image`, `file_info`, `find_paths`, `find_and_run` and `upload` need an Ultimate backend. <!-- A:TOOL-898 -->
   To run your own program after the mount, to write-protect the drive, or to read or rebuild the image on the host while it is mounted: `#mounted-image-on-vice`.
3. For a disk with your own files, use `c64_disk` with `op: "build_image"`. It writes a D64 on this host from `files`, or a blank one without `files`, needs no external tool and works with every backend: `{"op":"build_image","path":"build/game.d64","files":[{"path":"build/game.prg"},{"path":"levels.bin","name":"MAP","type":"seq"}]}`. The name defaults to the host file name without its extension, in upper case; a `.prg` file becomes PRG, `.usr` USR and a data file SEQ. `LOAD"*",8` loads the first file. Then mount the image, on an Ultimate with `location: "host"`. <!-- A:TOOL-973 -->
   A BASIC source (`.bas`) or assembly source (`.asm`, `.s`, `.a65`) in `files` is stored as the PRG that it compiles to, with `type: "seq"` as text; with a `path` that ends in `.prg` the result is that PRG on the host. <!-- A:TOOL-973b -->
   To see what is on a disk image of this host, or to get a file that a program saved, use `op: "read_image"`; `name` with `outputPath` writes one file to the host. Without `path` it reads the image mounted in VICE, after VICE has written it. On an Ultimate, an image mounted with `location: "host"` is a copy on the device, so its saves are not in the host file. <!-- A:TOOL-973 -->
   Use `op: "create_image"` only for a blank D64, D71, D81 or DNP on the storage of an Ultimate, and verify the result.
4. For drive hardware state, use `c64_drive` with `op: "reset"`, `op: "power_on"`, `op: "power_off"`, `op: "set_mode"`, or `op: "load_rom"` (c64u and u2 only, destructive).
5. Files on the storage of an Ultimate, with `c64_disk`: `op: "find_paths"`, `op: "file_info"` and `op: "find_and_run"` (`#find-files-on-the-device`); copy host files there with `op: "upload"` (`#upload-to-the-device`).

## Validation

1. Re-run `c64_disk` with `op: "list_drives"` after each mutation.
2. Confirm the final drive slot, mounted image, and mode in the summary.

## Safety

- Warn before power changes, resets, or other actions that may interrupt running software.
- Confirm destructive or stateful actions before executing them.

## Mounted image on VICE

On VICE, `waitForLoad: false` returns while the first program is still loading. Use it when you run your own program next, which ends that LOAD. <!-- A:TOOL-898h -->
On VICE, `attachmentMode: "readonly"` write-protects drive 8 and later mounts keep it (the result reports `mode: "readonly"`). <!-- A:TOOL-898b -->
On VICE, mount with `attachmentMode: "readwrite"` to clear the protection before the image is attached. <!-- A:TOOL-898c -->
A managed VICE restart also clears it. <!-- A:TOOL-898d -->
VICE keeps the last track that a program wrote to a D64, D71, D81, G64 or G71 in memory. Before you read, copy or rebuild the image on the host, call `op: "list_drives"`: it has VICE write the track and reports `hostImage.state` for drive 8 (`current`: the file is complete; `open` or `writing`: list again later; `changed_on_host`: mount the image again). <!-- A:TOOL-898e -->
When the host replaced the image while it was mounted, a later mount, reset or poweroff discards the drive's pending track instead of writing it into the new image. <!-- A:TOOL-898f -->
For a D81, the drive's track is kept when nothing shows whether the host or the drive changed the file, and the result says so; if you had rebuilt the image, build it again and mount it. <!-- A:TOOL-898g -->

## Find files on the device

To locate files by name on the device, use `c64_disk` with `op: "find_paths"` (`nameContains`, optional `root`, `extensions`, `maxResults`); it searches one directory (`root`, no recursion) and returns at most one match per extension pattern (at most 16 patterns); `truncated` only means more patterns matched than `maxResults`; `false` does not mean no other file matches. <!-- A:TOOL-094 -->
Use `c64_disk` with `op: "file_info"` or `op: "find_and_run"` when inspection or launch is part of the task. Ultimate file discovery, `fs_stats` and shuffle are single-directory operations with at most one match per pattern; do not promise recursive enumeration. <!-- A:TOOL-095 -->

## Upload to the device

To copy host files to the device, use `c64_disk` with `op: "upload"` (`inputPath` is a host file or folder, `path` the device folder, for example `/USB2/Demos`). It needs an Ultimate backend (`c64u` or `u2`; VICE has no FTP server) and writes device storage, so it is a destructive operation. A folder is uploaded as `path/<folder name>/...`. It refuses `/Flash`, `/Temp`, paths inside disk images, empty files, and any existing name unless `overwrite: true` (a replacement is not undoable: the old content is gone once the upload starts). The whole upload is checked before anything is written. Dot-files and symbolic links are skipped and listed in `skipped`. Names are matched without regard to case. Check the result `files` for the paths and sizes that were confirmed with `SIZE`; then run the program with `c64_program` `run_prg` from that device path. <!-- A:TOOL-043 A:TOOL-097 -->
