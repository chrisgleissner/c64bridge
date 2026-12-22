# C64 Knowledge Bootstrap

High-level overview for C64 development. For more details, see linked spec documents.

## Backend Selection

Up to three backends may be configured: `c64u` (Ultimate 64 or C64 Ultimate hardware over REST), `u2` (Ultimate II family cartridge) and `vice` (VICE emulator). Use `c64_select_backend` with `op: "select"` to switch. <!-- A:MEM-040 -->

**Routing rules — call `c64_select_backend` first when the user:**
- Says "use vice", "on vice", "in the emulator", "via vice", or similar
- Says "use c64u", "on hardware", "on the Ultimate", "on the real machine", or similar
- Prefixes a request with a backend name, e.g. "vice: run this program"

Do not assume the current backend is correct without checking `c64://platform/status` if the user has expressed a preference. <!-- A:MEM-041 -->

## Fast Paths

- Game development: read `c64://gamedev/index` first (modern Ultimate by default, or stock C64); route to `.github/skills/game-development/SKILL.md`. <!-- A:MEM-042 -->
- Grouped MCP tools are never called bare. For tools such as `c64_program`, `c64_memory`, `c64_graphics`, `c64_sound`, and `c64_system`, call the tool with flat arguments that include `op`. <!-- A:MEM-043 -->
- Wrong: `c64_program {}` or `{ "c64_program": { "op": "cross_platform_greeting" } }`. Correct: call tool `c64_program` with `{ "op": "cross_platform_greeting" }`. <!-- A:MEM-044 -->
- For visible confirmation on `vice`, `c64u`, or both, or whenever a screenshot or verification is wanted, prefer `c64_program` with `op: "cross_platform_greeting"`. <!-- A:MEM-045 -->
- For a one-line text greeting or smoke test on the active backend, without screenshot or verification, route to `.github/skills/hello-world/SKILL.md` and let that skill use the shortest greeting workflow. <!-- A:MEM-116 -->
- That workflow switches backends internally, writes a platform-customized BASIC greeting, captures screenshots and verifies the rendered text, except for a single-backend VICE greeting, where it skips both, without extra tool composition. The tool takes this no-probe path whenever `VICE_VISIBLE` is not `0`, `false` or `no` and `FORCE_XVFB` is not `1`, `true` or `yes` (the launcher also reads `off` as false and accepts only `1` for `FORCE_XVFB`); it does not read the configuration key `visible` and does not check for a graphical session, so with `visible: false` or no display VICE can run without a visible window and the greeting is neither verified nor captured. The path is not taken either when the call has a `verify`, `captureScreenshot` or `outputPath` key, whatever its value (`verify: false` included). In those cases pass `verify: true` and `captureScreenshot: true`. <!-- A:MEM-047 -->
- Use manual `c64_select_backend` with `op: "select"` plus `c64_program` with `op: "upload_run_basic"` only when the user needs custom program logic beyond a quick greeting or text demo. <!-- A:MEM-048 -->
- `VICE_HEADLESS=1` bypasses the display choice. Otherwise `FORCE_XVFB=1` takes precedence, even over `DISABLE_XVFB=1`. The `VICE_VISIBLE` environment variable overrides the profile’s `visible` setting. If effective visibility is false or there is no graphical session, VICE runs without a window unless `DISABLE_XVFB=1`; with `FORCE_XVFB=1` it has a window on Xvfb, which slows it down. <!-- A:TOOL-995 -->
- For manual visible VICE BASIC runs, avoid immediate `read_screen` or `wait_for_text` calls, because Binary Monitor traffic traps execution while servicing requests. <!-- A:MEM-050 -->

## Device & Services

- The MCP server controls the active backend (Ultimate hardware over REST, or VICE through its binary monitor): upload/run BASIC or ASM, screen/memory I/O, drives, SID music, audio analysis, local RAG. <!-- A:MEM-051 -->
- Key chips: VIC-II ($D000), SID ($D400), CIA1 ($DC00), CIA2 ($DD00). <!-- A:MEM-052 -->

## Memory Map (default RAM layout)

For full details see `../memory/memory-map.md`. Use `../memory/low-memory-map.md` for zero page/pages 0-3, `../basic/rom-routines.md` for BASIC ROM routines, `../kernal/rom-routines.md` for KERNAL ROM routines, and `../io/io-spec.md` or `../io/cia-spec.md` for hardware registers.

