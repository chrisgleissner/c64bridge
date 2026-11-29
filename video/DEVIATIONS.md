# Deviations from DESIGN.md and SCRIPT.md

## C1 (capture harness)

- Trace: requests and responses of the numbered shot-table calls carry `call`; harness calls (the `c64_memory`,
  `c64_debug` and `c64_batch` calls of a text step or frame step) carry none. Why: text steps add `tools/call` requests
  between table calls, so counting requests would not give the table number. Timeline references must use `call`.
- Trace: responses to `tools/list`, `resources/list` and `prompts/list` carry `names`. Why: `tools/list` and
  `resources/list` exceed 8 KiB and their `raw` is elided, but `facts.json` needs the counts and names.
- Trace: the `head` of an elision record stops before the first pixel `data` string. Why: pixel data stays out.
- Server environment: `C64BRIDGE_CONFIG` is set to `video/.cache/state/<shot>/c64bridge.json` (`{"vice":{}}`). Why:
  with only `HOME` passed through, the server reads `~/.c64bridge.json`, which may configure real hardware.
- Sound alignment: `soundStart` in `lib/step.mjs` (first sound with 80 % of the next 0.25 s above the threshold)
  replaces `onset()`. Why: VICE records clicks at 0.0 s and 0.86 s while the Open ROMs boot, so `onset()` returned 0.
  Measured with 200 Pulse Guard frames: offset 3.21 s, difference -0.005 s.
- Joystick in the frame-step loop: one `press` with the full held set when it changes, `release` only when it becomes
  empty. Why: on VICE a `press` replaces all lines of the port, and `release` also detaches the joyport device.
- The sound recording is `<shot directory>/sound.wav` (SCRIPT.md also says `W/sound.wav`). VICE is ended by the
  harness with the monitor quit command, not by `c64_system poweroff`, so no such call appears in the traces.
- Palette: until the `card` shot writes `video/.cache/palette.json`, frames use VICE's own palette, saved as
  `video/.cache/palette.provisional.json`.

## C2 (remaining shots)

- Server environment: `C64BRIDGE_ALLOW_HIDDEN_PATHS=1` added to `serverEnv`. Why: the server rejects paths below
  `video/.cache` as hidden (`c64_sound play`, `symbolsFile`). `audio-render` also sets `VICE_BINARY` to a missing file,
  so that the server cannot start an emulator of its own.
- Bridge Card: the static line is split over rows 13 and 15 (as one line it has 41 characters). `$D016` is switched by
  the main loop at lines 190 and 206, inside the blank rows around the scroller, so that no other row moves; the one
  interrupt at line 251 is unchanged. `$D016` for the whole frame would shift the static rows.
- Runner: `card` runs first and `audio-render` last in one command. `shot.json` has further fields: `scorePath`
  (midi), `presets` (preset: the `play_preset` enum, because the `tools/list` response is elided from the trace; use it
  for the S09 count), `files` (audio-render), `shotY` and `soundSeconds` (debug), `soundDifferenceSeconds` (game).
- `game/vars.json` holds, per frame, the bytes of the `c64_memory read vars` call and the decoded state, wave, shield
  and score. Why: the batch responses are elided from the trace with the pixels; the S07 HUD must read this file.
- Shots without a `reset` call first wait for `READY.` with an unnumbered `c64_memory wait_for_text`.
- `debug`: 9 s of play before call 4 (script: 3 s; S08 plays 8.6 s of sound before the stop) and 200 resumed frames
  (script: 150; the scene part is 200 frames). `audioOffsetSeconds + frame / FPS` holds for the `resumed` frames.
  `soundSeconds.running` and `.stopped` come from the size of the growing WAV and may trail by about 0.15 s. If call 7
  has to be repeated, only the last calls 7 and 13 keep their call number.
- `preset`: waits 20 s (script: 15 s) because S09 plays 18 s of the recording.
- `midi` and `preset` align with `firstNote` (50 ms windows) in `shots/midi.mjs`; `soundStart` placed the first note
  of "Neon Run" 1.5 s late.
- `audio-render`: numbered calls are 1 (bed) and 3 (stems); its `shot.json` has no frames.

## R1 (renderer, S01-S06)

- `bleed` captions sit at y 938-1034, not 880-1000. Why: the plate covered the game's status row and C64 text; the
  320 x 200 window ends at y 936.
- Short captions: plate padding 10 x 16 px, line height 1.1, `bleed-v` top plate 170 px high; a caption shrinks (to at
  least 48 px, full 44 px) until it has at most two lines. Why: two 64 px lines did not fit the zones.
