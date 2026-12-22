# C64 Game Genres: Worlds and Systems (puzzle, adventure, RPG, strategy, 3D, multiplayer)

**Summary:** Per-genre design for data-heavy, turn-based, 3D and multiplayer games, each with a stock C64 track and a modern Ultimate track (the default). Budget terms and the track rules are in `c64://gamedev/genres`; read the section of your genre only.
**Read when:** the game is a puzzle, action-adventure or metroidvania, RPG, text or graphic adventure, strategy or simulation, 3D game, or a game for several players.

Reference games name a technique only where a public source states it; the source is in the registry (`doc/knowledge/sources.md`). C64-Wiki is a community wiki (a secondary source). Read for technique, never copy code, graphics, levels or text.

## 1. Puzzle (falling block, cave and boulder)
- Boulder Dash (1984, Peter Liepa): a cave is 40 x 22 cells including the steel wall; cave data is a list of variable-size records, and a cave can place up to four objects at pseudo-random positions (Peter Broadribb's cave-data analysis). <!-- A:GDEV-764 -->
  Each frame waits 90 cycles per unit of the cave's delay value, and its frame rate varies with the objects in the cave (Broadribb, "Inside BoulderDash"). <!-- A:GDEV-765 -->
- Tetris C64 (Wiebo de Wit, MIT): collision reads the screen character under each cell of the 4x4 piece and treats a space as free; up rotates, and a 16-bit shift register gives the piece number 0-6 (source code). <!-- A:GDEV-766 -->
- Screen: characters only; the playfield is the screen (falling block) or a cell grid larger than the screen (cave, scrolled).
- Sprites: none needed; a cursor or the player figure at most.
- Collision: the grid itself; a cave game updates cells in scan order once per game tick, with a "moved this tick" flag so an object moves once.
- Data: levels as RLE or object records; random sequences from a seeded generator so a level replays the same (techniques section 7). <!-- A:GDEV-077 -->
- Input: joystick edges with auto-repeat counted in frames. <!-- A:GDEV-060 -->
- Sound: music plus short effects on voice 3 for drops, line clears and explosions.
- Memory: template B of `c64://gamedev/architecture`; level data packed in main RAM.
- Budget: `19,656 frame - 1,081 badlines - 2,500 music = 16,075 logic` <!-- A:GDEV-724 -->
- Modern: turbo removes the need to spread a large cave scan over several frames; level packs and replays in the REU or on USB through UCI; online high-score tables (`c64://ultimate/networking`).
- Pitfalls: a game tick slower than the frame (cave games) needs the delay in frames, not in a cycle loop, or it runs too fast under turbo. <!-- A:ULT-059 -->

## 2. Action-adventure and exploration (flip-screen, metroidvania)
- Paradroid (1985, Andrew Braybrook) plays on a scrolling top-down view of a deck, decodes the deck data into a plan view (the deck map), packs three counts into one byte, takes random numbers from the SID, and uses about 68 KB of memory through bank switching during the game (developer diary, Zzap!64). <!-- A:GDEV-767 -->
- Steel Ranger (2018, Cadaver) scrolls freely with a colour per character, multiplexes 24 sprites and allocates memory dynamically for sprites, level data and loadable script code (README, MIT code). <!-- A:GDEV-768 -->
  Its 730 screens are 135 KB of tile-map data; only the area being entered is unpacked into a scrolling buffer, and the city level (about 12 KB of tile map) is a little over 3 KB on disk (Cadaver, tile-map compression). <!-- A:GDEV-769 -->
- Hessian: `c64://gamedev/genres-action` section 4. The Last Ninja is a genre example (no technique claim).
- Screen: flip-screen rooms of blocks, or a scrolling map unpacked area by area; map screen as a charset of 1-character room icons.
- Sprites: player, enemies of the current room or area, multiplexed.
- Collision: tile flags; doors and switches as object records with a state bit in a world-state bitmap (saved with the game).
- Data: rooms as block maps packed per area, objects as lists per room, a world-state bitmap; save game as one small file.
- Input: joystick port 2; a key or a long fire press opens the map and inventory.
- Sound: area music, effects on voice 3; keep `play` running while an area loads.
- Memory: template A of `c64://gamedev/architecture` with an area buffer, or C with the world in the REU.
- Budget, room flip (swap frame): `19,656 frame - 1,081 badlines - 798 dma(16x21) - 2,035 mux(16) - 2,250 flip(4) - 9,000 colour(25) - 2,500 music = 1,992 logic` <!-- A:GDEV-725 -->
- Modern: keep the whole world unpacked in the REU (16 MB), fetch a room or a map column per frame (`c64://ultimate/reu`; a transfer halts the CPU, `c64://gamedev/genres` section 1); save to USB through UCI; turbo for larger rooms and more enemy logic.
- Pitfalls: a world state that only lives in the unpacked area is lost when the area is replaced: keep it in its own table.

## 3. RPG (tile overworld, turn-based combat, party and inventory)
- Ultima IV Remastered (2015, MagerValp; a reworked port of the 1985 game) runs from a single disk without swapping, loads with a fastloader for 1541, 1571, 1581, CMD FD and CMD HD, and keeps the music playing while it loads (author's article). <!-- A:GDEV-770 -->
- Briley Witch Chronicles (Sarah Jane Avory): in a 2018 interview the author describes side-on turn-based combat and her own assembler and map editor, and says she discovered that 512 KB cartridges existed; the article names a cartridge-only release by Protovision (Indie Retro News). <!-- A:GDEV-771 -->
- Bard's Tale and Pool of Radiance are classic examples of the genre (no technique claim).
- Screen: overworld as a window of 2x2-character tiles redrawn on each step (no fine scroll), text window below; combat as a separate screen state.
- Sprites: party and cursor; monsters as characters or a bitmap picture.
- Data: map in tiles with flag bits, towns and dungeons as separate maps; party as structure-of-arrays (name, class, level, HP, items); item and monster tables; text compressed (dictionary or token).
- Collision: tile flag bits (walkable, water, door) checked before each step; no sprite collision.
- Input: joystick or keys for movement; menus with `GETIN` (`$FFE4`). <!-- A:GDEV-063 -->
- Sound: one tune per map or combat state, effects between tunes.
- Memory: template D of `c64://gamedev/architecture` (resident engine, banks loaded into a fixed window).
- Budget, overworld step (swap frame): `19,656 frame - 1,081 badlines - 399 dma(8x21) - 3,000 flip(3) - 9,000 colour(25) - 2,500 music = 3,676 logic` <!-- A:GDEV-726 -->
- Modern: the whole game (maps, text, pictures) in the REU through the preload or UCI loads, so there is no disk swapping; saves to USB; Upic pictures for scenes (`c64://ultimate/upic`); turbo for line-of-sight and pathfinding over large maps.
- Pitfalls: a save format without a version byte breaks old saves after an update; keep the RNG state in the save if combat must replay.

## 4. Adventure (text parser, graphic and point-and-click)
- Infocom's C64 interpreter (ZIP/6502 version C, 1984-85) keeps a paging table and a timestamp map for story-file pages and swaps pages through a 256-byte disk buffer (archived interpreter source). <!-- A:GDEV-772 -->
- Ozmoo (2018 on, Z-machine interpreter) keeps all dynamic memory in RAM, splits the rest of RAM into 512-byte blocks of the story file, evicts the block with the oldest timestamp, and, when an REU large enough for the whole story is present and the player accepts, reads the static part of the story into it before the game starts (technical report). <!-- A:GDEV-773 -->
- Maniac Mansion (1987, C64) keeps all game logic in scripts, loads resources from disk and evicts them when memory is needed, compacts free memory, and draws actors with timed raster interrupts (commented disassembly by a third party, mm-explained). <!-- A:GDEV-774 -->
- Screen, text: 40x25 characters, or a 4-pixel font in a bitmap for more columns; graphic: a bitmap picture above a text or verb area in a raster split.
- Sprites: cursor and actors (point-and-click).
- Collision: the cursor against object rectangles of the room; walk boxes for actors.
- Data: vocabulary as a sorted word table with token numbers; rooms, objects and messages compressed; a script interpreter (bytecode) so the engine stays small and the content loads from disk.
- Input: a typed line and a two-word parser (code: `c64://assembly/recipes`), or a line editor on `GETIN` when the KERNAL interrupt is off; joystick or paddle for a cursor (POTX and POTY, techniques section 5). <!-- A:GDEV-061 -->
- Sound: a tune per scene at most, stopped or kept in the IRQ during disk loads.
- Memory: template D of `c64://gamedev/architecture`; pictures and scripts loaded into the window.
- Budget, point-and-click: `19,656 frame - 1,081 badlines - 798 dma(16x21) - 2,035 mux(16) - 1,500 music = 14,242 logic` <!-- A:GDEV-727 -->
- Modern: the story or every room picture in the REU; Upic or bitmap pictures streamed from USB (`c64://ultimate/streaming`); a turbo parser with a large dictionary.
- Pitfalls: disk access in the middle of a scene stalls music unless the loader runs beside the IRQ; give each resource a fixed load window or a memory manager with compaction.

## 5. Strategy and simulation
- Planet X2 (2017, David Murray) runs a multitasking system for up to 128 units (player and enemy), lets the player control up to 10 units, and runs on a stock C64 with any compatible drive (developer's announcement). <!-- A:GDEV-775 -->
- Archon (1983, Free Fall Associates) uses sprites of 54 bytes instead of 64, and its AI picks board squares from a preference array and weighs a defend score against a challenge score (third-party reconstruction of the source). <!-- A:GDEV-776 -->
- Screen: map in characters (one character per cell or 2x2 tiles), scrolled smoothly (techniques section 3) with terrain colours from `$D021-$D023` so colour RAM stays fixed; status panel in a raster split.
- Sprites: cursor and selected units; most units are characters.
- Collision: units occupy cells; movement checks the cell table, never pixels.
- Data: units as structure-of-arrays tables (type, owner, position, HP, order), terrain flags per tile, AI preference tables.
- Input: joystick cursor with fire to select and order, keys for menus (`GETIN`).
- Sound: background music, short order acknowledgements on voice 3.
- Memory: template A or D of `c64://gamedev/architecture`; unit tables page-aligned.
- Logic: update a slice of the units per frame (round-robin) so one frame never runs long; pathfinding as a flood fill spread over frames.
- Budget: `19,656 frame - 1,081 badlines - 399 dma(8x21) - 1,080 scroll(8) - 1,500 music = 15,596 logic` <!-- A:GDEV-728 -->
- Modern: turbo updates every unit every frame and runs deeper AI; larger maps and scenarios in the REU; network play (section 7).
- Pitfalls: a deterministic simulation is needed for replays and network play: no reads of `$D012` or SID noise in the game logic, only the seeded generator. <!-- A:GDEV-076 -->

## 6. 3D (wireframe, filled vector, raycaster)
- Elite (1985, C64) draws the space view in the high-resolution bitmap mode and switches to multicolour mode for the dashboard, with the switch points hard-coded to 51 (top of the space view) and 51 + 143 (top of the dashboard); it uses sprites for the laser crosshairs and the explosion flash (Mark Moxon's analysis of the source). <!-- A:GDEV-777 -->
- Stunt Car Racer (1989, Geoff Crammond) renders into a double-buffered multicolour bitmap, draws the track as wireframe, fills sky and ground with different colours, and moves the sky-ground boundary through colour RAM per character (write-up of a Plus/4 port by Patai Gergely). <!-- A:GDEV-778 -->
- Wolf64 (2026, Kweepa) is a raycaster that keeps a fixed bitmap pattern (one colour index for the top half and one for the bottom half of each tile) and paints only the colours, double buffered, as MOOD does; the author calls the mode "multicolour extended" (not the VIC-II ECM + MCM combination, which shows black). It multiplies only to set up each column (quarter-square tables), turns the distance into a wall height through a table clamped to 75, and keeps the map as a 64x64 array (developer devlog). <!-- A:GDEV-779 A:VIC-073 -->
- Doom for the C64 Ultimate (slesinger) runs at up to 64 MHz with a 16 MB REU on a 160x200 multicolour screen, streams each subsector's segments from the REU, and reports 16.7 fps at 64 MHz (README). <!-- A:GDEV-780 -->
- Screen: two bitmaps in two VIC banks, switched through `$DD00` bits 0-1 between frames: `$D018` places a bitmap only at bank offset `$0000` or `$2000`, so two bitmaps in one bank leave no room for the screen matrix. Example: bank 1 (`%10`; screen matrix `$4000`, bitmap `$6000`) and bank 2 (`%01`; screen matrix `$8000`, bitmap `$A000`, under the BASIC ROM, so reading it back needs `$01` = `$36`), `$D018` = `$08` in both; colour RAM (multicolour bit pair `11`) is shared. Or characters as a coarse framebuffer (raycaster columns, filled polygons in 4x4 or 8x8 cells). <!-- A:GDEV-787 A:GDEV-103 A:GDEV-520 A:GDEV-521 -->
- Sprites: crosshair, HUD or weapon; they need no clearing, but the shapes and the 8 pointers must exist in both VIC banks (in bank 2 only `$8400-$8FFF` is free; the character ROM image covers `$9000-$9FFF`).
- Collision: in world coordinates (distances, bounding boxes), never on screen pixels.
- Data: tables for sine, perspective division and quarter-square multiplication; 8.8 fixed point (techniques section 12); models as vertex and edge lists.
- Input: read every raster frame in the IRQ and keep the latest, so a slow rendered frame loses no input.
- Sound: `play` from the raster IRQ, so the music keeps time while a rendered frame takes several raster frames.
- Memory: the two banks above; code and tables at `$0800-$3FFF` and `$C000-$CFFF`; the KERNAL can stay on.
- Erase only the drawn lines (keep a list) where possible. A full clear costs 41,003 cycles (`bmclear(1)`), 2.09 PAL frames at 1 MHz and 4.9 % of the 48 MHz frame; the budget below uses it as the upper bound. <!-- A:GDEV-781 -->
- Budget, rendered frame spread over 4 frames: `19,656 frame - 1,081 badlines - 10,251 bmclear(4) - 1,500 music = 6,824 logic` <!-- A:GDEV-729 -->
- Modern: the turbo CPU renders every frame; precomputed tables and level geometry live in the REU; frame pacing in whole raster frames.
- Pitfalls: drawing into the visible buffer tears; switch `$DD00` only between frames, and keep its other bits (read-modify-write). <!-- A:GDEV-523 -->

## 7. Multiplayer (same machine, 4-player adapter, network)
- 4-player adapter (Protovision / Classical Games, user port): set `$DD03` to `$80` (bit 7 output); with bit 7 of `$DD01` at 1, bits 0-4 of `$DD01` are joystick 3; with bit 7 at 0, bits 0-3 are joystick 4's directions and bit 5 its fire button (Individual Computers wiki). <!-- A:GDEV-782 -->
  Games for it include Bomb Mania (1997), IK+ Gold (2001) and Jam It (1-4 players; players 3 and 4 need the Protovision adapter) (C64-Wiki, developer page). <!-- A:GDEV-783 -->
- BomberNet (MZPico) sends each frame's input to all players for lockstep play, with an input delay of 2-3 frames; its C64 port uses a WiC64 or the command interface of an Ultimate 64 or Ultimate-II+, and was tested in VICE only, not yet on a real WiC64 or Ultimate (port document, "plan and progress"). <!-- A:GDEV-784 -->
- Dungeon of the Rogue Daemon (MultiRogueLike, Leif Bloomquist): the Ultimate setup needs firmware 3.11 or later, the command interface and `Turbo Control` `Manual` at 20 MHz or more (the U2+ that it also names has no turbo); a C64 needs an RR-Net or 64NIC+ (setup documents). <!-- A:GDEV-785 A:ULT-006 -->
- Same machine: split screen (Pitstop II, `c64://gamedev/genres-action` section 7), shared screen, or turns (Summer Games, section 6); ports 1 and 2 (`$DC01`, `$DC00`) and the adapter. <!-- A:GDEV-057 -->
- Network (modern): lockstep sends inputs only; an input delay of 2 frames is 39.9 ms and of 3 frames 59.85 ms on PAL, against a round trip of 3-11 ms for small packets on a LAN (`c64://ultimate/networking`). <!-- A:GDEV-786 A:NET-121 -->
  Never wait for an empty socket inside the frame loop: push the READ, poll the status once per frame and bound the wait in frames (which firmware blocks: `c64://ultimate/networking`, "Waiting for socket data"). <!-- A:UCI-142b A:UCI-143 A:UCI-144 A:UCI-242 -->
  A 1-byte frame costs the sender about 1.7 ms (7-byte WRITE_SOCKET, measured U64 build `ea0ec543`). A 50 Hz loop between U64 and C64U lost nothing, but the round trip was 4 to 25 frames. <!-- A:NET-013 A:NET-110 -->
- Screen: one shared screen in characters, or a split screen with a raster split per half (each half has its own scroll registers and sprites).
- Sprites: one or two per player; with a split screen each half has its own 8.
- Collision: as the genre of the game; in lockstep play only on the shared game state.
- Input: ports 1 and 2 plus the adapter, read once per frame into the frame's input bytes.
- Sound: effects of all players share three voices: give each effect a priority.
- Memory: template A or B of `c64://gamedev/architecture`; a ring buffer of the inputs of the last frames for the input delay.
- Data: one input byte per player per frame; a frame number in each packet; a checksum of the game state every N frames to detect desync.
- Budget, 4 players on one screen: `19,656 frame - 1,081 badlines - 399 dma(8x21) - 2,500 music = 15,676 logic` <!-- A:GDEV-730 -->
- Modern: UCI sockets or port 64 for peers and relays (`c64://ultimate/networking`), with a stock fallback of same-machine play.
- Pitfalls: any randomness or timing read outside the shared inputs desynchronises lockstep play; the 4-player adapter reads the user port, so it conflicts with a user-port network device or RS-232.
