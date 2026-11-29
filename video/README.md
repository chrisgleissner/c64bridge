# Showcase video

This directory generates the c64bridge showcase video (2:15, 1920 x 1080) and a Short (1:00, 1080 x 1920) from
scripted calls to the real server and VICE. Design: [DESIGN.md](DESIGN.md). Script: [SCRIPT.md](SCRIPT.md).
Differences from both: [DEVIATIONS.md](DEVIATIONS.md).

## Requirements

- Linux with Node.js 24 or later
- VICE (`x64sc`, tested with 3.10), Xvfb, ffmpeg and ffprobe (tested with 8.0), `tar`
- Google Chrome or Chromium (`CHROME_BIN` selects another binary); not needed up to stage `audio-render`
- The pinned MEGA65 Open ROMs in `C64BRIDGE_VICE_ROM_DIR`. The SHA-256 values are in
  [Dockerfile.sidwave-render](../Dockerfile.sidwave-render).
- Free TCP ports in 6530-6539 and free X displays in :130-:139

## How to regenerate

From the repository root:

```bash
npm ci && npm run build
npm --prefix video ci
export C64BRIDGE_VICE_ROM_DIR=/path/to/open-roms
npm --prefix video run build
```

The results are in `video/out/`:

| File | Content |
| --- | --- |
| `c64bridge-showcase-<version>.mp4`, `c64bridge-short-<version>.mp4` | The two cuts |
| `c64bridge-showcase-<version>.srt`, `c64bridge-short-<version>.srt` | Captions |
| `youtube-full.md`, `youtube-short.md` | Title, description, tags and chapters for the manual upload |
| `c64bridge-video-thumbnail.png`, `video-poster.jpg` | Thumbnail, and the same picture as a JPEG of at most 150 KB |
| `c64bridge-video-traces-<version>.tar.gz` | The recorded traces with host paths replaced |
| `c64bridge-video-manifest.json` | Tool versions, ROM hashes, input hashes, stage timings, output hashes |
| `qa/` | Stills at 10, 50 and 90 % of every scene (with and without layout guides), a contact sheet per cut, and `report.json` |

## Flags

Pass flags after `--`, for example `npm --prefix video run build -- --draft --cut short`.

| Flag | Effect |
| --- | --- |
| `--cut full\|short` | Build one cut. Without it, both are built and `video/out/` is emptied first. |
| `--scene S06[,S07]` | Render these scenes only and stop after stage `frames`. The segment paths are printed. |
| `--from <stage>` | Do not run earlier stages; use their cached results. |
| `--to <stage>` | Stop after this stage. |
| `--no-cache` | Run every stage again, also when its key is unchanged. |
| `--draft` | Render every second frame and encode with `-crf 28`. For layout work. Skips the acceptance checks. |
| `--check` | Run the acceptance checks in a draft build too. A full-quality build always runs them. |
| `--upload-master` | Also write both cuts scaled by 2 (3840 x 2160 and 2160 x 3840) as `*-upload.mp4`. |
| `--server npx` | Record against `npx -y c64bridge@<version>` instead of `dist/`. `<version>` is that of `package.json`. |

## Stages and cache

| Stage | Work |
| --- | --- |
| `preflight` | Tool versions, ROM hashes, free ports, and a run of every BASIC program of SCRIPT.md on the Open ROMs |
| `productions` | Builds Pulse Guard and checks the size of the Bridge Card |
| `capture` | Records the shots `card`, `lists`, `hello`, `bugfix`, `game`, `debug`, `midi` and `preset`, up to 3 at a time |
| `audio-render` | Renders the music bed and the voice stems through the server |
| `derive` | `facts.json`, the compiled timelines, captions; evaluates `claims.yaml` |
| `frames` | One lossless segment per scene and cut, with a page audit of every fifth frame |
| `mix` | One audio track per cut, at -14 LUFS |
| `encode` | The MP4 files |
| `package` | Sidecars, thumbnail, QA pictures, traces archive, manifest, acceptance checks |

Stage results are in `video/.cache/<stage>/<key>/`; `VIDEO_CACHE` selects another directory. A key is a hash of the
code and inputs of the stage. The keys of the recordings include the server version, the git commit, the hashes of
`dist/`, the VICE version and the ROM hashes, so a new commit records everything again. A change to a caption or beat
renders only its scene again; a change to `README.md` changes the facts and renders all scenes again. Package always
runs. Shots write their working files to `video/.cache/work/`, because tool arguments name files below the repository.

To record stages 0-3 on one machine and render on another, copy the cache directory and run
`npm --prefix video run build -- --from derive --check`.

## Editing

- Scenes, beats, captions, the audio and the full-cut `pace` of each scene: [timeline.yaml](timeline.yaml). Times are
  written without the pace; [lib/timeline.mjs](lib/timeline.mjs) stretches them. The audio entries are described
  at the top of [lib/mix.mjs](lib/mix.mjs), the beat fields in [web/components/README.md](web/components/README.md).
- Every factual statement on screen needs an entry in [claims.yaml](claims.yaml). Every caption that contains a digit
  must be listed there; the build fails otherwise.
- Renderer only, without the pipeline: `node video/render.mjs --stills 10,50,90 --check`.
- Tests: `npm --prefix video test`.

## Acceptance checks

Stage `package` writes `out/qa/report.json` and fails when a check fails. The numbers are those of DESIGN.md
section 11: 1 resolution, rate and duration; 2 loudness and silences; 3 black and frozen intervals; 4 first frame;
5 determinism; 6 shots; 7 trace integrity; 8 claims; 9 text fit; 10 safe areas; 11 caption contrast; 12 privacy;
13 ROMs; 14 npm package; 15 reading time (every caption, panel text, diagram state and map state); 16-23 the checks of
[lib/checks.mjs](lib/checks.mjs) `round2Checks`; 24 audio transitions ([lib/transitions.mjs](lib/transitions.mjs)): one
tune at a time, changes on a beat, recorded sound within 80 ms of its picture, no click, no level jump. Check 24 writes a 4 s excerpt and a
spectrogram of every boundary, and the table `transitions.txt`, to `out/qa/audio/`. The tests give every check a broken
input and expect it to fail.

The checks do not replace a look at `out/qa/` and at both cuts with and without sound.

## Build time

A full-quality build from an empty cache takes 30 to 60 minutes on a desktop computer; frame rendering and encoding
dominate. A second run with every stage cached takes about a minute.