- Wire layout station headings are two lines at 28 and 22 px, not 40 px. Why: 40 px does not fit the columns.
- S06 under the hood: the third pause is the first `memory get` of `$0400` after the keyboard feed, not the first
  `memory get` after it. Why: the first one reads `$0801-$0810`, and the caption says the screen is read.
- S06 the call 2 and call 4 requests show up to 24 lines, more than 9, so that the whole message is visible.
- S04, S05: packets show `params.arguments` (requests) and the result text (responses); the full line would not fit.
- Facts names (components README): `underTheHood.*`; SCRIPT.md `{bmRequests}` is
  `{facts.underTheHood.bmRequests}` in `timeline.yaml`. `audio` of a scene: `{source: game, shot, mark}` or
  `{bed: neon_run, gainDb?}`.
- The server also serves `/data/work/<shot>/` (`dissect.png` lies in the work directory). Traces are redacted
  (DESIGN.md 6.3) by the server as they are served.
- The renderer takes no new screenshot when the page's state equals that of the previous frame. Verified: 268
  frames rendered in reverse order in a fresh Chrome equal the segment frames.
- Measured (8 cores, Chrome 158): one worker about 12 screenshots/s at 1920 x 1080 and 1080 x 1920, four workers
  21/s together. S01-S06 in both cuts (7175 frames) with `--check`: 151 s.

## R2 (S07-S11, thumbnail)

- Thumbnail: the picture is 240 x 182 pixels of the frame at x3 (720 x 546, at 40, 87), not 320 x 200 at x3. Why: a
  960 px picture leaves 240 px beside it, and "AI AGENT" at 110 px is 468 px wide. The score and shield lines are left
  out so that no text is cut; the columns shown are those with the most non-black pixels. The request line is wrapped
  before `"program"`.
- S07 HUD: one value per line in the 144 px gutter (values 28 px), under the two-line heading `c64_memory` / `read vars`.
- S08: the picture before the stop is the one still of mark `running` for 430 frames, so S08 (and S10) are marked
  `static: true` for the freeze check. Registers and disassembly are formatted views of the recorded response; the
  disassembly has its column padding reduced to one space.
- S09: layouts `scope` and `scope-v` (SCRIPT.md names `stack` for the Short). The first lane ends left of the inset.
  The Short inset is the Short's own 352 x 232 crop at x1. Each 40 ms window starts at the first rising mean crossing
  in the 20 ms after the current time, so that periodic waves stand still. Lane colours are C64 orange, green and
  light grey, which no station uses. The preset request is shown in the agent panel from frame 800 and its response
  from frame 830 (the MIDI response is removed at 800). The count chip lies in the free top left of the scope region.
- S09 Short: the response is shown as `summary` text and `losses[0]` (code, count, message) without JSON syntax, at
  24 px, because the JSON form does not fit the 344 px lane.
- S11 Short: the `bleed-v` layout has a lane slot at (60, 1156, 820, 344) for the end panel.

## P (pipeline, audio, checks)

- `facts.resources` is 68, the length of the recorded `resources/list`, and S03 shows it. The README sentence says 54:
  it leaves out the 13 `c64://skills/...` resources and `c64://platform/status`. `derive` fails unless the recorded
  list without those equals the README count (`facts.resourceBreakdown`).
- Audio entries of `timeline.yaml` (described in `lib/mix.mjs`): lists with `at`, `source: recording | silence`,
  `fadeFrom`. The bed position is the time since its first use in the cut, modulo the 155 s render. Shot `debug`: the
  sound of mark `running` ends where the CPU stops, mark `stopped` is silent, and check 2 accepts that declared silence.
- Mix: `loudnorm` targets a true peak of -3.5 dBTP (-2.5 left the full cut at -0.9 dBTP after AAC), because AAC raises peaks, and runs in its dynamic mode when a
  linear gain cannot reach -14 LUFS under that ceiling.
