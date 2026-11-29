# Round 2: viewer feedback on the build at 39813f17 (current, highest priority)

"I appreciate how you tried to make it simpler. But as a result, now it feels a bit too rushed. Some parts of the
video seem unmotivated and appear too suddenly. Also, I really liked how you explained before how the flow from the
LLM via the MCP server to VICE or the C64U worked. All of that was removed and as a result, the right-hand side
section is now mostly empty. I want that back, and I want the video to be longer. The YouTube Shorts can be snappy
and high level, but the full video should be informative and never feel rushed or glossing over stuff. It should
however also not be tedious to watch. I want the happy middle ground: easy to understand for a not very technical
person and easy to follow on the screen, but also showing more technical information for those willing to look for it
and rewatch."

- **U8 Flow back.** The full cut explains again how a request travels: LLM / agent, MCP server (c64bridge), then VICE
  (binary monitor) or C64 Ultimate (REST), and back. Restore and improve what the build at 4a9bfca3 showed. The
  recordings are from VICE; claims about hardware must stay true. The right-hand side carries useful content wherever
  the C64 picture does not need the whole frame.
- **U9 Longer, motivated, never rushed.** Full cut about 3:30 to 4:30, hard limit 5:00. Every section is announced and
  linked to the one before (why we look at this now). Nothing appears abruptly: panels and pictures arrive with
  transitions and stay long enough. No stretch is tedious: no long silence, no long frozen or text-only passage, no
  late call to action (findings 1 and 2 stay fixed).
- **U10 Two layers.** Primary layer: plain language and one clear focus, enough for a not very technical person.
  Secondary layer: real technical detail (requests, protocol frames, memory, registers), visible but subdued, in a
  stable place, never competing with the focus and not needed to follow the story. This relaxes U2 and U3 for the full
  cut: secondary panels are allowed and are not subject to the reading-time rule.
- **U11 Credit c64bridge.** "When you lead with 'an AI agent wrote this game', it needs to be clear that it did it
  with the help of c64bridge." Every statement that an AI agent wrote, fixed or composed something (captions, title
  screen, thumbnail, YouTube titles and alternatives, descriptions, both cuts) says in the same line or sentence that
  it used c64bridge, for example "An AI agent wrote this C64 game with c64bridge". The claim stays backed by
  `claims.yaml` and true.
- **U12 Clear structure and high production value.** "The transition from the BASIC section to the game section and
  then to the SID section is too unclear. There need to be better title screens and a very clear structure of the
  video, ideally showing in which section we are. Base this on your vast experience making engaging YouTube videos.
  I want this video to compete with some of the best retro videos of 2026 in terms of production value." Required:
  a small number of named chapters (matching the YouTube chapters); a designed full-screen chapter card for each,
  with number, title and one line on why it matters; a persistent, unobtrusive section indicator that shows all
  chapters, the current one and progress; an overview of the chapters near the start; deliberate transitions and
  music changes at every chapter boundary; a consistent art direction (typography, C64 palette, motion, sound cues)
  and an end screen. Polish serves clarity: no effect that competes with the focus.
- **U13 SIDWave explained.** "It needs to be much better explained how the LLM composes a song using SIDWave, our own
  language, and that this song representation can be converted back and forth to other formats." The music chapter
  shows step by step: the request in plain words, the SIDWave text the agent writes (readable excerpts with the parts
  explained: instruments, patterns, order and effects as they really exist in the language), compile, play on the SID,
  edit and replay; then a conversion diagram with SIDWave in the middle, showing which formats go in, which come out,
  and where a conversion is lossy, approximate or experimental. Format lists come from the real tool output
  (`c64_sound` `formats`), not from memory.
- **U14 Tool tour with zoom.** "The tools that C64Bridge offers need much more explanation and ideally some kind of
  zoom feature that shows the overall tooling set with nice images and then zooms into them to explain them all." A
  dedicated chapter shows one overview map of all c64bridge tools, grouped, each with its own designed picture or
  icon (from real C64 pictures where possible), then moves a camera into every tool or group in turn, explains in
  plain words what the user can do with it (with its main operations as secondary detail), and zooms back out. Every
  tool the server lists is covered; names and operations come from the real `tools/list`, not from memory.
- Length: U13 and U14 raise the full cut to about 4:30-6:00, hard limit 6:30. This replaces the limit in U9.
- **U15 Landing page.** "The YouTube video shall point there": end cards of both cuts and both YouTube descriptions
  send viewers to `https://chrisgleissner.github.io/c64bridge` as the first link.
