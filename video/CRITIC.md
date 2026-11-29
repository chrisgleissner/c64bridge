# Critic review: c64bridge showcase 1.5.1 (6:20) and Short (0:60)

I reviewed both videos from 1 fps contact sheets, full-size stills and ffmpeg loudness
measurements (EBU R128). I cannot listen to the audio or watch the videos in real time.
Motion, timing feel, music quality and voice are therefore judged only from frames and levels.

## Scores (showcase / Short)

| Category | Showcase | Short |
| --- | --- | --- |
| Hook | 6 | 5 |
| Clarity | 7 | 6 |
| Pacing | 5 | 6 |
| Information | 8 | 6 |
| Visual quality | 7 | 5 |
| Audio (measurable only) | 5 | 8 |
| Call to action | 7 | 7 |

**Verdict: FAIL against the "best retro video of 2026" bar.** The craft is solid. The six
chapter cards, the persistent section indicator, the architecture diagram, the protocol trace
at 2:10 and the round trip through GoatTracker are prize-level material. What blocks the prize:
every demo runs in VICE and no real hardware appears; the SID playback, the payoff of the music
chapter, is about 12 LU quieter than the rest of the film; and there are long stretches with
nothing moving. The Short opens on a static title and its layout sits off-centre.

Measured: showcase -14.1 LUFS integrated, peak -1.3 dBFS, LRA 11.9 LU. Short -14.0 LUFS,
peak -2.0 dBFS, short-term level steady between -13 and -16 LUFS.

## Defects, most severe first

1. **No real hardware anywhere (showcase 0:24, 0:56, 2:20, 6:09; Short 0:54).** The C64U,
   U64 and a C64 with U2+ appear only as icons and diagram boxes. The end card even says
   "Scripted demo in VICE". A viewer has no proof that the hardware support works, and that
   is the owner's core requirement. Fix: add an 8-12 s beat to chapter 1, after 1:02: the same
   greeting on a C64U/U64 (a `c64_stream` capture or a camera shot of the TV) and on a real C64
   with a U2+, each labelled. Reuse 2 s of it in the Short. Fixer: **sonnet**.
2. **The SID payoff is too quiet (5:26-5:31, 5:45-6:02).** Short-term loudness falls to -24
   to -27 LUFS, against -12 to -14 LUFS in the rest of the film. The viewer hears the film
   drop away exactly when "the C64's SID chip plays it". Fix: bring the SID stems up to about
   -14 LUFS short-term and duck the music bed by at least 10 dB under them. Apply the same to
   the format map and round trip (-22 LUFS). Fixer: **sol**.
3. **Static stretches (4:34-4:44, 1:39-1:45, 0:13-0:17, 0:18-0:19).** At 4:34-4:44 the game
   sits dimmed and frozen behind a prompt box for 10 s, and every frame is identical. At
   1:39-1:45 the same thing happens for 6 s. At 0:18 the screen shows only the beam line.
   Fix: hold each prompt for at most 2.5 s and keep the game running at full brightness behind
   it. Start the chapter list as the beam arrives. Fixer: **sol**.
4. **The Short opens on a 4 s static title (Short 0:00-0:04).** Viewers decide whether to
   swipe within the first second. Fix: open at 0:00 on the game with the logo as an overlay,
   and show the title for at most 1.5 s. Fixer: **sol**.
5. **The Short layout is off-centre and leaves space unused (whole Short).** Captions, panels
   and the end-card box are centred about 65 px left of the frame centre (end card x 60-880
   of 1080). The lower third is empty in most frames. Fix: centre every element on x=540,
   scale panels and captions up by about 20 %, and move the caption into the empty lower
   third. Fixer: **sol**.
6. **Contradictory panel (2:20-2:24).** The right header changes to "Ultimate hardware ·
   REST", but the middle column still shows binary monitor TCP frames and the screen is still
   VICE. A developer sees REST claimed over monitor traffic. Fix: show 3-4 HTTP request lines
   (method and path) in the middle column for this caption, or keep the VICE header and add a
   small REST inset. Fixer: **sol**.
7. **The C64 screen is dimmed for most of each beat (1:40-1:48, 2:26-2:36; Short 0:17-0:37).**
   The main subject sits at about 40 % brightness and brightens only for about 1 s. The eye
   is pulled to a small side panel. Fix: raise the minimum dim level to about 75 %, and dim only
   while a panel overlaps the screen. Fixer: **luna** (dim opacity constant).
8. **The toolbox is monotonous (2:53-4:13).** It has 17 beats of almost identical shape, about
   4 s each. The operation chips can be read only when paused, so a non-technical viewer stops
   following around 3:30. Fix: give 3-4 tools a 1-2 s live clip (joystick moving the ship, a
   sprite being drawn, a disk directory listing). Merge drive, printer, config and vice into
   one 5 s beat. Fixer: **sonnet**.
9. **The intro takes 30 s before chapter 1 (0:00-0:30).** It runs: 5 s title, 7 s game,
   5 s "here is how", 6 s chapter list, 6 s hardware row. Fix: 3 s title, then show the chapter
   list and the hardware row together in one 5 s beat. Fixer: **sol**.
10. **The format map is overwhelming (5:42-6:02).** It shows 25 format boxes, a three-entry
    legend, experimental and approximate tags, and a losses panel in small text, all within
    20 s. Fix: light up only MIDI, GoatTracker, SID and WAV at first and dim the rest. Move the
    losses panel to the GoatTracker round trip. Fixer: **sonnet**.
