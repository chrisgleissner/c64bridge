# C64 Game Genres: Action (arcade, platform, shooter, fighting, sports, racing, rhythm)

**Summary:** Per-genre design for real-time sprite and scroll games, each with a stock C64 track and a modern Ultimate track (the default). Budget terms and the track rules are in `c64://gamedev/genres`; read the section of your genre only.
**Read when:** the game is a single-screen arcade or maze game, platformer, shoot-'em-up, run-and-gun, beat-'em-up or fighting game, sports, racing or rhythm game.

Reference games name a technique only where a public source states it; the source is in the registry (`doc/knowledge/sources.md`). C64-Wiki is a community wiki (a secondary source). Read for technique, never copy code, graphics or levels.

## 1. Single-screen arcade and maze
- Gridrunner (Jeff Minter; VIC-20 original 1982, then a C64 port) is entirely character based; in the C64 port the grid is drawn in two stages (commented source reconstruction by a third party, mwenge/llamaSource). <!-- A:GDEV-731 -->
- Galencia (2017, Jason Aldred) shows far more than 8 sprites through raster timing; it was written in CBM prg Studio with GoatTracker music (C64-Wiki). <!-- A:GDEV-732 -->
- Screen: character mode, one static screen; maze, dots and HUD are characters; colour RAM is written once per level. Starfall (`c64://gamedev/exemplar`) is a complete single-screen shooter to copy from.
- Sprites: player, shots and enemies in the 8 hardware sprites; more with fixed raster bands (zone split) or the multiplexer; formations can be characters moved in 8-pixel steps.
- Collision: tile lookup against the maze and dots (`c64://gamedev/techniques` section 4), bounding boxes between sprites, `$D01E` only as a prefilter. <!-- A:GDEV-052 A:GDEV-054 -->
- Data: maze as 40x25 bytes or run-length rows; keep a dot counter instead of scanning the screen.
- Input: joystick port 2; buffer the requested direction and apply it at the next junction. <!-- A:GDEV-057 -->
- Sound: tune on two voices, effects on voice 3 (techniques section 6). <!-- A:GDEV-074 -->
- Memory: template B of `c64://gamedev/architecture` (VIC bank 0, KERNAL on). Starfall differs from it: music at `$1900`, screen B at `$3000`, character set at `$3800`. <!-- A:GDEV-658 -->
- Budget: `19,656 frame - 1,081 badlines - 798 dma(16x21) - 2,035 mux(16) - 2,500 music = 13,242 logic` <!-- A:GDEV-715 -->
- Modern: turbo pays for many more enemies with software collision; a second SID takes the effects so the tune keeps 3 voices (`c64://ultimate/multisid`); hi-scores go to a UCI file or a network leaderboard (`c64://ultimate/networking`).
- Pitfalls: use speeds that divide 8 pixels so actors land on junctions; the flicker policy of a multiplexer must never drop the player; Starfall's music has an estimated upper bound of 3,595 cycles per call, above the 2,500 of this line, so take `music` from `cycles.estimatedWorst`. <!-- A:GDEV-679 -->

## 2. Platformer (flip-screen and scrolling)
- Mayhem in Monsterland (1993, Apex) scrolls the whole screen with a colour per character, at up to 8 pixels per frame (developer diary, Commodore Format). <!-- A:GDEV-733 -->
  It changes the multicolours with raster interrupts, shows more than 8 sprites, and flashes between two colours of equal brightness to create new shades (same diary). <!-- A:GDEV-734 -->