- **U16 All targets visible.** "It needs to be much clearer that c64bridge talks to VICE, a C64U, a U64, or a real
  C64 via the Ultimate II cartridge. This is currently not sufficiently shown." Show all four prominently, each with
  its own picture and name: VICE emulator (free, no hardware needed), C64 Ultimate, Ultimate 64, and a real C64 with
  an Ultimate II+ / II+L cartridge. Make it a highlight of the flow explanation, repeat it on the title or overview
  and the end card, and include it in the Short and the YouTube descriptions. Stay true: the U2 family supports a
  subset of the operations (AGENTS.md, README.md), and the recordings are from VICE.
- **U17 A sales pitch that does not rub it in.** "Keep in mind, this is very much a sales pitch, showcasing the
  breadth of features of this MCP server, but without rubbing it in." The video persuades by showing: the viewer sees
  the breadth through things being done and their results, grouped so that it is easy to take in. No hype words,
  superlatives, repeated boasting or feature lists read at the viewer.
- **U18 Animated architecture diagram.** "Ideally I also want some kind of fancy and visually stunning system
  architecture diagram that shows where C64 Bridge sits exactly between user and device, ideally with animations."
  A signature animated diagram: user, AI agent with its LLM, c64bridge (the MCP server), the transports (VICE binary
  monitor; Ultimate REST API and, where used, its streams), and the four targets of U16. A request travels along it
  and results (screen picture, memory, sound) travel back, step by step with a plain-language label per step, and the
  camera zooms into c64bridge to show what happens inside. Every box and connection must match the real
  architecture (check the source and AGENTS.md). Reuse it as the recurring signature visual and on the landing page.
- **U19 Developers and tinkerers.** "Make it highly appealing to developers, or in general tinkerers and people who
  are fascinated by technology." Within the two layers of U10: show how things work for real (real requests,
  protocol bytes, assembly, memory, registers, raster, SID), offer moments of technical delight and the open-source,
  hackable nature of the project, while the primary layer stays understandable for a less technical viewer.
- **P1 answered.** The user does not know for sure that the agent used c64bridge to write Pulse Guard. Do not state or
  imply it anywhere (video, thumbnail, descriptions, landing page, README). Use the [P1] fallback lines of ROUND2.md:
  c64bridge is credited only with what the recordings show (running, steering and debugging the game). Leave README
  line 151 unchanged. This limits U11 to claims that are proven.
- The Short stays snappy and high level, at most 60 s. U1, U4, U6 and U7 stay in force.

# Round 3: viewer feedback on the build at a044ab47 (current, highest priority)

"You show an overview of tools occasionally in the video, but it is shown just for a fraction of a second. This needs
to be shown for much longer. In general, pay great attention to the average reading speed of a person. Additionally,
some of the song transitions are very unclean and amateurish. Also, the toolbox overview from 02:50 onwards needs
better color coding and better icons. The whole map there (Run, Look Inside, Sound etc.) looks very amateurish and
messy. I want it to look extremely stylish. However, overall it is good; it just needs polishing."

Polish only: keep story, chapters and scenes.

- **U20 Overviews held.** Every overview of tools (the toolbox map zoomed out, at entry, between zones and at the end;
  the tool grid inside the architecture zoom; any other all-tools picture) stays at rest long enough to read: at least
  6 s for a full overview, at least 3 s for an overview seen again between zones.
- **U21 Reading speed.** Throughout both cuts, anything meant to be read stays at rest for at least
  `2 s + words / 2.0` (never under 3 s), counted for what a viewer actually reads, including labels of diagrams, maps
  and cards. The build check enforces it, including diagram and map states.
- **U22 Clean music.** Every change of music is musical: on a beat or bar, equal-power crossfades or a clean ending of
  the phrase, no cut-off notes, clicks, level jumps, overlapping keys or tempos, and no abrupt stop.
  Added: "Pay great attention to different songs not playing in an overlapping manner. You have this around 05:50."
  Two tunes are never audible at the same time anywhere: while any recorded song, SID playback or game sound plays,
  every music bed is silent (not merely ducked).
  Added: "Pay very precise attention to the sound. Sound transitions are messy, especially around title screens and
  chapter transitions." Every title screen, chapter card and scene boundary gets one deliberately designed musical
  transition (outgoing phrase ends, sting or fill, new bed enters on its downbeat) and is verified by measurement.