11. **Gameplay jump cut (4:28 to 4:29).** The score jumps from 850 to 6600 and the boss
    appears without a transition. Fix: add a short white flash or a 6-frame crossfade. Fixer:
    **sol**.
12. **The tool counter lags its caption (1:28-1:29).** The panel shows "14 tools · 58
    resources · 9 prompts" while the caption says 17 tools. Fix: finish the count-up before
    caption 14 starts. Fixer: **luna** (timing constant).
13. **The end card repeats itself (6:09-6:20).** "Open source, GPL-2.0" and "Free, open
    source." both appear, and the beam line cuts through the card between the URL and the
    command. Fix: shorten the footnote to "Scripted demo in VICE. Rebuilding scores from SID
    files is experimental." Fade the beam out once the card is in place. Fixer: **luna**.
14. **Grammar (Short 0:49-0:52).** "Drum voice: 1 hits dropped" should read "Drum voice:
    1 hit dropped". Fixer: **luna**.
15. **Short music beat is abstract (Short 0:43-0:52).** It shows three waveforms and the text
    "Play a MIDI song on the C64", with no score and no C64 screen. Fix: show 1.5 s of SIDWave
    text that turns into the waveforms. Fixer: **sonnet**.

## What works and must stay

- Chapter cards with number, title, subtitle and live preview, plus the top section indicator,
  which reads clearly at 1080p.
- The architecture build at 0:35-1:08, which zooms into the server internals.
- The trace at 2:10-2:19 ("1 tool call became 19 monitor commands"), which gives developers
  depth on a rewatch.
- The fix loop for the typo; the stop point by name and resume; the tri to saw change; the
  GoatTracker round trip.
- Captions are short and plain. The CTA is low key. No caption claims that an agent wrote the game.

## Round 2

I re-judged the rebuilt videos from the r3 contact sheets and new ffmpeg loudness measurements.
I still cannot listen or watch in real time. Integrated loudness: showcase -14.0 LUFS (peak
-1.5 dBFS), Short -14.0 LUFS (peak -2.3 dBFS).

Fixes confirmed in the frames or levels:
- K2: the SID playback (5:26-5:41) now measures -13 to -15 LUFS, and the format map -14 LUFS.
- K3: at 4:34-4:44 the game now runs behind the prompt.
- K6: 2:21 now shows an "Ultimate REST example" panel with illustrative routes.
- K10: the format map lights four formats first.
- K12: the counter reads 17 in time.
- K13: the end-card footnote is shorter.
- K14: the Short now reads "1 hit dropped".
- K15: the Short shows SIDWave text before the waveforms (0:43).

| Category | Showcase | Short |
| --- | --- | --- |
| Hook | 6 | 5 |
| Clarity | 8 | 7 |
| Pacing | 6 | 6 |
| Information | 8 | 6 |
| Visual quality | 7 | 6 |
| Audio (measurable only) | 7 | 8 |
| Call to action | 7 | 7 |

**Verdict: FAIL, but close.** I judged only what this production can change. Two blockers remain:
a 26 s passage that is close to silent (defect 1) and a run of 18 s of static icons (defect 3).
Fixing defects 1-3 would make this a PASS on what the production controls.

Separate from the verdict: K1, real hardware footage, is still open. Without it the claim of
support for the C64 Ultimate, Ultimate 64 and Ultimate II+ rests on icons only. The owner has to
add that footage.

Remaining defects, ordered by value per effort:

1. **Near-silent explanation (5:00-5:26).** Momentary loudness stays at -23 to -33 LUFS for
   26 s, between the chapter card (-12) and the SID playback (-14). A viewer hears the audio drop
   out. Fix: raise the music bed during the SIDWave walkthrough to about -17 LUFS short-term, and
   duck it only when the SID plays. Fixer: **luna** if the bed gain is a constant, otherwise **sol**.
2. **Paused beat is nearly silent (4:47-4:51).** It measures -26 to -30 LUFS. The silence suits a
   freeze, but at this length it sounds like a dropout. Fix: keep a low pad under it at about
   -20 LUFS. Fixer: **luna**.
3. **Static icon run in the toolbox (3:42-4:01).** c64_drive, c64_printer, c64_stream, c64_config
   and c64_vice each show only a large static icon for about 4 s. Fix: show a live picture where
   a recording exists (the directory listing that is already in c64_disk, the printer output, a
   stream frame). Otherwise cut these five beats to 3 s each. Fixer: **sonnet** for the pictures,
   **luna** for the durations.
4. **Short C64 screen still dimmed (Short 0:17-0:21, 0:23-0:27, 0:29-0:36).** The C64 pane is at
   about 40 % brightness, while the showcase now uses 0.6. Fix: apply the same 0.6 dim level in
   the Short. Fixer: **luna**.
5. **Empty frames in the intro (0:18, 0:28-0:29, 0:34-0:35).** Each shows about 1 s of only the
   beam line on black. Fix: start the chapter list as the beam arrives, and overlap the
   hardware-row exit with the 01 card entry. Fixer: **sol**.
6. **Short opening is still static (Short 0:00-0:03).** The owner requires the title first. Within
   that rule, hold the title for 2 s and start the game footage behind the fading title, without
   a cut to black. Fixer: **sol**.
7. **Short transition frames (Short 0:09, 0:53).** 0:09 shows a half-faded caption that is cut
   off, and 0:53 is almost black. Fix: shorten the crossfades to 8 frames, and fade the end card
   in over the game instead of after it. Fixer: **sol**.