- The developer diary of Creatures (1990, Apex) describes a scroller of 304x192 pixels at 0.5 to 8 pixels per frame, plans 32 sprites for one section, and plans glitch-free colour splits under moving sprites based on a demo by Rob Stevens. <!-- A:GDEV-735 -->
- Tony: Born for Adventure (Maciej Malecki) is a flip-screen platformer with complete buildable source of its demo version (MIT). <!-- A:GDEV-736 -->
- Sam's Journey (Knights of Bytes) has free-directional scrolling, and its NTSC version needs a REU (publisher page). <!-- A:GDEV-737 -->
- Screen: multicolour character mode with 2x2 or 4x4 character blocks. Flip-screen redraws the room between frames; scrolling uses 38 columns or 24 rows, fine scroll and two screens (techniques section 3). <!-- A:GDEV-044 A:GDEV-045 -->
- Colour RAM exists once: a scroller either keeps one colour RAM value for the scrolling area (other colours from `$D021-$D023`) or shifts colour RAM in the swap frame (`colour(24)`). <!-- A:GDEV-048 -->
- Sprites: player (two sprites for a hires outline over a multicolour fill), enemies, pickups; the multiplexer once more than 8 share the screen.
- Collision: sample tile flags at the feet, head and both sides of the player's box after movement; boxes against enemies. <!-- A:GDEV-054 -->
- Data: map of 1-byte block numbers (256 blocks of 2x2 or 4x4 characters), one flag byte per block (solid, ladder, deadly); RLE or Exomizer per level (techniques section 9).
- Input: jump on the fire edge, variable height while fire is held; 8.8 fixed-point velocity and gravity (`c64://gamedev/architecture` section 2).
- Sound: tune on two voices, jump and pickup effects on voice 3 (techniques section 6).
- Memory: template A of `c64://gamedev/architecture` (VIC bank 3, two screens at `$C000`/`$C400`, KERNAL off) for a scroller; template B for a small flip-screen game.
- Budget, scrolling (swap frame): `19,656 frame - 1,081 badlines - 399 dma(8x21) - 1,080 scroll(8) - 8,640 colour(24) - 2,500 music = 5,956 logic` <!-- A:GDEV-716 -->
- Budget, flip (swap frame): `19,656 frame - 1,081 badlines - 399 dma(8x21) - 4,500 flip(2) - 9,000 colour(25) - 2,500 music = 2,176 logic` <!-- A:GDEV-717 -->
- Modern: turbo shifts screen and colour RAM in one frame (`scroll(1)` + `colour(24)` = 17,280 cycles, 2.1 % of the 48 MHz frame; colour RAM reads are I/O reads, slower at turbo, not measured). The REU holds every room or the whole map: at 1, 2 and 3 MHz a 1,000-byte room takes about 1,000, 500 and 336 PHI2 ticks to fetch instead of a 9,000-cycle copy, but at the top speed a CPU copy of data already in RAM is faster (PHI2 cycles, screen blanked: U64 at 48 MHz 191 against 276 for the fetch, C64U at 64 MHz 143 against 230; `c64://ultimate/reu`). A transfer halts the CPU (`c64://gamedev/genres` section 1). <!-- A:GDEV-738 A:REU-064 A:REU-066 A:ULT-057 -->
- Pitfalls: a shift that is not split over the fine-scroll frames overruns the frame; the screen swap, the colour RAM shift, `$D016` and the sprite pointers must change in the same frame, with the colour RAM shift running behind the beam.

## 3. Shoot-'em-up (horizontal and vertical)
- Morpheus (1987, Andrew Braybrook) aimed at about 32 sprites without glitches; Braybrook rejected a bitmap screen because it would take 9 KB of the 16 KB video bank (7 KB left for 112 sprite images, against 12 KB and 208 images in character mode), and considered a 24-line screen for extra raster time (developer diary, Zzap!64). <!-- A:GDEV-739 -->
- Katakis (Manfred Trenz) builds end bosses from several sprites divided by raster interrupts (C64-Wiki). <!-- A:GDEV-740 -->
- Corescape (2024, drmortalwombat) is a vertical shooter in C++ with Oscar64; its build sets 24 virtual sprites and 20 raster interrupts (repository makefile, GPL-3.0). <!-- A:GDEV-741 -->
- Screen: character mode; horizontal games scroll 38 columns (`$D016`), vertical ones 24 rows (`$D011`), usually at a fixed speed so the shift can be split over the fine steps; one colour RAM value for the scrolling area (techniques section 3, option a), so colour RAM never moves; a raster split keeps the HUD still.
- Sprites: player, shots, enemies and bullets far above 8: the Y-sorted multiplexer of techniques section 2; bosses from sprites in fixed bands or from characters.
- Collision: bounding boxes in software on the virtual list; shots against background by tile lookup. <!-- A:GDEV-040 -->
- Data: attack waves as tables (frame or scroll position, enemy type, path index); paths as delta lists; the map as block columns or rows.
- Input: joystick port 2, autofire counted in frames.
- Sound: music on two voices, shots and explosions on voice 3; call `play` from the raster IRQ.
- Memory: template A of `c64://gamedev/architecture` (VIC bank 3, KERNAL off); sprite shapes in the RAM under I/O or at `$E000`.
- Budget, swap frame: `19,656 frame - 1,081 badlines - 1,197 dma(24x21) - 3,419 mux(24) - 1,080 scroll(8) - 2,500 music = 10,379 logic` <!-- A:GDEV-718 -->
- Modern: turbo pays for sorting and placing 32 or more virtual sprites and per-pixel parallax; waves and maps come from the REU; a second SID or the sampler plays explosions without stealing a music voice (`c64://ultimate/streaming`). The 8-per-line limit stays. <!-- A:GDEV-036 -->
- Pitfalls: more than 8 sprites on one line vanish; music called from the main loop slows when the logic overruns.