- Check 3: `blackdetect` uses `pic_th=0.995` (the page background counts as black). Check 12 matches the user name as a
  whole word (the repository owner's public name contains it) and not at all for the CI accounts `root` and `runner`;
  home directories are always matched.
- A draft encode repeats each rendered frame, so that drafts also have 50 fps and the exact durations.
- `--server npx` runs `npx -y --prefix <cache>/npx c64bridge@<version>`: without a prefix npx resolves the repository's
  own package and fails with `c64bridge: not found`.
- Added to the flags of DESIGN.md section 5: `--to <stage>` and the `VIDEO_CACHE` variable (used by section 12).
- `claims.yaml`: statements about recorded traffic refer to `facts.evidence.*`, computed in `lib/facts.mjs`.
- Output names follow the release asset names of section 10 (`c64bridge-video-thumbnail.png`,
  `c64bridge-video-manifest.json`); `video-poster.jpg` is written next to them for `doc/img/`.
- YouTube chapters leave out a scene that starts less than 10 s after the previous chapter (S02).
- The preflight probe reads its BASIC programs from SCRIPT.md.
- Small changes in renderer files: the page audit returns the drawn packets (`web/app.js`); `render.mjs` returns frame
  hashes, takes a job filter and passes the recording machine's paths to the server for trace redaction.

## Q (full build)

- S03-S06 full cut: changes so that no picture is frozen for more than 3 s (check 3), without marking these scenes
  static. S03: a note at 300 explains the install command; tool chips every 10 frames. S04: the prompt is typed at 1
  character per frame; a closing note at 870. S05: a "Next" note at 540. S06: monitor rows start at 150 (span 950, same
  end); the four facts appear 60 frames apart.
- S11 full cut: the card clip is 600 frames, the length of the scene.
- S09: the limit panel has no separate label, because its text already starts with "Stated limit:". S10: no line
  break between "Ultimate" and "64".

## F (viewer feedback U1-U7 and review findings)

The user feedback in `REVIEW.md` overrides DESIGN.md and SCRIPT.md. The sections above that describe removed scenes,
components or layouts no longer apply.

- Cuts (U1, U5, U6): full 6730 frames (2:15), Short 2990 frames (0:59.8). Order in both: S00 title, S01, S03, S04,
  S05, S07, (S08 full only), S09, S11. `timeline.yaml` holds all timings; the Short no longer reorders scenes.
- New scene S00 (U6): a title screen drawn by the renderer (name, one line, moving stripes in palette colours). The
  stripes are video graphics, not C64 output. Check 4 now requires the product name in frame 0 instead of a caption.
- Removed scenes (U3, U7): S02 (statement that the title card is a C64 program), S06 (JSON-RPC and monitor frames;
  its plain content is now three steps in S04, each tied to a recorded monitor command) and S10 (hardware and test
  caveats). SCRIPT.md requires S06 and S10, and D section 1 gives their times.
- Removed on-screen text (U3, U7): packets with JSON, hex rows, station names, the facts counters, the game variables,
  the disassembly and register panels, tool name chips, the count of example scores, the label of the sound recording,
  the request line of the thumbnail, the wordmark of the Short.
- Hard rule 2 (disclosed staging): the persistent footer is replaced by one line on the end card ("Scripted demo in
  VICE") and a paragraph in the YouTube descriptions, as U7 allows. "example prompt" labels stay.
- Limits (U7, D rule 3): "SID file reconstruction is experimental" is in the full video's description only. The
  statement that hardware playback was only checked by reading memory is not made; nothing shown or said concerns
  hardware sound. The video itself no longer mentions hardware.
- Focus (U2): the latest picture or panel beat has the focus; the other is drawn at 35 % and stands still
  (`web/lib/slots.js`).
- Reading time (U1): new check 15 (`lib/reading.mjs`) covers captions and panel texts. A program listing needs the
  minimum of 2.5 s. Check 3 allows a still picture for 8 s (was 3 s), because texts are held for reading.
- S08 (finding 1, U3, U7): the scene starts at the stop (6 s) and continues with the resumed game; the breakpoint,
  register, disassembly and memory panels are gone. While the CPU is stopped the music bed plays at -14 dB
  (`whileStopped` in `lib/mix.mjs`) instead of silence.
- S11 (U7): the end card lies over Pulse Guard instead of the Bridge Card, whose C64 text is technical. The `card`
  shot is still recorded for the palette.
- Captions, prompts and scene titles of SCRIPT.md are replaced by those in `timeline.yaml` (U1, U3, U7), and
  `claims.yaml` follows. S07 has no game variable panel. S09 shows the conversion loss and no request, and its
  experimental-reconstruction panel is gone. The layouts are those of `web/layouts/index.js`; the Short uses the
  plain background in every scene, and its text is never typed.

## Round 2, architecture diagram (section 4a)

- Animation order: the targets light during caption 5 and the three results travel during caption 6, because each
  step has to run while its caption is read. Section 4a lists the results (step 5) before the targets (step 6).
- Caption "You ask your AI agent in plain words." cites the README sentence that names the agents. Check 8 allows
  `kind: structure` only for the overview caption and the chapter titles.
- The 17 tool names stand in 6 rows and 3 columns, so that they are readable at camera scale 2.2.
- Inside c64bridge the elements outside the box fade out completely; only the beam stays.
- Reduced form: targets that follow one another stand together without the beam between them, because they are
  alternatives and not a chain.

## Round 2, frame and story (N1)

Timing:

- S01b has 570 frames and S07 730 (script: 500 and 800). The two S01b captions need 530 frames before the first gap.
  The target tiles enter from frame 295, under caption 2, and the list moves to the indicator in frames 510-560
  (script: 300-350, which would remove the tiles while their caption starts). The first row ends as the indicator's
  current item, to lead into card 1.
- S08: the resumed clip starts at frame 950 (the recording holds 200 frames after the resume), and the game's sound
  starts at frame 120, with `calm` at -14 dB before it, because the recording is silent earlier.
- S04: the prompt enters at frame 40 and the program at 360, so that the prompt can be read. In every split scene the
  first panel enters at frame 40 at the latest (check 17), not 25 frames after the caption.
- Cards: the outgoing bed fades out over frames 0-20, then plays at -14 dB until frame 260 (the 2 s sting alone leaves
  silence). `{ bed: sting, overlay: true }` states the sting that `lib/mix.mjs` adds to every card (check 16).
  `insert: true` marks the `calm` bed of S05, S08 and S09a-c, which is not a change of the chapter's bed.
- S01 plays the game from `boss+100` instead of the 400-frame `boss-fight` clip, which would hold a still picture.

Picture:

- Rail: drawn with `beam` of `web/lib/architecture.js`, not the reduced form of `architectureFrame`, whose one time
  argument moves both pulse and beam and would make the beam jump at every pulse. The hook and the end screen use the
  same beam.
- The beam has a blurred bloom, and its brightness is the glow times 1.4.
- C1 to S02: the card's beam stays while the card fades out, moves to the diagram's line in S02 frames 0-30 and
  leaves; S01b's beam sweeps in from frame 0. Both would otherwise be black for more than 0.2 s (check 3).
- Title: the stripe bands take the width of the beam first, then travel, and dim while they pass behind the words.
- S05: the station heads are at y 94 and the wire beam at y 166. The annotated frame (technical layer) lies below the
  JSON-RPC message in the left column, with 6 body bytes.
- S07: the HUD gutter is rect(1736, 150, 136, 620).
- S03 and S04 tech headers use "JSON-RPC response" for the initialize result.

Text and checks:

- Reading time (check 15): the hook's agent window, the end card's install command, source lines, targets and small
  print, and the Short's target names are secondary.
- Short: "Just ask in plain words." is now "Ask in plain words." and the S04 section title "Your request", because
  check 22 bans "just". The Short's end card names the four targets and drops nothing else.
- The landing page is not published yet; its claim cites the repository address in `package.json`.
- S09a-c and S10 are stand-ins of the exact length (`placeholder`, `static: true`).

## Round 2, director review R1

Director changes (R1.md overrides ROUND2.md):

- B1 replaces the `split` geometry of ROUND2.md section 5: the whole C64 picture with its border (pane x 48, y 100,
  scale 3, crop [0, 0, 384, 272], 1152 x 816); right column x 1232, width 640: rail y 100 h 96, panel y 212 h 384, tech
  y 612 h 304. Technical text is 18 px, at most 13 lines. The caption stays at FULL_CAPTION.
- B2 payoffs, B3 result route and overlap check, B4 text sizes, B5 S05 opening, B6 end screen, R1 chapter previews, R2
  indicator, R3 S07 HUD.

How the findings were applied where R1.md leaves a choice:

- B1: the shared right column also moves in `score`, `scope` and `map`. Split scenes set programs at 28 px. The technical
  lines have a 20 px pitch, so that 13 fit. The rail stations are 176 px wide.
- B2: a payoff starts at the beat with `payoff: true` and lasts until its `until` or the scene end. Other panels are
  dimmed. The S06 rail flash at frame 630 is replaced by the payoff flash at 575. In S08 the RAM comparison, the
  confirming panel, enters at 950 with the resume (was 905). A scene without a rail flashes a line above the caption.
- B3, B4: the target tiles are at x 1480, 380 wide; the HTTP and UDP lanes are at y 500 and 648; the target note has two
  lines. Results are 340 x 84, travel at y 118 from left of the VICE tile, and stack at y 260, 168 and 76.
- B5: S05 starts with a cut instead of the 10-frame crossfade, because S04's text would lie over the diagram's. The
  indicator stays visible while the diagram fades.
- B6: the sweep beam of S11 is at y 406. The Short's end card has its own layout (`stack-end`, panel y 1170, h 470).
- R1: number, title and why line are stacked in the left half, because the title and the preview would overlap.
- R1: the C4 preview is the Bridge Card (shot `card`), not the PETSCII frame of shot `tour`: that recording shows
  "?NOT IMPLEMENTED ERROR IN 10". The C6 frame (shot `sidwave`, `v1`) shows only the BASIC screen after RUN.
- R1: the build records shot `sidwave` for the C6 preview but does not derive facts from it yet: `lib/facts.mjs` reads
  the `formats` response, which the trace elides.

## Round 2, music chapter (W3b)

- The two R1 notes above on the C6 preview and the `sidwave` facts are resolved: the shot stores `formats.json` beside
  its trace, `lib/facts.mjs` reads it, and the build derives the facts of the shot.
- The compiled player draws nothing, so the recorded frames showed the BASIC screen. The shot now writes a text screen
  (title, voices, lead waveform) into screen and colour RAM with `c64_memory write` while each song plays, then
  captures it. S09b says so in its technical layer ("C64 SCREEN").
- The score has two voices, so S09b shows two scopes, not three. They are stems rendered from the same two scores by
  `c64_sound render`; the sound heard is the VICE recording. In the payoff the lead takes the whole scope area, with
  the triangle of version 1 dashed behind it. The second play starts at the lead's first note (mark `v2lead`).
- Layouts: S09a-c keep one left rectangle (48, 100, 1152 x 816) and one right column; the primary panel also covers
  the rail's place (y 100, h 496). S09c uses a new layout `convert`, not `map`.
- Components with `undimmed: true` (the right column of this chapter) are not dimmed, since dimming the picture group
  would stop the scopes while the sound runs on (`web/app.js`).
- S09a wraps long score lines, and shows each bar of a long groove as two halves. No character is changed.
- S09c: formats fly in once per beat or every 14 frames, whichever is shorter (the calm bed's beat is 44 frames). The
  calm bed plays until the round trip, whose recording starts at frame 1024. The player is at the bottom right at
  scale 2, with the recorded sound's scope to its left.

## Fix pass 1, package FN (R2 B2 and B3, critic 8 and 15)

- B3: S03 uses a new layout `setup` with the rectangles of R2, not the layout `flow` itself, whose panel slot belongs
  to S02 and whose card beam handover would cross the panel. The diagram stacks the four targets in a column, so that
  all names are readable in y 96-400. The chips enter at frame 15 (were 40) and the command at 330 (was 380): at 260,
  with its caption, the chips would miss the reading-time check. The count stands beside the initialize response.
- B2: the zones with three columns fit rect(48, 96, 1132, 800) only at a scale of about 1.0; the one-tool zones reach
  2.0. Close up, the map ends at x 1200 and fades out at its edges. The card also has a large picture below the
  operations, if there is room: the tile's picture enlarged, or a recording.
- Critic 8: `c64_program`, `c64_input` and `c64_debug` show running recordings in the card; `c64_disk` and
  `c64_graphics` draw their recorded still from the top. S10 also lists shot `lists` (boot picture of `c64_system`).
  Drive, printer, config and vice are not merged into one beat, because durations and captions stay unchanged.
- Critic 15: the Short's music beat opens with 1.5 s of the converted score's text, one block per voice, which closes
  into the three scopes over 0.5 s (web/components/short-score.js).

## Fix pass 1, package FS (R2 B1, C1-C4 and critic 2, 3, 6, 7, 10, 11)

- The `debug` shot has only one captured `running` frame, so S08 uses the recorded Pulse Guard `game` clip behind the
  prompt and keeps the `debug` take for its aligned sound and stopped/resumed pictures. S04 also uses this running
  game clip until the greeting program is shown. The prompts retain their reading time; their backgrounds move.
- The Ultimate REST lines in S05 are labelled illustrative because this production records only VICE. The VICE
  screen retains its own heading, and the monitor rows are replaced by valid REST method/path examples for that beat.
- S09c plays levelled excerpts from the recorded SIDWave take under the format map. The calm bed is an overlay at
  -14 dB relative gain. Its existing GoatTracker round-trip losses panel takes the place of the earlier format-losses
  panel. The final mix measured -14.0 LUFS integrated and -2.5 dBTP with no unintended silence.
- The mixer passes its raw full-cut samples to FFmpeg through a temporary file: in this sandbox, synchronous FFmpeg
  input through a pipe stalls. The audio filter and two-pass loudness targets are unchanged.

- B4: the SIDWave library reports "1 hits dropped". The quote panel shows "1 hit dropped"; the recorded response is
  unchanged.

## Fix pass 2 (R2 Check 2 and Critic Round 2)

- S04 now shows the recorded `hello` READY screen under its prompt from frame 0; this supersedes the pass 1 note that
  used the running game there. The Short's dimmed C64 beats state the same 0.6 level used in the full cut.
- The S03 column diagram uses the full 1824 x 320 top band. Every S10 zone uses the fit scale of the largest plate as
  its camera cap; the S10 beat content and timeline were left to the other worker.
- The full and Short end cards use an 88 % `--bg` ground with 48 px padding. The Short panel remains 960 px wide, with
  a 48 px URL, at least 34 px for other lines, and 30 px target names.
- The overview's first row is visible as its beam arrives. Its move to the indicator starts at frame 540, and C1 stays
  visible until S02 crossfades over it. The Short crossfades over the previous scene's last frame in 8 frames; its end
  panel begins at the scene cut. Scene lengths and captions remain the same.
- The SIDWave walkthrough bed is at -1 dB relative gain and the paused S08 bed at -8 dB. An audio-only mix measured
  about -16.8 LUFS short-term during 5:00-5:26 and -19.4 LUFS during 4:47-4:51, with SID playback near -14.1 LUFS.
  The full cut measured -14 LUFS integrated and -2.5 dBTP. No visual render was run in this sandbox.
- Critic defects 3 (the toolbox beats) and 6 (the title) were intentionally left as directed. There are no other
  departures from the requested pass 2 changes.

## Round 3 U22: audio transition audit

The following lists every foreground source change in timeline order. Times within a scene are frames at 50 fps;
scene lengths may move while the visual work is in progress. Before this pass every change between different main
sources had the same six-frame linear overlap, independent of tempo or key. The recorded beds have tempos of 136.7
(drive), 68.35 (calm), 125.31 with later tempo changes (basic), 115.67 (tour), and 125.31 BPM (sting). The SIDWave
score is 125.31 BPM and the Short MIDI score is 104 BPM. Different tunes therefore overlapped at incompatible tempos;
no claim about their keys is needed to identify the fault. All such joins now release the outgoing source before the
cut and attack the incoming source at the picture cut. Bed release starts on the preceding bar line. The recorded
game, SID and MIDI offsets remain locked to their pictures.

| Full cut change | Before U22 | Fix |
| --- | --- | --- |
| S00 sting → drive at 90 | Sting cut before its two-second render ended; six-frame overlap, off-beat drive entry | Sting releases; drive starts at sample zero on its downbeat |
| S00 → S01 drive → game | Drive note cut; game tune overlapped for six frames | Bed releases in its last bar; game starts with its picture |
| S01 → S01b game → drive | Game tune overlapped drive; drive resumed 16.2 s into its old clock, mid-phrase | Game releases; drive restarts at its first downbeat |
| S01b → C1 drive → sting | Full-level drive under different sting, a level jump | Drive releases before card; sting replaces it |
| C1 frame 20 and sting end at 100 → drive | Drive fell 14 dB, then faded in and out over 30/25 frames; sting overlapped it | One continuous drive clock returns smoothly after sting |
| C1 → S02 drive → calm | Six-frame overlap at 136.7 versus 68.35 BPM; 15-frame incoming fade | Drive releases before cut; calm begins on downbeat |
| S02 → C2 calm → sting | Full-level bed and sting together | Sting replaces bed after bar release |
| C2 frame 20 and sting end at 100 → calm | Abrupt 14 dB bed reduction and short gain ramps | Calm resumes on its clock after sting |
| C2 → S03 calm → drive | Six-frame overlap at 68.35 versus 136.7 BPM | Separate phrase release and first downbeat |
| S03 → C3 drive → sting | Full-level bed plus sting | Sting replaces bed |
| C3 frame 20 and sting end at 100 → drive | Bed gain jump and short fade | Drive resumes on its clock |
| C3 → S04 drive → basic | Six-frame overlap at different tempi | Separate phrase release and first downbeat |
| S04 → S05 basic → calm | Six-frame overlap at different tempi | Separate phrase release and first downbeat |
| S05 → S06 calm → basic | Basic resumed at 46 s, mid-note, under six-frame overlap | Basic restarts on its downbeat after calm release |
| S06 → C4 basic → sting | Full-level bed plus sting | Sting replaces bed |
| C4 frame 20 and sting end at 100 → basic | Bed gain jump and short fade | Basic resumes on its clock |
| C4 → S10 basic → tour | Six-frame overlap at different tempi | Separate phrase release and first downbeat |
| S10 at 70 s | The 70 s tour WAV wrapped to sample zero mid-song, an unmusical discontinuity | A longer render removes this loop; out-of-range beds now fail loudly |
| S10 → C5 tour → sting | Full-level bed plus sting; tour was already looping | Sting replaces continuous tour |
| C5 frame 20 and sting end at 100 → tour | Bed gain jump and short fade | Tour resumes on its clock |
| C5 → S07 tour → game | Six-frame overlap of unrelated tunes | Tour releases before picture-locked game starts |
| S07 frames 150, 530 | Different recorded game clips crossed for six frames; notes could double | Each prior clip releases, then the picture-locked clip begins |
| S07 → S08 game → calm | Game tune crossed the calm bed | Game releases, calm restarts on a downbeat |
| S08 frames 120, 620, 950 | Bed/game/paused bed/game changes had six-frame overlaps and short ramps | Each recorded take stays picture-locked; paused bed plays alone and ramps smoothly |
| S08 → C6 debug → calm/sting | Debug recording met both calm and sting at once | Debug releases; sting plays alone, then calm returns |
| C6 frame 20 and sting end at 100 → calm | Bed gain jump and short fade | Calm returns smoothly on its clock |
| C6 → S09a calm → calm | The same bed restarted at zero and jumped from -14 to -1 dB | Continuous bed with a smooth gain ramp |
| S09a → S09b calm → SID v1 | Calm overlapped recorded SID music | Calm releases before picture-locked SID starts |
| S09b frame 525 SID v1 → v2 lead | Two recorded song versions overlapped; short linear fade | First version releases before the second starts with its picture |
| S09b → S09c v2 lead → v1 | The song jumped to an earlier version with six-frame overlap | First take releases before the next excerpt starts |
| S09c frame 450 v1 → v2 | Two versions overlapped; a calm bed also played under both | Non-overlapping recorded takes; no bed under either |
| S09c frame 900 v2 → roundtrip | Roundtrip tune began early over calm, while the picture had not switched | Solo calm bridge after the v2 excerpt |
| S09c frame 1024 → roundtrip | Same roundtrip excerpt restarted after 2.48 s; calm still under it | Roundtrip starts once, with the picture, without a bed |
| S09c → S11 roundtrip → drive | Recorded tune crossed the end-card bed | Roundtrip releases; drive starts on its first downbeat |
| S11 end | Short manual fade plus a 1.5 s final fade | Smooth final ramp to zero |

| Short cut change | Before U22 | Fix |
| --- | --- | --- |
| S00 → S01 neon_run → game | Six-frame overlap; drive bed note cut | Bed bar release; game starts with picture |
| S01 → S03 game → neon_run | Game crossed drive; drive resumed 9.4 s into the old tune, mid-note | Game releases; drive restarts at its downbeat |
| S03 → S04 neon_run → neon_run | Already continuous | Same clock, no dip or restart |
| S04 → S06 neon_run → neon_run | Already continuous | Same clock, no dip or restart |
| S06 → S07 neon_run → game | Six-frame overlap of unrelated tunes | Bed releases before game starts |
| S07 → S09 game → MIDI | Two tunes crossed at the picture cut | Game releases; 104 BPM MIDI remains synced |
| S09 → S11 MIDI → neon_run | MIDI crossed drive; drive resumed 53.4 s into its old clock | MIDI releases; drive restarts on first downbeat |
| S11 end | Manual fade plus final fade | Smooth final ramp to zero |

The card sting WAV is 2.000 s with a -25.1 dBFS final-second RMS, so cutting it at 1.8 s or layering it over a bed
was audible. The old 70 s drive file's last-to-first sample difference was 1612 16-bit units; looping it at an
arbitrary timestamp could click. The mixer no longer loops beds. Gain and mute envelopes use smooth curves, and the
final loudness pass uses constant gain with an oversampled true-peak limiter so it does not pump a quiet release.

Measured against the 19450-frame full timeline and 2990-frame Short timeline: both PCM mixes are -14.2 LUFS and
-3.5 dBTP. A 256 kb/s AAC encode, matching the final video audio settings, remains -14.2 LUFS and peaks at -2.1
dBTP (full) and -2.4 dBTP (Short). Neither AAC file has a -50 dBFS silence of 0.4 s or longer. At the actual
source-change and sting boundaries, the largest adjacent-sample difference is 0.000164 (-75.7 dBFS) full and
0.000150 (-76.5 dBFS) Short. No picture frames, captions or layouts were edited for this pass.
The normal `--from derive --to mix` build also completed both cuts with linear loudness normalisation.

## Round 3: design system, toolbox map and architecture zoom (U20, U23)

The user asked for a rebuild of the visual layer with a free palette ("the C64 colours do not matter"); recorded
C64 pictures keep the recorded palette. Departures from DESIGN.md, ROUND2.md section 8 and R1.md:

- **Palette.** Structural widgets no longer use the recorded VICE palette. `web/style.css` defines a curated
  `--ui-0` ... `--ui-15` palette whose indices keep the meaning of the C64 colour numbers (7 warm yellow, 3 cyan, 14
  light blue ...), plus surface tokens (`--panel-2`, `--line`, `--sheen`, `--shadow`, radii). Components that named
  `--c64-N` for frames, beams, scopes and labels now name `--ui-N`. `--c64-N` remains for recorded pictures only.
  The architecture export takes every token of the first `:root` block.
- **Surfaces.** Panels, chips, steps, scope lanes, tiles, cards, captions and the architecture nodes use one tinted
  glass surface with a hairline, a soft shadow and 12-18 px radii instead of 2-3 px solid frames with square corners.
  Lane colour appears as a hairline, glow or accent bar.
- **One icon set.** `web/lib/icons.js` replaces the 16 x 16 pixel icons of the toolbox and of the architecture
  diagram (user and targets) with line icons on a 24-unit grid, 1.75-unit stroke and one soft key shape, one icon per
  tool of the recorded tools/list and per device.
- **Tool groups.** `TOOL_GROUPS` in `web/lib/architecture-model.js` orders the S02 tool grid by the groups of the S10
  tour, with one icon per tool; S10 uses the same icons in map and card. The groups carry no hue (see colour semantics).
- **Toolbox map (S10).** Redrawn from a blank sheet: one five-column grid, two tile rows above the beam and two below,
  no plates and no branch lines. A zone is marked by its label and a hairline parallel to the beam. A zone with an
  odd number of tools gives its first tool a tall tile with a recorded picture (c64_program screen, c64_sound voices,
  the recorded c64_rag query); other tiles show icon and name only, and the recorded pictures appear in the card.
  The camera zooms each zone to fit, capped at 1.6x, instead of the scale of the largest zone.
- **Holds (U20).** The overview rests 100 frames between zones (new `TOUR.rest`) and 250 frames at the end; the entry
  overview keeps 300 frames. At the planned 1.5 pace of S10 these become 3 s, 7.5 s and about 6 s at rest. S10 grows
  from 4350 to 4750 frames.
- **Architecture zoom (S02).** The layers enter one at a time, 24 frames apart, and the request passes them after the
  last one (`TIMES.layerEvery`, `inner` 670 -> 735); the tool grid is at rest for about 240 frames (6 s at a 1.5 pace).
  S02 grows from 1700 to 1740 frames; captions and later TIMES move by 40 frames.
- **Colour semantics (user verdict on the first preview).** Colour separates meaning only; rainbow beams, stripes,
  chapter accents and tool-group hues are removed. Each colour means exactly one thing in both cuts:

  | Colour | Token | Means | Examples |
  | --- | --- | --- | --- |
  | White and neutral greys | `--text`, `--muted`, `--line`, `--ui-15`, `--ui-12` (and every other `--ui-*` index) | Structure, text, decoration without a meaning | Panels, tiles, layers, the beam, indicator, chapter cards, icons, tool groups |
  | Warm yellow | `--agent` = `--rpc` = `--ui-7` | You, your AI agent and the request it sends | Agent node and window, JSON-RPC panels, the request chip and pulse, the chosen tool |
  | Light blue | `--ui-14` | c64bridge itself | The c64bridge node, box and name |
  | Teal | `--bm` = `--ui-3` | The C64 side: devices, links to them and the results they return | VICE and the Ultimates, binary monitor, REST and stream lanes, result tokens and pulses |
  | Green | `--ok` = `--ui-13` | Success only | Answered agent, verified result, saved or running state |
  | Red | `--err` = `--ui-10`, `--ui-2` | Error only | Error responses, syntax error, `stopped` tag |

  Three hues plus success and error; a frame rarely shows more than two of the hues. The five tool groups are told
  apart by position, headings and spacing, not by hue.
- **Check 1.** The full cut is now 19450 frames (was 19010); `EXPECTED.full.frames` and its test follow.