- **U23 Stylish toolbox.** A redesign of the toolbox map to a very high design standard: one clear grid with generous
  space, a consistent colour per group that carries into zoom and info card, a purpose-drawn icon set in one style
  (same stroke, grid and optical size), strong typography, calm motion. No clutter, no overlapping plates or lines.
- **U24 Crafted retro, not amateur.** "The same amateurish design applies to the map at 00:39. There is a general
  feeling of not retro, but rather amateur." One crafted retro design system across diagram, maps, cards, panels,
  indicator and end screen: few colours per picture from the C64 palette, strict grid, consistent type scale and one
  icon set, authentic C64 character, no generic dashboard styling.
  Newer, overriding the palette and retro wording above: "This applies to the general style of frames, boxes and other
  structural widgets. This all needs a rework to look smart, polished, with great colours. Don't worry about using the
  C64 colours. What matters is that the video looks stunning." Free palette and art direction for every widget in both
  cuts; recorded C64 pictures keep their own colours.
  Final word on design, overriding all earlier retro-style wording: "I want it to look super smart, sophisticated,
  with excellent knowledge of the impact of colours and of how to design pleasing modern shapes. I do not want it to
  look like a child did it in the 1980s, which is the current look." Modern, sophisticated motion design; only the
  recorded C64 pictures are retro. This was a major defect, not a minor one.
  Added after the first preview: "Clearly an improvement, but still too confusing. The rainbow colours in particular
  are 'cute' but look highly unprofessional. Colours have meaning. Colours need to be used to separate semantically
  different parts on the screen, not just to add some C64 vibe." Semantic colour only, few hues, no rainbow
  decoration, clearer hierarchy.
- **U25 Slower, never boring.** "Some very complex screens, e.g. the ones showing what happens in the MCP server, and
  similar hugely complex animations also need to be shown for longer so the user can clearly understand them. The user
  should never feel rushed, but also never bored. Right now the whole thing seems at least 30% too fast, for some
  complex screens even 50% too fast." The full cut gets about 1.3 times the time, complex scenes 1.5 times. The Short
  stays snappy.
- **U26 Prompts match the picture.** "The example prompt around 00:13 should not say 'Print a greeting on the C64 and
  check it'. Clearly the prompt was about playing the game, since that is what we see on screen." Every example prompt
  in both cuts describes what is visible with it.
- Length: the full cut may grow to at most 9:30 (this replaces earlier limits).

# Review V: full-quality build at 4a9bfca3

Reviewed `out/c64bridge-showcase-1.5.1.mp4` (3:42, 1920x1080, 50 fps) and `out/c64bridge-short-1.5.1.mp4`
(0:48, 1080x1920) from the QA sheets, 40 extracted stills and ffmpeg audio measurements. Timestamps refer to the
full cut unless marked "Short".

Audio measurements: both cuts are -14.0 LUFS integrated with true peak -1.1 dBFS (full) and -1.3 dBFS (Short), so
the loudness target is met. The Short has no silence longer than 1 s. The full cut has one, described in finding 1.

Truthfulness: every caption seen has an entry in `claims.yaml`. Nothing contradicts D 20-50 or S 428-453. No
caption says that an LLM chose the calls, and no caption describes how hardware sounds. The provenance footer is
visible on every still.

What works: the first 3 s of both cuts show moving gameplay with a clear claim. The install command is on screen
at 0:17-0:23 and on the end card. The split view at 1:16-1:52 (agent, JSON-RPC, binary monitor, VICE) explains how
a call travels without needing sound. C64 pixels are sharp in every still checked.

## User feedback (blocking, higher priority than DESIGN.md and SCRIPT.md)

"The video is generally good but it is also quite overwhelming and too fast in parts. Please time it better and
ensure an average reader can easily follow. You may also need to make the flow a bit clearer - it is right now rather
overwhelming to figure out where on the screen to look. I want the video to be exciting, not overwhelming."

This applies to both cuts and to every scene. Required result:

- **U1 Reading time.** Every caption and every text the viewer is meant to read stays fully visible and unchanged for
  at least `1.5 s + words / 2.5`, and never less than 2.5 s. For code, JSON and hex, count only the highlighted
  lines. Enforce the caption rule with an automated check in the build checks, with a broken-input test.
  Status: Fixed. Captions and panel texts meet the formula; new check 15 (`lib/reading.mjs`) enforces it, and `test/reading.test.mjs` shows it failing on a caption one frame too short and on a panel that is replaced or dimmed too early.