## 4. Run-and-gun and action platformer
- Turrican (1990, Manfred Trenz) has 8-way parallax scrolling, 13 levels with over 1,300 screens in all, and bosses made of several sprites (C64-Wiki pages on Turrican and on Manfred Trenz). <!-- A:GDEV-742 -->
  Cadaver's scrolling article (a secondary source, not the developer) says that Turrican only scrolls a whole character at a time and that its scroll register is likely centred when idle. That is a hypothesis, not established; if it holds, the screen shift can be split over the fine steps. <!-- A:GDEV-743 -->
- Metal Warrior 4 (Cadaver) depacks sprites while the raster is in the score screen or the vertical blank; one bit per sprite slice marks it empty or holding 7 bytes (Cadaver, MW4 tricks). <!-- A:GDEV-744 -->
  Cadaver's map format (Metal Warrior 3, BOFH): 8-bit block numbers, so at most 256 blocks, 4x4 characters each; the high byte of a coordinate is the block, the low byte the position inside it. <!-- A:GDEV-745 -->
- Hessian (2016, Cadaver) scrolls in 8 directions with a colour per character, multiplexes 24 sprites, depacks every sprite through a sprite cache, loads with the CovertBitops loader, packs with Exomizer 2 and updates the screen at 50 Hz with NTSC support (README, MIT code). <!-- A:GDEV-746 -->
- Screen: multicolour characters, 8-way scrolling with colour RAM shifted in the swap frame; HUD in a raster split.
- Sprites: player of 2-3 sprites, enemies and bullets multiplexed, packed sprite frames unpacked into a cache.
- Collision: tile flags for platforms and walls, boxes for shots; enemy logic every second frame when the budget is tight.
- Data: 4x4 block map, enemy spawn list sorted by map position; levels loaded and depacked between stages.
- Input: joystick port 2 with one fire button: fire shoots, up jumps, the direction held while firing aims.
- Sound: effects on one voice and music on the others (techniques section 6), `play` from the raster IRQ.
- Memory: template A or C of `c64://gamedev/architecture`; packed sprite frames outside the VIC bank, unpacked into a sprite cache inside it.
- Budget, swap frame: `19,656 frame - 1,081 badlines - 1,197 dma(24x21) - 3,419 mux(24) - 2,160 scroll(4) - 8,640 colour(24) - 2,500 music = 659 logic` <!-- A:GDEV-719 -->
  The swap frame leaves 659 cycles on PAL and overruns on NTSC (2,561 fewer): run the enemy logic in the other frame, or keep one colour RAM value (techniques section 3, option a). <!-- A:GDEV-719 -->
- Modern: turbo does the whole colour shift per frame and unpacks sprites on demand; whole levels and every sprite bank stay in the REU (`c64://ultimate/reu`), so there is no loading between stages.
- Pitfalls: 8-way scrolling at 4 pixels per frame halves the frames available for each shift; depack only outside the display window.

