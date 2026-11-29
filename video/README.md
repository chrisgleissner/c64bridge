# Showcase video

This directory generates the c64bridge showcase video (1920 x 1080, about 9 minutes) and a YouTube Short
(1080 x 1920, 59.8 s) from scripted calls to the real server and the VICE emulator. The published video is at
https://www.youtube.com/watch?v=jA33ZkNf-ho.

- [SPEC.md](SPEC.md): how the videos are made and the rules they keep: requirements, pipeline, scenes, design, audio,
  claims, privacy, checks, outputs, publishing, and how to extend them.
- [SCRIPT.md](SCRIPT.md): the tool calls of every recorded shot. The build reads its BASIC programs.
- [timeline.yaml](timeline.yaml): scenes, beats, captions and audio of both cuts.
- [claims.yaml](claims.yaml): the evidence for every factual statement on screen.
- [web/components/README.md](web/components/README.md): renderer components, beat fields and layouts.

## Quick start

From the repository root, with VICE, Xvfb, ffmpeg, Chrome and the pinned MEGA65 Open ROMs installed (SPEC.md
section 3.1):

```bash
npm ci && npm run build
npm --prefix video ci
export C64BRIDGE_VICE_ROM_DIR=/path/to/open-roms
npm --prefix video run build          # both cuts, all checks; results in video/out/
npm --prefix video test               # unit tests, no VICE or Chrome needed
```