- $0000–$00FF: Zero page <!-- A:MEM-053 -->
- $0100–$01FF: Stack <!-- A:MEM-013 -->
- $0200–$03FF: Workspace, vectors ($0314/$0315 IRQ, $0316/$0317 BRK, $0318/$0319 NMI) <!-- A:MEM-023 -->
- $0400–$07E7: Screen RAM (text 40×25) <!-- A:MEM-019 -->
- $0801–: BASIC program area (defaults) <!-- A:MEM-054 -->
- $A000–$BFFF: BASIC ROM, visible only when LORAM=1 and HIRAM=1; RAM otherwise <!-- A:MEM-004 -->
- $C000–$CFFF: RAM (common for ASM) <!-- A:MEM-008 -->
- $D000–$DFFF: I/O area, visible when CHAREN=1 and LORAM or HIRAM is 1 (VIC-II $D000–$D02E; SID $D400–$D418; Color RAM $D800–$DBFF, of which $D800–$DBE7 colour the 40×25 screen; CIA1/2 $DC00/$DD00) <!-- A:MEM-004 A:MEM-024 A:MEM-025 A:MEM-021 A:MEM-026 A:MEM-027 -->
- $E000–$FFFF: KERNAL ROM, visible when HIRAM=1; RAM otherwise <!-- A:MEM-004 -->

Bank control (6510 at $0001):

- Bits: 0 LORAM, 1 HIRAM, 2 CHAREN. All RAM: low three bits %000 or %100 (for example `$30` or `$34`; I/O is then not visible either). Default `$37` = BASIC, I/O, KERNAL. The full table is in `c64://memory/map`. <!-- A:MEM-004 -->

## Video (VIC-II)

The VIC-II chip handles graphics and sprites. For more information see `data/graphics/vic-spec.md`.

- Sprites: X ($D000..$D00E even), Y ($D001..$D00F odd), X MSBs $D010. <!-- A:MEM-060 -->
- Control: $D011 (bit 7: RST8, raster bit 8; bit 6: ECM; bit 5: BMM bitmap on; bit 4: DEN display enable; bit 3: RSEL, 1 = 25 rows; bits 0–2: YSCROLL). <!-- A:MEM-061 -->
- Raster line: $D012 (LSB), $D011 bit 7 forms MSB; raster IRQ: mask $D01A, status $D019, vector $0314/$0315. <!-- A:MEM-062 -->
- Control 2/Multicolour: $D016 (bit 4: MCM multicolour; bit 3: CSEL, 1 = 40 columns; bits 0–2: horizontal scroll). <!-- A:MEM-063 -->
- Memory pointers: $D018 (bits 4–7: screen base × 1K; bits 1–3: character/bitmap base × 2K). <!-- A:MEM-064 -->
- Sprite enable: $D015; expand X: $D01D; expand Y: $D017; priority: $D01B; multicolour: $D01C. <!-- A:MEM-065 -->
- Colors: Border $D020; background 0–3 $D021–$D024; sprite multicolour $D025–$D026; sprite colours $D027–$D02E. <!-- A:MEM-066 -->
- Collisions: sprite-sprite $D01E; sprite-background $D01F (both cleared by reading). <!-- A:MEM-067 -->

Video modes:

- Text: $D011 bit 5=0; $D016 bit 4=0 (hi-res); charset and screen from $D018. <!-- A:MEM-068 -->
- Bitmap: $D011 bit 5=1; hi-res (single colour per 8×8) or multicolour ($D016 bit 4=1). <!-- A:MEM-069 -->
- Multicolour text: wide pixels using $D021–$D023 and colour RAM. Multicolour bitmap: $D021, both screen RAM nybbles and colour RAM. $D024 is used only in extended colour mode (ECM). <!-- A:MEM-070 -->

Bitmap setup (typical):

- Screen map at $0400 ($D018 bits 4–7 = 1), bitmap at $2000 ($D018 bit 3 = 1): `$D018 = $18`. <!-- A:MEM-071 -->
- Enable bitmap: set $D011 bit 5; optional multicolour: set $D016 bit 4. <!-- A:MEM-072 -->

### PETSCII, Screen & Colors

- Screen at $0400 (40×25); write screen codes. Colour RAM at $D800 (nybbles). Border $D020, background $D021. <!-- A:MEM-073 -->
- To draw pixels: use bitmap mode and write to bitmap memory; control colours via attributes (screen/colour RAM in text, nybbles per cell in bitmap multicolour). <!-- A:MEM-074 -->

### PETSCII String Pitfalls