## 5. Beat-'em-up and fighting
- IK+ (1987, Archer Maclean): each of the 8 joystick directions makes a move, and the same directions with fire make 8 more; the Gold Edition lets 3 players fight with the 4-player interface (C64-Wiki). <!-- A:GDEV-747 -->
- International Karate (1986): the joystick direction is held until the fighter has ended the move (C64-Wiki). <!-- A:GDEV-748 -->
- Double Dragon (1988, C64): very reduced sprite animation, and a small gap between the upper and lower half (C64-Wiki). <!-- A:GDEV-749 -->
- Kong-Fu Masters (Les Ronrons, in development in December 2024) is planned as a cartridge game for 3 human players with a pick-up-and-throw mechanic (developer devlog). <!-- A:GDEV-750 -->
- Screen: characters; a beat-'em-up scrolls sideways and stops in fight zones, a fighting game uses one static arena.
- Sprites: large fighters of 3-6 sprites each, often Y-expanded (`$D017`) or split into upper and lower halves; frames as sprite-pointer lists. <!-- A:GDEV-042 -->
- Collision: hit and hurt boxes per animation frame in tables; no hardware collision.
- Data: move tables (input pattern, animation, hit box, damage), packed animation frames.
- Input: 8 directions times fire (16 moves) from joystick port 2; port 1 for player 2 (write `$FF` to `$DC00` first). <!-- A:GDEV-058 -->
- Sound: hit effects on voice 3, music on the other two.
- Memory: template A of `c64://gamedev/architecture`; packed animation frames outside the VIC bank, the current frame of each fighter copied into a shape slot inside it.
- Budget, two fighters of 4 Y-expanded sprites (no multiplexer), scrolling with one colour RAM value: `19,656 frame - 1,081 badlines - 798 dma(8x42) - 1,080 scroll(8) - 2,500 music = 14,197 logic` <!-- A:GDEV-720 -->
- Modern: animation frames in the REU, fetched per frame into a small sprite area (64 bytes per sprite shape); <!-- A:GDEV-524 -->
  turbo pays for more enemies in a beat-'em-up; sampled hits through the sampler (`c64://ultimate/streaming`).
- Pitfalls: two fighters of 4 sprites each already fill the 8 sprites of a line; more enemies need the multiplexer, with the real height of Y-expanded sprites (42 lines) in its check (techniques section 2); a sprite pointer reaches only shapes inside the VIC bank. <!-- A:GDEV-042 A:GDEV-524 -->

## 6. Sports
- International Soccer (1983, Andrew Spencer) shows only the sector of the pseudo-3D field where the ball is, with seven players per team (C64-Wiki). <!-- A:GDEV-751 -->
- MicroProse Soccer (1988, Sensible Software) shows the field from the top, scrolls it in all directions and replays goals in slow motion (C64-Wiki). <!-- A:GDEV-752 -->
- Summer Games (1984, Epyx) takes up to 8 players in turns and 2 at the same time; Winter Games (1985) uses rhythmic left-right joystick movement to pick up speed (C64-Wiki). <!-- A:GDEV-753 -->
- Screen: field in characters with one colour RAM value (field colours from `$D021-$D023`), scrolled (top view) or flipped by sector; scoreboard in a raster split.
- Sprites: players and ball multiplexed; the ball's shadow as a second sprite gives height.
- Collision: distance tests in software (ball to feet), field lines from coordinates, not pixels.
- Data: formations and AI states as tables; replay as a ring buffer of inputs per frame (deterministic game logic).
- Input: joystick, fire held for power; event games read joystick waggling as a frame-count rate.
- Sound: kick and whistle effects on voice 3, music on the other two or none during play.
- Memory: template A of `c64://gamedev/architecture`; formation and AI tables in main RAM.
- Budget, swap frame: `19,656 frame - 1,081 badlines - 798 dma(16x21) - 2,035 mux(16) - 1,080 scroll(8) - 2,500 music = 12,162 logic` <!-- A:GDEV-721 -->
- Modern: turbo pays for AI of every player each frame; crowd and commentary samples through the sampler; a second SID for effects.
- Pitfalls: more than 8 players on one horizontal line flicker: spread formations vertically or accept dropped frames for distant players.