- **U2 One focus.** At every moment exactly one element is the focus. It is large and at full brightness; other
  panels are dimmed strongly (about 35 %) or absent. At most two content panels are visible besides the caption.
  New things appear one after another, not together: caption, then at least 0.5 s later the content it refers to.
  Only one element moves or types at a time (the running C64 picture counts when it is the focus).
  Status: Fixed. The latest picture or panel has the focus; the other is drawn at 35 % and stands still. At most the picture and one panel are on screen, and panel content follows its caption by at least 0.5 s.
- **U3 Less on screen.** Cut dense text to what the caption refers to. Remove panels, labels and boxes that carry no
  message. Highlight at most three lines in any code, JSON or hex panel.
  Status: Fixed. JSON packets, hex rows, station names, counters, game variables, register and disassembly panels, tool chips and the footer are removed. At most two lines are highlighted.
- **U4 Clear flow.** Keep the caption and the C64 picture in stable positions across scenes, guide the eye with the
  highlight, mark each new section with a short title, and leave a brief pause (about 0.5 s) between scenes.
  Status: Fixed. One caption position per cut, the C64 picture in one place per layout, a section title per scene, and a fade between scenes.
- **U5 Still exciting.** Keep the strong opening, the moving C64 pictures and the music. Gain the reading time first
  by cutting content, then by lengthening. The full cut stays at or below 4:15, the Short at or below 60 s; update
  the duration expectations in the checks to match.
  Status: Fixed. Full 2:15 (6730 frames), Short 59.8 s (2990 frames). The boss fight, game clips and music remain.

Added later: "We need a better intro screen. It is strange that the video starts with a game, not with a title screen of
c64bridge itself."

- **U6 Title screen first.** Both cuts open with a c64bridge title screen: the product name large, one short line that
  says what it is (wording backed by `claims.yaml`), music already playing, a lively but calm animation in the visual
  style of the video. It follows U1 for reading time (about 4 s in the full cut, about 3 s in the Short) and then
  leads clearly into the gameplay opening. Nothing else competes with the name. Update the first-frame check, the
  chapters, captions and durations to match.
  Status: Fixed. Both cuts open with a title screen (name, one line, moving colour stripes, music); full 5.2 s, Short 4.0 s so that the line meets U1. Check 4 and the chapters are updated.

Added later: "Don't state obvious or needless things, such as whether a title screen is actually a C64 program.
Nobody cares. Keep it focused on what someone wants to know who does not know much about MCP servers, or who is keen
to use AI to help them create exciting programs or songs on the C64."

- **U7 Only what the viewer cares about.** Audience: a newcomer to MCP who wants to use AI to make C64 programs and
  music. Go through every caption, label, box, footer and title in both cuts and in the YouTube descriptions. Keep a
  text only if it tells this viewer what they can do, how to start, or what is happening in plain words. Remove
  production notes and self-description (how the video or its pictures were made, whether a screen is a real C64
  program, test and verification caveats) and obvious statements. Explain a technical term in plain words or drop it.
  Limits that D or S require to be visible move to one short end-card line or to the description; claims stay true.
  Status: Fixed. Captions and panels are in plain words; the under-the-hood scene, the hardware and limits scene and the persistent footer are removed. The disclosure is one end-card line plus a paragraph in the descriptions; the SID reconstruction limit is in the full description. YouTube text is rewritten. The install command and the label "example prompt" (D rule 2) stay.

## Findings

Fix all findings, including the minor ones.

1. **blocking**, 2:28.7-2:42.0. The audio is digital silence (RMS -inf) for 13.3 s, and the C64 pane is frozen
   on the stopped picture for the same time. A viewer hears nothing and sees a still game, and will assume the
   audio failed or the video stalled. The silence is scripted (mark `stopped`), but it takes 6 % of the running
   time. Fix: keep a quiet bed under the stopped state (for example `neon_run` at about -30 LUFS, or the held last
   SID note faded out over 1 s). Also shorten the stopped stretch to at most 6 s: "Read the code and the RAM at
   that moment" needs about 3 s, not 6.4 s.

    Status: Fixed. The stopped stretch is 6 s and the music bed plays during it (about -33 dBFS RMS); neither cut has a silence.