- PETSCII is not ASCII: some byte values are control codes (e.g. `$1C` sets the text colour to red, `$12` turns reverse video on). <!-- A:MEM-075 -->
- PETSCII `$5C` is the pound sign in both character sets (screen code `$1C`, the same glyph bitmap in both sets). <!-- A:MEM-123 -->
- Switch to the lower/upper character set with `CHR$(14)` or `POKE 53272,23`. <!-- A:MEM-124 -->
- Commodore BASIC does not interpret `\n` as a newline: a string literal ends only at the closing quote or the end of the line, so `\n` stays two characters. When emitting multi-line art, either print each line separately or inject carriage returns explicitly with `CHR$(13)`. <!-- A:MEM-076 -->

Example: <!-- A:MEM-077 -->

```basic
10 PRINT CHR$(147);" ( O.O )";CHR$(13);"  > - <"
20 PRINT CHR$(92):REM $5C PRINTS THE POUND SIGN, NOT A BACKSLASH
```

Line 10 prints two lines through `CHR$(13)` (RETURN). <!-- A:MEM-125 -->  
Avoid `\` and `^` in PETSCII art: `$5C` shows the pound sign and `$5E` an up arrow. <!-- A:MEM-078 -->

## Raster IRQ Setup

Use this to trigger code at a specific raster line, e.g. for split-screen effects, multiplexing sprites, or scrolling in the border without screen tear.

1. Disable interrupts: `SEI`. <!-- A:MEM-079 -->
2. Set raster line `$D012`, configure `$D011` bit 7 accordingly. <!-- A:MEM-080 -->
3. Set IRQ vector `$0314/$0315` to handler. <!-- A:MEM-081 -->
4. Stop the CIA1 timer interrupt that shares the vector: `LDA #$7F` / `STA $DC0D`, then `LDA $DC0D` to clear one that is already pending. The KERNAL starts CIA1 timer A at reset with its interrupt enabled (ROM `$FF6E`), so without this the handler is also entered about 60 times per second at arbitrary raster positions. <!-- A:MEM-118 -->
5. Enable the raster IRQ in `$D01A` (bit 0) and execute `CLI`. <!-- A:MEM-082 -->
6. In the handler: acknowledge the raster interrupt with `LDA $D019` / `STA $D019`, do the work (e.g., change colours/sprites), then leave through `JMP $EA81`, which restores A, X, Y and executes `RTI` (the KERNAL IRQ routine has already pushed them before it jumps through `$0314/$0315`, so a plain `RTI` would leave them on the stack). <!-- A:MEM-034 -->
7. `JMP $EA31` instead runs the KERNAL keyboard scan and the jiffy clock on every call, so use it in at most one raster IRQ per frame; with two raster IRQs per frame the clock and key repeat run twice as fast. `$EA7E` is the tail of `$EA31`: it reads `$DC0D`, then restores the registers and executes `RTI`. `$EA81` only restores the registers. With the timer IRQ stopped (step 4), keyboard scan, `TI`/`TI$` and the STOP key work only if exactly one raster IRQ per frame leaves through `JMP $EA31`; leaving through `JMP $EA81` stops all of them. <!-- A:MEM-119 -->

## Image & Sprites

- Bitmap (hi-res): set `$D011` bit 5=1, `$D016` bit 4=0; point `$D018` to screen/bitmap; write bits into bitmap memory. <!-- A:MEM-083 -->
- Multicolour bitmap: also set `$D016` bit 4=1; colours come from `$D021`, both screen RAM nybbles and colour RAM per cell. <!-- A:MEM-084 -->
- Sprites: define 63-byte patterns; set sprite pointers at $07F8–$07FF; position with `$D000–$D00F`, enable with `$D015`. <!-- A:MEM-085 -->

## Audio (SID)

The SID chip handles audio synthesis. For more information see `data/sound/sid-spec.md`.

Per voice (1..3; base offsets +0x07 per voice):

- FREQ LO/HI: $D400/$D401, $D407/$D408, $D40E/$D40F. <!-- A:SID-010 A:SID-011 -->
- PULSE LO/HI: $D402/$D403, $D409/$D40A, $D410/$D411. <!-- A:SID-012 A:SID-013 -->
- CONTROL: $D404, $D40B, $D412 (bit 0 GATE; 1 SYNC; 2 RING; 3 TEST; 4 TRI; 5 SAW; 6 PULSE; 7 NOISE). <!-- A:SID-014 -->
- ADSR: $D405 (A hi-nibble, D lo-nibble), $D406 (S hi-nibble, R lo-nibble). <!-- A:SID-015 A:SID-016 -->

Filter/Master:

- Cutoff: $D415/$D416; resonance/voice routing: $D417; volume/filter mode: $D418 (low 4 bits volume 0–15; bits 4–7 filter + third-voice mute). <!-- A:SID-020 A:SID-021 A:SID-022 -->

Making sound (basic): <!-- A:MEM-091 -->