## 7. Racing (pseudo-3D road and top-down)
- Pitstop II (1984, Epyx) splits the display horizontally into two independent screens for one or two joysticks (Zzap!64 #7, transcription on gb64.com); with one player the computer drives the lower half (C64-Wiki). <!-- A:GDEV-754 -->
- Racing Game (Martin Piper, unreleased at the time; public source) draws the road in characters from up to 36 road rows of Y and X positions for hills and corners, skips rows instead of overdrawing, and varies Y position, road width and horizon for crests and dips (repository ReadMe). <!-- A:GDEV-755 -->
- Pole Position (1984) gets its 3D illusion from the car sprites and has a parallax-scrolled background (C64-Wiki). <!-- A:GDEV-756 -->
- Revs (1986, Geoff Crammond) can be steered with a paddle or an analogue joystick (C64-Wiki). <!-- A:GDEV-757 -->
- Rally Speedway (1984, John Anderson) shows both cars on one screen and scrolls the track softly in all directions (C64-Wiki). <!-- A:GDEV-758 -->
- For Speed We Need: Codebase64 source tutorial of a top-down racer with charset, sprites and map at fixed addresses, a row-copy map scroll and a `$D01E` collision test that the tutorial calls very sensitive; For Speed We Need 3 (2023, Richard of The New Dimension) is a vertical-scrolling racer (developer page). <!-- A:GDEV-759 -->
- Screen, pseudo-3D: road rows in characters (or a raster split per road row that changes `$D016` and colours), scenery bands with their own scroll values. Top-down: 8-way or vertical scrolling map.
- Sprites: player car (2-4 sprites), opponents scaled by precomputed size steps, roadside objects multiplexed by Y.
- Collision: lane and distance compare along the track, not pixel tests; top-down uses tile flags for the track edge.
- Data: track as segments (curve, hill, length), a per-row perspective table, opponents as track positions.
- Input: joystick or paddle (`$D419`/`$D41A`, techniques section 5); accelerate on fire or up. <!-- A:GDEV-061 -->
- Sound: engine tone on one voice with its frequency from the speed, effects on another.
- Memory: template A of `c64://gamedev/architecture`; the perspective and scaling tables page-aligned in main RAM.
- Budget, pseudo-3D (`road` includes the entry and exit of the split IRQs): `19,656 frame - 1,081 badlines - 399 dma(8x21) - 4,000 road - 2,500 music = 11,676 logic` <!-- A:GDEV-722 -->
- Modern: turbo draws the road with per-row scaling every frame; precomputed perspective and sprite-scale tables in the REU; engine sound on a second SID while the tune keeps the first.
- Pitfalls: a raster split per road row (up to 36) leaves little time between rows; precompute the register values of all rows in the main loop.

## 8. Rhythm and music
- Hardsync (2012, Linus Akesson) connects a PlayStation 2 dance mat to a joystick port through an adapter; its songs must use PAL 50 Hz vertical-blank timing and no digis (no raster time is left), and its level tool measures notes in frames per note (developer page). <!-- A:GDEV-761 -->
- GoatBeat (Roman Werner) is a 1-2 player game in which joystick directions are hit in sync with the music, built for real hardware (developer page). <!-- A:GDEV-762 -->
- Timing: the music player is the clock; read input once per frame and compare its frame number with the note's frame. One frame is 19.95 ms on PAL and 16.72 ms on NTSC, which is the input resolution of a once-per-frame read. <!-- A:GDEV-763 -->
- Screen: note lanes in characters scrolled by redrawing columns, or sprites for notes; judgement text in characters.
- Sprites: notes as sprites in fixed bands (zone split) when lanes cross; a hit flash per lane.
- Collision: none; a hit is the frame difference between input and note.
- Data: chart as (frame, lane) pairs generated from the same score as the music (one SIDSource score: `c64://skills/sid-music`).
- Input: joystick directions and fire, or a dance mat on a joystick port, read once per frame from the raster IRQ.
- Sound: the music player owns the SID; a miss can mute a voice for a frame instead of playing an effect.
- Memory: template B of `c64://gamedev/architecture`; the chart streamed from disk or the REU for long songs.
- Budget: `19,656 frame - 1,081 badlines - 399 dma(8x21) - 4,000 music = 14,176 logic` <!-- A:GDEV-723 -->
- Modern: several SIDs (`c64://ultimate/multisid`) and sampled audio from the REU (`c64://ultimate/streaming`) for full songs; turbo for visual effects. Input timing stays at one read per frame unless the game polls in a timer IRQ.
- Pitfalls: a PAL chart plays 19.4 % fast on NTSC unless play calls are skipped (techniques section 6); never let the logic delay the `play` call. <!-- A:GDEV-069 -->