2. **blocking**, 3:02-3:42. The last 40 s show no C64 action. S09 shows one caption for 13.6 s
   (3:02.2-3:15.8) over a waveform. S10 (3:20-3:30) is three text boxes on an empty black screen. The call to
   action arrives at 3:30, after this stretch, when many viewers have already left. Fix: cut S09 to about 7 s and
   S10 to about 4 s with one box ("Not shown here: Ultimate hardware. The README lists what was tested."). This
   brings the end card forward to about 3:20.

    Status: Fixed. The SIDWave part is about 6 s, the hardware and limits scene is removed (U7), and the end card starts at 2:02.

3. **minor**, 3:24-3:30. "Hardware playback was checked by reading memory. Nobody listened to it." confuses a
   newcomer: nothing in the video is about hardware playback, so the line reads as an unprompted admission of a
   defect. D rule 3 forbids contradicting this limit but does not require the video to state it. Fix: drop the
   box together with finding 2, or keep it only in the YouTube description.

    Status: Fixed. The statement is removed.

4. **minor**, 1:57.4-2:03.2. "Five songs and nine sound effects, all in one SIDWave text file." uses "SIDWave"
   about 65 s before 3:02, where the video explains what SIDWave is. Fix: write "all in one text file" here, or
   move the definition forward.

    Status: Fixed. The video says "write songs as text" and does not use the name SIDWave.

5. **minor**, 1:16-1:52. The audio is 6-8 dB quieter than the rest of the video (RMS per 2 s block -21 to -29 dB,
   against -14 to -18 dB elsewhere), with the lowest block at 1:46. On a phone speaker this sounds like a dropout.
   Fix: raise the bed in this section by about 5 dB, or duck it by no more than 3 dB.

    Status: Fixed. The quiet section was the under-the-hood scene, which is removed; the bed now has one level in every scene that uses it.

6. **minor**, about 1:43.8-1:45. The VICE pane is completely black, and the left JSON panel slides partly out of
   the frame ("s 147 bytes" is cut at the left edge). This happens while the caption says "Every C64 picture in
   this video was fetched like this", so the empty pane reads as a picture that failed to load. Fix: show the
   previous frame under the line-by-line reveal instead of black, and cross-fade the left panel instead of
   sliding it.

    Status: Fixed. The scene with the black pane and the sliding panel is removed (U7).

7. **minor**, 2:46-2:52. The `c64_sound play` request shows `"outputDir": "video/.cache/work/midi"`. This is a
   path inside the build cache of the video tooling, not something a user would type. The input path also wraps
   in the middle of a word ("h / arbour_lights.mid"). Fix: normalise the display path to `artifacts/midi`
   (section 6.3 already normalises paths, and the footer says "paths shortened"), and wrap paths only at `/`.

    Status: Fixed. The request is no longer shown, so no path appears on screen.

8. **minor**, 0:58.0-1:01.2 and 2:03.2-2:05.4. There is no caption for 3.2 s and 2.2 s. In the first gap, the
   faulty program appears without explanation, and a viewer watching without sound cannot tell what is happening.
   Fix: start "A typo in line 20. BASIC reports an error." at 0:58.4. In the second gap, extend the previous
   caption.

    Status: Fixed. Every scene with captions has them within 0.5 s of its start (title screen excepted), with gaps of at most 0.5 s.

9. **minor**, Short 0:00-0:04. The blurred, enlarged copy of the game behind the picture shows cut-off HUD text
   ("0 HI 006260" at the top, "BOSS" at the bottom). It looks like a cropping mistake rather than a background.
   Fix: use the plain dark background of the other Short scenes, or blur and darken the copy much more strongly.

    Status: Fixed. The Short uses the plain background.

10. **minor**, Short 0:20-0:26. At phone size (400 px wide) the binary monitor hex panels have glyphs about 4 px
    high and cannot be read. Only the caption carries the message. Fix: in the Short, show a single enlarged
    `keyboard feed` frame with its "types RUN + RETURN" annotation instead of the full list.

    Status: Fixed. The Short shows no hex panel.

11. **minor**, Short 0:38-0:40. The example prompt is still typing when the scene changes, so a still or a phone
    viewer sees "Play my M ... lost.". Fix: show the whole prompt immediately in the Short, or start the scene with
    the prompt already complete.

    Status: Fixed. The prompt appears complete; nothing is typed.