1. Set frequency ($D400/01).
2. Set pulse width ($D402/03) if pulse.
3. Set ADSR ($D405/06).
4. Set waveform + GATE in CONTROL ($D404).
5. Set master volume at $D418.

## BASIC

Basic is used for simple programs and quick prototyping. It is very slow compared to assembly. For more information see `data/basic/basic-spec.md`.

- Program: numbered lines; end with `END` or stop on last line. <!-- A:MEM-092 -->
- Variables: a letter followed by letters or digits, of which only the first two characters are significant; `$` marks a string, `%` an integer; arrays use `A(i)`, `A$(i)`. <!-- A:MEM-093 -->
- Assignment: `LET A=expr` (LET optional) | `A$="TEXT"`. <!-- A:MEM-094 -->
- I/O: `PRINT expr[,;expr...]` | `INPUT var` | `GET A$` | `OPEN ch,dev,sa,"name"` | `PRINT#ch,expr` | `CLOSE ch`. <!-- A:MEM-095 -->
- Control: `IF expr THEN <stmt|line>` | `GOTO n` | `GOSUB n` | `RETURN` | `FOR v=start TO end STEP s: ... : NEXT v` | `ON x GOTO l1,...` | `ON x GOSUB l1,...`. <!-- A:MEM-096 -->
- Data: `DATA v1,v2,...` | `READ var` | `RESTORE`. <!-- A:MEM-097 -->
- System: `POKE addr,val` | `PEEK(addr)` | `SYS addr` | `RUN` | `STOP` | `NEW`. <!-- A:MEM-098 -->
- Strings: `LEFT$(s,n)` `RIGHT$(s,n)` `MID$(s,p[,n])` `CHR$(n)` `ASC(s)` `LEN(s)`. <!-- A:MEM-099 -->
- Math: `+ - * / ^` | `ABS` `INT` `SGN` `SQR` `SIN` `COS` `TAN` `ATN` `RND([n])` `FRE(0)` (signed 16-bit: negative with more than 32767 bytes free, as at power-up; add 65536) `TI$`. <!-- A:MEM-100 A:BAS-019 -->
- Relational: `= <> < > <= >=` (boolean as -1/0). <!-- A:MEM-101 -->
- Remarks: `REM text` (tokens ignored till end of line). <!-- A:MEM-102 -->
- Example (print to printer device 4): `OPEN 4,4:PRINT#4,"HELLO":CLOSE 4`. <!-- A:MEM-103 -->

## 6502/6510 Assembly

Assembly is used for maximum performance and control. For more information see `data/assembly/assembly-spec.md`.

- Addressing modes: `#imm, zp, zp,X, zp,Y, abs, abs,X, abs,Y, (abs) (JMP only), (zp,X), (zp),Y, rel`. There is no `(zp)` mode on the 6510. <!-- A:MEM-104 -->
- Key opcodes (full set): <!-- A:CPU-029 -->
  - Load/Store: `LDA LDX LDY` / `STA STX STY`.
  - ALU: `ADC SBC AND ORA EOR ASL LSR ROL ROR`.
  - Inc/Dec: `INC INX INY DEC DEX DEY`.
  - Compare/Bit: `CMP CPX CPY BIT`.
  - Branch: `BCC BCS BEQ BMI BNE BPL BVC BVS`.
  - Jump/Call: `JMP JSR RTS RTI`.
  - Status: `CLC SEC CLI SEI CLD SED CLV NOP`.
  - Stack: `PHA PHP PLA PLP TAX TXA TAY TYA TSX TXS BRK`.
- Directives (assembler used here): `.org/*=`, `.byte`, `.word`, `.text/.ascii`, `ds` (fill), labels `name:`. <!-- A:CPU-045 -->
- Interrupts: set IRQ vector at $0314/$0315 to your routine and leave it with `JMP $EA81` or `JMP $EA31` (see Raster IRQ Setup); acknowledge a VIC-II IRQ by writing the bit back to $D019. <!-- A:MEM-034 -->
- Example (border flash): write to `$D020` inside raster IRQ (`$D012`/`$D011`), mask `$D01A`, acknowledge `$D019`. <!-- A:MEM-105 -->

## Context & RAG

- Layers: `data/context/bootstrap.md` → `AGENTS.md` / `CLAUDE.md` / `.github/copilot-instructions.md` → `.github/prompts/*.prompt.md` → `.github/skills/*/SKILL.md` → `data/context/chat.md` → RAG chunks of the curated documents under `doc/` and `data/`. <!-- A:MEM-106 -->
- Retrieval returns relevant chunks with provenance comments for transparency. <!-- A:MEM-107 -->
