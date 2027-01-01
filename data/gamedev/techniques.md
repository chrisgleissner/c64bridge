# C64 Game Techniques: IRQ, Sprites, Scrolling, Input, Sound

**Summary:** Compact recipes for the techniques almost every C64 game needs, with fresh minimal 6502 snippets. Snippets use 64tass/KickAssembler-compatible syntax (`* = addr`, `.byte`, `<label`, `>label`, `;` comments); the built-in assembler (`upload_run_asm`) accepts the basic subset. Anonymous `+` and `-` labels are 64tass style; the built-in assembler accepts them outside macros, ca65 and Kick Assembler do not. The IRQ setup, PAL detect and speed probe snippets are assembled with 64tass and run in VICE 3.10 x64sc by `test/knowledge/gdevTechniquesVice.test.mjs`. The multiplexer placement (also in a raster-timed cycle model), multiply and divide, LFSR, play-call skip, fine-scroll step and joystick edge snippets are assembled with 64tass and run on a 6502 emulator by `test/knowledge/gdevTechniquesCode.test.mjs`.
**Read when:** implementing display timing, sprites, scrolling, collision, input, music/SFX (also several SIDs), random numbers, PAL/NTSC handling, Ultimate start-up checks (section 10), bitmap and multicolour modes (section 11) or multiply and divide (section 12). Frame structure and budgets: `c64://gamedev/architecture`. Register detail: `c64://graphics/vic/spec`, `c64://io/cia/spec`, `c64://sound/sid/spec`.

Sections 1-3, 6 and 9 end with **Seen in** (open-source projects to study; URLs and licences in `c64://gamedev/references`). Sources: Bauer's VIC-II article (Bauer), Mapping the Commodore 64 and the c64ref ROM disassembly and 6502 tables (mist64/c64ref), the PSID file format (`SID_file_format.txt`), firmware `1541ultimate@8094c1661`.

## 1. Raster IRQ and IRQ chains
Setup with KERNAL off (`$01=$35`; hardware vectors used): <!-- A:GDEV-001 A:GDEV-002 A:GDEV-003 A:GDEV-008 A:GDEV-009 -->
```
        sei
        lda #$35
        sta $01
        lda #$7f          ; CIA IRQ sources off
        sta $dc0d
        sta $dd0d
        lda $dc0d         ; acknowledge pending
        lda $dd0d
        lda #<nmi
        sta $fffa
        lda #>nmi
        sta $fffb
        lda #<irq_top
        sta $fffe
        lda #>irq_top
        sta $ffff
        lda #$1b          ; bit 7 = raster line bit 8 = 0
        sta $d011
        lda #50
        sta $d012
        lda #$01          ; VIC raster IRQ on (enable last)
        sta $d01a
        lda #$ff
        sta $d019
        cli
main:   jmp main          ; main loop; never fall through into nmi
nmi:    rti
irq_top: pha
        txa
        pha
        tya
        pha
        lda #$ff          ; ack all VIC sources
        sta $d019
        ; ... work ...
        lda #<irq_next    ; chain: next vector and line
        sta $fffe
        lda #>irq_next
        sta $ffff
        lda #200
        sta $d012
        pla
        tay
        pla
        tax
        pla
        rti
```
- With the KERNAL on, use the vector `$0314/$0315` and exit with `jmp $ea31` (clock, cursor blink, keyboard scan, then it reads `$DC0D` to acknowledge CIA 1) or `jmp $ea81` (restores the registers and executes `RTI` only; it does not read `$DC0D`, so use it only while no CIA 1 interrupt source is enabled). <!-- A:GDEV-010 A:GDEV-011 A:GDEV-012 -->
- Lines above 255: set `$D011` bit 7 for that entry (the 9th raster bit). Always rewrite `$D011` with bit 7 matching the next line. <!-- A:GDEV-009 -->
- Chain rules: entries sorted by line; handler worst-case time shorter than the gap to the next entry; if the next line has already passed when you program `$D012`, run the next handler directly instead of waiting a whole frame; acknowledge `$D019` first; save `$01` if the main loop changes it. NMI must have a vector (RESTORE key). <!-- A:GDEV-013 A:GDEV-008 -->
- The NMOS 6510 does not clear the decimal flag on an interrupt (measured on VICE, U64 and C64U; a stock C64 not measured): start a handler that does `ADC`/`SBC` with `cld`. <!-- A:GDEV-014 -->
- Latency: the IRQ sequence takes 7 cycles and starts after the instruction in progress; when the IRQ arrives in the second or third cycle of a taken branch that does not cross a page, the CPU first runs one more instruction (measured on VICE, U64 and C64U). Bad lines stall the CPU for 40-43 cycles (Bauer 3.5). <!-- A:GDEV-015 A:GDEV-016 A:GDEV-017 -->
- Raster timing (Bauer VIC-II article 3.5, 3.6.3, 3.12; VICE 3.10 `c64.h` for the cycle counts): a line has 63 cycles (6569 PAL), 65 (6567R8 NTSC) or 64 (6567R56A). The raster compare is tested in cycle 1 of each line (cycle 2 for line 0) and fires at most once per line. A bad line stops the CPU for 40-43 cycles; each sprite with DMA on takes 2 cycles, and BA goes low 3 cycles before the first VIC access. The handler start therefore varies by the remaining cycles of the interrupted instruction (the longest documented instruction takes 7 cycles, c64ref `cpu_6502.txt`), plus bad-line and sprite stalls. Put cycle-critical IRQ lines where no bad line or sprite DMA falls. <!-- A:GDEV-004 A:GDEV-018 A:GDEV-019 A:GDEV-020 A:GDEV-021 A:GDEV-022 A:GDEV-017 -->
- For cycle-exact effects (colour bars, side border) make the start stable, see "Stable raster". A single IRQ varies by the length of the interrupted instruction.
- Open top/bottom border (measured on VICE only; line accuracy is enough; Bauer 3.14.1). The VIC turns the vertical border on at line 251 with RSEL=1 and at line 247 with RSEL=0; switching to RSEL=0 in lines 248-250 skips both. Two IRQ entries: <!-- A:GDEV-024 A:GDEV-025 A:GDEV-028 A:GDEV-821 -->
```
        lda #$13          ; IRQ at line 249: $D011 = RST8 0, DEN, RSEL 0, YSCROLL 3
        sta $d011
        ; ... IRQ at a line below 52 (for example 30): back to RSEL 1
        lda #$1b
        sta $d011
```
  Never switch RSEL from 0 to 1 in lines 52-54 (the border then stays on over the whole screen, Bauer 3.14.1). This holds when the vertical border was closed at the bottom of the frame before; with the bottom border open the vertical border flip-flop is already clear and stays clear (run on VICE). <!-- A:GDEV-026 A:GDEV-703 -->
  Only sprites and the idle-state byte show in the opened area: the VIC repeats the byte at bank offset `$3FFF` (`$39FF` with ECM), set bits in black; write 0 there for a clean border. Keep RSEL=1 in every other `$D011` write of the chain. <!-- A:GDEV-029 -->
- Open side border: clear CSEL (`$D016` bit 3) exactly in cycle 56 of each line and set it again before the next line's cycle 56 (Bauer 3.14.1); needs a stable raster and exact cycle counts including bad lines and sprite DMA. To open it inside the top/bottom border area, open that border too (the main border flip-flop is only reset while the vertical flip-flop is clear). Code: section 13. <!-- A:GDEV-030 A:GDEV-031 -->
- MODERN: under turbo an instruction no longer lasts its 1 MHz cycle count in PHI2 time, so cycle-counted raster code changes timing. Run cycle-exact effects at 1 MHz, or use effects that need only line accuracy (scroll split, charset switch, colour change at a raster IRQ). <!-- A:GDEV-032 -->
- Sprites reused below another sprite, status-bar splits, `$D018`/`$D016` switches all hang on this chain.
**Seen in:** Oscar64 `rasterirq.h` library (IRQ chain with register-write lists), Tony (raster "copper" list), Cadaver multiplexer (hand-rolled precomputed chain).

### Stable raster: a cycle-exact raster interrupt, PAL and NTSC
Default for cycle-exact code: a double IRQ. IRQ 1 on line `LINE` sets IRQ 2 to the next line and runs NOPs, so IRQ 2 starts 0 or 1 cycle late. Two reads of `$D012` around the line change remove the last cycle: `beq` takes 3 cycles when they are equal and 2 when not. Use the setup of section 1 with `irq1` as the vector and `LINE` in `$D012`, and store 1 (PAL) or 0 (NTSC) in `pal` (`detect`, section 8). <!-- A:GDEV-808 -->
```asm
LINE = 100                ; no bad line and no sprite DMA in LINE to LINE+2
irq1:   pha
        txa
        pha
        tya
        pha
        lda #<irq2
        sta $fffe
        lda #>irq2
        sta $ffff
        inc $d012         ; IRQ 2 on the next line
        lda #$ff
        sta $d019
        tsx
        cli
        .fill 12, $ea     ; NOPs: IRQ 2 arrives here
irq2:   txs               ; drop the stack frame of IRQ 2
        ldx #7
wait:   dex
        bne wait
        lda pal
        beq w1            ; NTSC: one cycle more for each beq (65 cycles per line, not 63)
w1:     beq w2
w2:     lda $d012
        cmp $d012         ; read in the last cycle of LINE+1 or the first of LINE+2
        beq stable
stable: ; ... cycle-exact code, always from the same cycle of LINE+2 ...
        lda #<irq1
        sta $fffe
        lda #>irq1
        sta $ffff
        lda #LINE
        sta $d012
        lda #$ff
        sta $d019
        pla
        tay
        pla
        tax
        pla
        rti
pal:    .byte 1
```
- Change nothing between `irq1` and `stable`, and keep `irq2` to `stable` inside one page: each added cycle or page crossing breaks the synchronisation. At `stable` the VICE monitor shows `LIN` = `LINE`+2 and `CYC` = 3 on PAL and NTSC. <!-- A:GDEV-808 -->
- The delay decides. With a double IRQ of this kind on an Ultimate 64 Elite and the screen off, the black-to-white edge of 24 consecutive lines was measured in the video stream: Of 20 delay settings, 19 gave a measurable edge over at least 90 frames of 24 lines: the best kept it at the same x (spread 0 pixels), its two `$D012` reads differing in some frames but not all; one more also had spread 0, its reads never differing; the other 17 spread 8 to 16 pixels. The single-IRQ control program (main loop `jmp`) spread 16 pixels (2 cycles). (firmware 3.15a, 2026-12-10, PAL, Turbo Control Off). <!-- A:GDEV-023 A:GDEV-027 -->

## 2. Sprite multiplexing (more than 8 sprites)
Algorithm (standard, from Cadaver's write-up):
1. Keep a list of virtual sprites (24 in Cadaver's and Corescape's multiplexers): x (9-bit), y, frame, colour. Sort by Y each frame, ascending.
2. Map sorted sprite k to hardware sprite `k mod 8` (rotation).
3. A hardware sprite with Y coordinate Y is displayed in lines Y+1 to Y+21. Its DMA is switched off in cycle 16 of line Y+21 (source only), and a new Y starts a new display only while the DMA is off (measured on VICE; Bauer 3.8.1 rules 2, 4, 7). <!-- A:GDEV-033 A:GDEV-034 -->
   The recipe therefore rewrites Y, X, pointer and colour of sprite k only from line `Y(k-8) + 22` on, after the last line of the old display: in a raster IRQ at that line or, when that line is less than 3 lines away, after a wait for it. <!-- A:GDEV-698 -->
   The new display starts only if the new Y is in the register at cycle 55 of line `Y(k)` (Bauer 3.8.1 rule 3); the code writes Y first and the colour last. Sort-stage check (PAL): keep sprite k only when `T(k) = max(63 * (Y(k-8) + 22) + 190, T(k-1) + 190)` is less than `63 * Y(k) + 55`, with `T = 0` for the first 8 sprites (placed at frame start, well above them); for a lone sprite this means `Y(k) >= Y(k-8) + 25`. The 190 cycles hold for the code below with bad lines and the DMA of the displayed sprites: on VICE, layouts of up to 58 sprites with each one at the first line that the check allows show every line of every sprite; with 156 cycles, enough without sprite DMA, sprites disappear. Not run on hardware. A sprite that fails the check is not shown this frame (flicker policy: drop the lowest priority one). <!-- A:GDEV-699 -->
4. After the last sprite, clear the `$D015` bits of unused hardware sprites, or park them at Y = 255 (a parked sprite shows in an opened border); precompute `$D010` bit masks per sprite. <!-- A:GDEV-037 -->
5. Reject sprites outside the visible area and if more than 8 would sit on one raster line (hardware limit); the 9th simply does not appear. <!-- A:GDEV-036 -->
- Sorting: insertion sort over a persistent order table (Y order changes little per frame), in zero page. Zones instead of sorting: fixed horizontal bands each owning a fixed sprite subset (HUD, boss); cheapest, limited layout.
- Placement code (64tass; entered from the raster IRQ after the acknowledge, frame start sets `slot = 0`; drop the sprites that fail the check of rule 3 in the sort stage):
```
; Sorted tables, ascending sy, written by the main loop into the back copy and swapped (eor #MAX flag):
; sy,sx(low 8 bits),sp(pointer),sc(colour),msb(0 or the $D010 bit of the hardware sprite when x>=256),
; hw2 (slot -> 2*(slot and 7)), clr (slot -> $FF minus that $D010 bit), 32 bytes each; zero page: slot, nspr, nline.
mux:    ldy slot
place:  ldx hw2,y         ; X = 2 * hardware sprite
        lda sy,y
        sta $d001,x
        lda sx,y
        sta $d000,x
        lda $d010
        and clr,y
        ora msb,y
        sta $d010
        txa
        lsr
        tax               ; X = hardware sprite
        lda sp,y
        sta $07f8,x
        lda sc,y
        sta $d027,x
        iny
        cpy nspr
        bcs done          ; all placed: next IRQ is the frame-start entry
        cpy #8
        bcc place         ; the first 8 sprites are placed back to back
        lda sy-8,y        ; the hardware sprite used 8 slots ago ends 21 lines below its Y
        clc
        adc #22
        sta nline
        lda $d012
        clc
        adc #3
        bcs wait          ; raster at line 253 or later: too close to arm an IRQ
        cmp nline
        bcs wait          ; line nline passed, or less than 3 lines away
        sty slot
        lda nline
        sta $d012         ; (Y+22 < 256 assumed: clamp sprites that reuse a slot to Y < 234)
        rts
wait:   lda $d012         ; place only from line nline on: the old display has ended
        cmp nline
        bcc wait
        bcs place
done:   rts
```
- The routine returns with carry clear when it has armed the next raster IRQ in `$D012`, and with carry set when all sprites are placed: then set `$D012` to the frame-start line. <!-- A:GDEV-820 -->
- Cost counted from the c64ref cycle table, tables not crossing a page: 74 cycles per sprite placed back to back, 115 for a sprite after which the routine arms the next IRQ, plus 3 for `ldy slot` and the caller's IRQ entry and exit. <!-- A:GDEV-038 -->
  A sprite placed after the wait costs at most 115 cycles plus the wait, which lasts less than 3 raster lines. 24 virtual sprites therefore need at most 24 x 115 = 2,760 cycles per frame plus the waits. <!-- A:GDEV-700 -->
- A collision bit names the hardware sprite, so with multiplexing it cannot tell which virtual sprite collided: test collisions in software on the virtual list. <!-- A:GDEV-040 -->
- Hardware priority: `$D01B` per sprite (behind/in front of foreground chars), `$D01C` multicolour, `$D017/$D01D` expand (expanded sprites occupy more lines: use their real height in rule 3). <!-- A:GDEV-041 A:GDEV-042 -->
- MODERN: turbo gives time for a bigger virtual list and software sprite compositing; the 8-per-line hardware limit stays. Upic has no hardware sprites at all (`c64://ultimate/upic`). <!-- A:GDEV-043 A:UPIC-003 -->
**Seen in:** Cadaver sprite multiplexer (24 sprites, insertion sort, double-buffered table), Oscar64 `vspr_*` virtual sprites, Corescape (24 virtual sprites).

## 3. Smooth scrolling
- Hardware fine scroll: `$D016` bits 0-2 (X), `$D011` bits 0-2 (Y). Use 38-column mode (`$D016` bit 3 = 0) and 24-row mode (`$D011` bit 3 = 0) so new data enters under the border. <!-- A:GDEV-044 A:GDEV-045 -->
- Horizontal loop, content moving left: fine X goes from 7 down to 0. The frame after 0 needs two changes at once: fine X back to 7, and a screen whose characters are one column further left. Prepare that screen in advance, hidden (`$C400` while `$C000` is shown, and the reverse), with its new right column from the tile map (a 2x2 or 4x4 character metatile per map cell).
- Fine-scroll step, called once per frame from an IRQ in the border (content moves left one pixel in every frame): <!-- A:GDEV-802 -->
```
scroll: lda $d016
        and #$07
        beq wrap
        dec $d016           ; fine X 7..1: one pixel left
        jmp shift_left      ; A = 7..1: this part of the copy into the hidden screen
wrap:   lda $d016           ; fine X is 0 and the hidden screen is complete:
        ora #$07            ; back to 7 ...
        sta $d016
        lda $d018
        eor #$10            ; ... and show that screen ($C000 or $C400) in the same frame
        sta $d018
        rts
```
- `shift_left` copies the visible screen one column left into the hidden one, a seventh of the rows per call (rows 4(A-1) to 4(A-1)+3, up to row 24), and writes the new right column. Flipping `$D018` one frame later than `$D016` makes the picture jump 7 pixels back for a frame. <!-- A:GDEV-803 -->
- Double-buffer screen RAM (two screens at `$C000`/`$C400`, sprite pointers at the end of each), so that no frame overruns. An unrolled `lda abs,x / sta abs,x` copy costs 9 cycles per byte (4 + 5; 1 more when the load crosses a page): 24 rows (960 bytes) cost 8,640 cycles. <!-- A:GDEV-047 -->
- Colour RAM `$D800` exists once and cannot be double-buffered. Options: (a) give the whole scrolling area one colour RAM value and take the other colours from `$D021-$D023` in multicolour mode, so colour RAM never moves; (b) copy it row by row just behind the raster beam; (c) shift it in the same split steps; (d) bitmap mode, where screen RAM holds two of the colours. <!-- A:GDEV-048 -->
- Vertical: same with `$D011` bits 0-2 and a row shift; YSCROLL selects which lines are bad lines (Bauer 3.5), so it moves the CPU stalls that cycle-exact code depends on. A HUD band sets its own `$D016`/`$D018` at a raster IRQ. <!-- A:GDEV-049 -->
- Not covered here: FLD (delaying bad lines with `$D011`, Bauer 3.14.2) and DMA delay or VSP (Bauer 3.14.6). Both need cycle-exact code at 1 MHz. VSP is reported to crash some C64s; that report is not verified. <!-- A:GDEV-051 -->
- Parallax: split the screen with raster IRQs and set different `$D016` values per band; far bands scroll slower (every 2nd or 4th frame). Multicolour text mode: OR bit 4 (`$10`) into the `$D016` value. <!-- A:GDEV-050 -->
- MODERN: turbo can do the full shift in the frame; a world map can live in REU and deliver one new column or row per frame (one 256-byte fetch). `c64://ultimate/reu`. Upic scrolls by re-pointing byte columns (2 pixels per step), see `c64://ultimate/upic`. <!-- A:REU-130 A:REU-131 -->
**Seen in:** Corescape and Oscar64 `hscrollshmup` (character-mode parallax, two screens, 8 px fine scroll), Tony (flip-screen alternative, no scroll), Upic projects (ring buffer scroll).

### Text scroller in one line (intro, demo)

The bottom text row moves left one pixel per frame; the rows above stay still. One row is copied in the lower border, so no second screen is needed. Runs with `upload_run_asm`. <!-- A:GDEV-807 -->
```asm
start:  sei
        lda #$7f
        sta $dc0d           ; CIA 1 timer interrupt off
        lda $dc0d
        lda #<split
        sta $0314
        lda #>split
        sta $0315
        lda #$1b
        sta $d011
        lda #242            ; last raster line above the bottom row
        sta $d012
        lda #1
        sta $d01a
        sta $d019
        cli
wait:   jmp wait            ; the rest of the intro
split:  lda #1
        sta $d019
        lda $d012
        cmp #250
        bcs below
        lda fine            ; bottom row: fine X, 38 columns
        sta $d016
        lda #251
        sta $d012
        jmp $ea81
below:  lda #$c8            ; other rows: no fine scroll, 40 columns
        sta $d016
        lda #242
        sta $d012
        ; jsr play          ; music player, once per frame
        lda fine
        and #7
        beq shift
        dec fine
        jmp $ea31           ; KERNAL: keyboard and clock
shift:  lda #$c7
        sta fine
        ldx #0
left:   lda $07c1,x         ; row 24 of the screen at $0400
        sta $07c0,x
        inx
        cpx #39
        bne left
        ldy next
        lda text,y
        bne put
        tay                 ; end: start again
        lda text
put:    and #$3f            ; PETSCII to screen code (upper case, digits, punctuation)
        sta $07e7
        iny
        sty next
        jmp $ea31
fine:   .byte $c7
next:   .byte 0
text:   .text "HELLO FROM THE BOTTOM LINE ...   " ; at most 255 characters
        .byte 0
```

## 4. Collision
| Method | Use | Limits |
|---|---|---|
| `$D01E` sprite-sprite, `$D01F` sprite-background | prefilter for the 8 hardware sprites | bits stay set until the register is read, and the read clears them: read once per frame and keep the copy; bit = hardware sprite, not virtual; in multicolour text and bitmap modes, background pixels `%01` do not collide (Bauer 3.8.2); collisions are pixel-exact, so hitboxes smaller than the shape need software | <!-- A:GDEV-052 A:GDEV-053 -->
| Software bounding box | player vs enemies, bullets | compare high bytes or use tables |
| Tile lookup | player vs walls/platforms | cell = ((x-24)>>3, (y-50)>>3) for sprite coordinates on a 40x25 screen; read the map/screen byte, look up a flag table (solid, ladder, deadly) | <!-- A:GDEV-054 -->
- 8-bit overlap trick: a 256-byte table `ok[d]` indexed by `(x1-x2)` (unsigned wrap) returns 1 when |dx| < width; page-aligned. The wrap makes a real distance above 256 minus the width look like a small negative one (false overlap), so keep the compared coordinates within a range of at most 256 minus the width. Test dx then dy. <!-- A:GDEV-055 -->
- Sprite coordinates: X 24-343 covers the 320 pixels of the text area, Y 50-249 its 200 lines (a sprite with Y = 50 starts in line 51, the first text line with RSEL = 1; Bauer 3.8.1, 3.9); X above 255 needs the sprite's bit in `$D010`. <!-- A:GDEV-056 -->
- Check collisions in the main loop after movement, not in the IRQ; use the hardware flags only to prefilter.

## 5. Input: read the joystick, act only on a new button press (fire button, edge, debounce)
Joystick port 2: `$DC00`, port 1: `$DC01`; bits 0-4 = up, down, left, right, fire; 0 = pressed. <!-- A:GDEV-057 -->
```
        lda $dc00         ; port 2
        eor #$ff          ; 1 = pressed
        and #$1f
        sta joy_cur
        eor joy_prev      ; changed bits
        and joy_cur       ; newly pressed this frame (edge)
        sta joy_edge
        lda joy_cur
        sta joy_prev
```
- Read once per frame at a fixed point (frame start). Use `joy_edge` for menu moves and jumps, `joy_cur` for movement; for auto-repeat count frames held. <!-- A:GDEV-060 -->
- Port 1 (`$DC01`) shares lines with the keyboard matrix: a pressed key reads as joystick-1 input, and joystick 1 reads as key presses. Use port 2 for the main player; before reading port 1, write `$FF` to `$DC00` so no keyboard column is selected. <!-- A:GDEV-058 -->
- Keyboard in games: scan the matrix (write a column mask to `$DC00`, read rows from `$DC01`) once per frame; the KERNAL's current-key byte `$CB` (64 = no key) is updated only while the KERNAL IRQ runs. Use KERNAL `GETIN` (`$FFE4`) in menus and name entry. With three keys pressed at the corners of a rectangle in the matrix, the fourth corner also reads as pressed. <!-- A:GDEV-062 A:GDEV-063 A:GDEV-059 -->
- Accept joystick and keyboard together.
- Testing: `c64_input` `joystick` drives the game from the bridge; physical matrix injection (`machine:input`) is availability-dependent, check `c64://platform/status`. <!-- A:GDEV-064 -->
- Paddles: `$D419` (POTX) and `$D41A` (POTY) read 0-255 for the pair selected by `$DC00` bits 7-6 (`%01` port 1, `%10` port 2); stop the KERNAL keyboard IRQ while reading; fire buttons are bits 2 and 3 of `$DC00`/`$DC01` (Mapping `$D419`). <!-- A:GDEV-061 -->

## 6. Music and sound effects
- To play a tune in the background while your program runs, call its play routine from your raster interrupt. PSID files (GoatTracker and SID-Wizard export them) carry load, init and play addresses (`c64://sound/sid/file-format`). Load the player at its load address; call `init` once with the song number minus one in A (`$00` = song 1); call `play` once per frame from the raster IRQ at a fixed line. A play address of `$0000` means the tune installs its own interrupt: do not call it (`SID_file_format.txt` "initAddress", "playAddress"). <!-- A:GDEV-065 A:GDEV-066 -->
- Reserve the player's zero page and RAM range in the memory map first. A player at `$A000-$BFFF` needs BASIC off: LORAM = 0 or HIRAM = 0 (`$01` = `$36` or `$35` when the player writes SID or VIC registers; `$34` also hides I/O, so `$D400` would be RAM and the player silent). <!-- A:GDEV-067 -->
- Speed: a tune written for PAL runs 19.4 % fast on an NTSC 6567R8 machine (59.826 / 50.125 frames per second). On the 6567R8 skip one call in six (49.86 calls per second, 0.5 % slow). The 6567R56A (64 x 262 cycles, 60.99 frames per second) runs it 21.7 % fast, and the same skip pattern leaves 50.8 calls per second (1.4 % fast), so a game that supports the R56A needs its own pattern: <!-- A:GDEV-068 A:GDEV-069 A:GDEV-071 A:GDEV-072 A:GDEV-708 -->
```
        dec tick
        bpl +
        lda #5
        sta tick
        bne skip          ; skip this frame's play call
+       jsr play          ; (tick counts 5..0, so one in six frames is skipped)
skip:
```
  A song whose PSID `speed` bit is 1 expects `play` from a CIA 1 timer A interrupt at the rate its `init` sets (60 Hz default); call it from that interrupt, not from the raster IRQ (`SID_file_format.txt` "speed"). <!-- A:GDEV-073 -->
- SFX on one SID: dedicate voice 3. After `jsr play` each frame, if an effect is active write its frequency/pulse/ADSR/control to `$D40E-$D414` from a table (one step per frame); at its end write control with gate off and the player retakes the voice at its next note. A priority byte stops a weak effect cutting a strong one. Or use a player with built-in SFX. <!-- A:GDEV-074 -->
- Volume `$D418` is shared and also holds filter mode: write it once per frame in one place. <!-- A:GDEV-075 -->
- The SIDSource game build saves `$01`, sets it to `$36` (I/O and KERNAL ROM visible, BASIC off) while `init`, `play`, `stop` and `sfx` run (all four entries), and restores it on return. In a game that runs with `$01` = `$35` (templates A and C of `c64://gamedev/architecture`), an interrupt taken in that window uses the ROM vectors. An NMI (RESTORE key) enters the KERNAL at `$FE43` and jumps through `$0318`, which a KERNAL-off game does not set: point `$0318` at an `rti` (or the game's NMI handler) before the first call of any entry, `init` included. A maskable IRQ enters the KERNAL through `$FFFE` and `$0314`: when `stop` or `sfx` run outside the raster handler, wrap the call in `SEI`/`CLI`, unless `$0314` also leads to the game's handler. The routines do not change the interrupt flag. <!-- A:GDEV-710 A:GDEV-567 -->
  Wrap `init` in `SEI`/`CLI` always, also for a song change: a `play` call from an interrupt inside `init` can corrupt the new song. <!-- A:SWV-300 -->
  After `stop` do not call `play` until the next `init`: `play` continues the song and turns the volume on again. <!-- A:SWV-303 -->
- MODERN, several SIDs: the address map, the `.cfg` that places the chips, detection and mixing are in `c64://ultimate/multisid`; read it before writing to any address above `$D41F`. Without that setup play one SID at `$D400`. Digitised audio from the REU: `c64://ultimate/reu`.
**Seen in:** Tetris C64 (`LoadSid`, init/play from frame code), Tony (player in `$A000-$BFFF`), Oscar64 `sidfx` sound effects.

## 7. Random numbers <!-- A:GDEV-077 -->
```
rnd:    lda seed          ; 8-bit Galois LFSR, period 255; seed must not be 0
        asl
        bcc +
        eor #$1d
+       sta seed
        rts
```
- Seed from something unpredictable at the first fire press: `$D012` XOR a free-running CIA timer low byte, or the frame counter when the player pressed a key. <!-- A:GDEV-076 -->
- SID noise as a hardware source: voice 3 frequency `$D40E/$D40F = $FFFF`, control `$D412 = $80` (noise, gate off), read `$D41B` (upper 8 bits of oscillator 3). Voice 3 then cannot play music; set `$D418` bit 7 to disconnect it from the output (Mapping `$D41B`). <!-- A:GDEV-078 A:GDEV-079 -->

## 8. PAL / NTSC timing
- Detect once at start. Quick: KERNAL byte `$02A6` (1 = PAL, 0 = NTSC), set by the KERNAL at reset (Mapping `$02A6`). From the line count: PAL 6569 has 312 lines (highest line `$137`, so `$D012` reaches `$37` with bit 8 set); NTSC 6567R8 263 lines (`$106`), 6567R56A 262 lines (`$105`) (Bauer 3.4). <!-- A:GDEV-080 A:GDEV-081 A:GDEV-005 A:GDEV-082 -->
```
detect: lda $d011
        bpl detect        ; wait until raster line >= 256
chk:    lda $d012
        cmp #$10
        bcs is_pal        ; saw a line number >= 272
        bit $d011
        bmi chk           ; still above line 255
        lda #0            ; wrapped to line 0: NTSC
        rts
is_pal: lda #1
        rts
```
- Consequences: frame budget (architecture), music speed (above), bottom-border IRQ lines, sprite Y ranges, colours, game speed (frame counters scaled by a speed table). <!-- A:GDEV-083 -->
- MODERN: the Ultimate setting `System Mode` takes `PAL`, `NTSC`, `PAL-60`, `NTSC-50`, `PAL-60/L`, `NTSC-50/L` (measured U64, C64U; Elite II not): detect at run time, never from the product name. `c64://ultimate/hardware`. <!-- A:GDEV-126 -->

## 9. Compression
- Exomizer: `sfx sys` packs a whole PRG, `mem` packs raw streams with the in-game `exodecrunch` routine (from the Exomizer 2.0 manual `exo20info.txt`; the 3.x options are not verified). Use Exomizer (`c64://gamedev/tools`). RLE and tile dictionaries decode in a single pass over the output. <!-- A:TCH-030 -->
- Compress level maps, title bitmap, music, text; never per-frame data or hot-path code. Show a screen while a large file decrunches, or unpack the next level while the current one plays.
- MODERN: REU preload or UCI loads avoid decrunch time; compress only for disk or cartridge release. Commands: `c64://gamedev/toolchain`.
**Seen in:** Tony (Exomizer `mem` parts plus `sfx sys`), SquareDoom (disk loader and packed parts).

## 10. MODERN start-up checks (Ultimate only)
Run on the text screen before any raster trick; on failure print a message naming the setting to change and fall back (1 MHz path or refuse). Never decide from the product name. Register details: `c64://ultimate/hardware`.
1. Turbo registers: `lda $d031 / cmp #$ff / beq no_regs`. `$FF` means "registers not present", not "1 MHz": in `Manual` the CPU runs at `CPU Speed` and no program can force 1 MHz. On that branch run the speed probe (step 3) and refuse cycle-exact effects when it returns more than the 1 MHz result. After a reset and before any write, `$D031` reads `$00` when `Turbo Control` is the registers mode (`U64 Turbo Registers` on U64, `C64U Turbo Registers` on C64U) or `TurboEnable Bit`, also with Badline Timing Disabled; `$D030` reads `$FF` in the registers mode and `$FE` in `TurboEnable Bit`; `$D031` reads `$FF` in `Off` and `Manual` (Ultimate 64 Elite, firmware 3.15a, 2026-11-20; also C64 Ultimate 1.2.1). A stock C64 or VICE also gives `$FF`: `$D031` is an unused VIC-II address there (Bauer 3.2). Then `lda #$0f / sta $d031` selects speed index 15: 48 MHz on Ultimate 64 / Elite (MK1), 64 MHz on Elite II and C64U (index 14 is 48 MHz there) (`u64/u64_config.cc:324-325`; the C64U source is not public, so its mapping is assumed to be the Elite II's, not verified); `$8f` also suppresses bad line and sprite stalls (measured). <!-- A:GDEV-084 A:GDEV-085 A:GDEV-086 A:GDEV-087 A:GDEV-088 -->
2. The 1 MHz hold ended about 2.6 s after a `run_prg` start and about 4.2 s after a reset (from the jiffy clock start; measured on the U64 and C64U, 2 and 1 starts per device; no source specifies the window). In each attempt write `$D031` (index 15, bit 7 as wanted), then run the probe, every 0.2 s at most 25 times (5 s), until two probes in a row agree on a fast result; if it never gets fast, run at 1 MHz. The bench program `turbo-window.asm` rewrote `$D031` in every attempt, so a single write made during the hold is not shown to persist. <!-- A:ULT-202 A:GDEV-800 -->
3. Speed probe: counts passes of a 14-cycle loop through one line without bad lines, interrupts off. It returned 4 at 1 MHz in VICE 3.10. On Ultimate 64 Elite it returned 4 in 20 of 20 runs at 1 MHz, 8 or 9 at 2 MHz, 17 or 18 at 4 MHz, 141 or 142 at 32 MHz and 196 or 197 at 48 MHz (firmware 3.15a; 32 MHz values 2026-12-10, the others 2026-11-20). On a C64 Ultimate (firmware 1.2.1, 2026-11-20) it returned 4, 8 or 9, 17 or 18, 201 at 48 MHz and `$FF` (saturated) at 64 MHz (80 samples per speed). The values at 32 and 48 MHz differ between the models (U64 141-142 / 196-197, C64U 144 / 201), so do not compare against fixed numbers above 4 MHz; compare against the 1 MHz result. More than 4 means a faster CPU. It does not give MHz: time a longer loop against CIA2 (`c64://ultimate/hardware`, "Measuring speed"). <!-- A:GDEV-091 A:GDEV-092 A:GDEV-094 A:GDEV-095 A:GDEV-096 A:GDEV-007 -->
```
speed:  lda #$fa
-       cmp $d012           ; line $FA: below the last badline ($F7)
        bne -
w:      cmp $d012           ; wait until the line changes: line $FB starts
        beq w
        tax
        inx                 ; X = $FB
        lda #0
        sta cnt             ; cnt: one zero-page byte
l:      inc cnt
        beq full            ; wrapped: saturate
        cpx $d012
        beq l
        lda cnt
        rts
full:   lda #$ff
        rts
```
4. UCI: `lda $df1d / and #$7f / cmp #$49`: the command interface returns `$C9`, or `$49` while its IRQ is active, only when `Command Interface` is enabled (`fpga/io/command_interface/vhdl_source/command_protocol.vhd:99`; not measured on the U64E2). REU: presence, size probe and level load in `c64://ultimate/reu`. SIDs: `c64://ultimate/multisid`. <!-- A:UCI-019 A:UCI-009 -->
5. Optional devices, checked the same way and reported by setting name: Ultimate Audio sampler (`Map Ultimate Audio $DF20-DFFF`; probe and use: `c64://ultimate/streaming`) and ACIA modem (`ACIA (6551) Mapping`; address, IRQ or NMI choice and the `SEI` pitfall: `c64://ultimate/networking`). <!-- A:GDEV-098 -->

## 11. Bitmap and multicolour modes
Mode bits: `$D011` bit 5 BMM, `$D016` bit 4 MCM, `$D011` bit 6 ECM = 0 (Bauer 3.7.3). <!-- A:GDEV-099 -->
| Mode | BMM, MCM | Pixels | Colour of bit pattern |
|---|---|---|---|
| Multicolour text | 0, 1 | 4x8 per character whose colour RAM bit 3 is 1; others stay hires in colours 0-7 | `00` `$D021`, `01` `$D022`, `10` `$D023`, `11` colour RAM bits 0-2 | <!-- A:GDEV-100 -->
| Standard bitmap | 1, 0 | 320x200, colours per 8x8 cell | `0` screen byte bits 0-3, `1` screen byte bits 4-7 | <!-- A:GDEV-101 -->
| Multicolour bitmap | 1, 1 | 160x200, pixels twice as wide | `00` `$D021`, `01` screen bits 4-7, `10` screen bits 0-3, `11` colour RAM bits 0-3 | <!-- A:GDEV-102 -->
- Memory: the bitmap is 8 KB at bank offset `$0000` or `$2000` (`$D018` bit 3); the screen matrix (cell colours) at `$D018` bits 4-7 x `$400`. In banks 0 and 2 the character ROM image at offset `$1000-$1FFF` hides that RAM, so the bitmap goes to `$2000` there. <!-- A:GDEV-103 A:GDEV-104 -->
- Setup, bank 0, colours at `$0400`, bitmap at `$2000`: <!-- A:GDEV-113 -->
```
        lda #$3b          ; $D011: BMM, DEN, RSEL, YSCROLL 3 (RST8 0)
        sta $d011
        lda #$18          ; $D016: MCM, CSEL (use #$08 for hires bitmap)
        sta $d016
        lda #$18          ; $D018: screen $0400 (1 x $400), bitmap $2000 (bit 3)
        sta $d018
```
- Layout: 8 consecutive bytes form one 8x8 cell, cells run left to right, 40 per row (320 bytes per cell row). Hires byte for (x, y): `base + 40 * (y AND 248) + (y AND 7) + (x AND 504)`, bit `7 - (x AND 7)` (leftmost pixel = bit 7). Multicolour (x = 0-159): byte `base + 40 * (y AND 248) + (y AND 7) + 2 * (x AND 252)`, bit pair `(3 - (x AND 3)) * 2` upwards. <!-- A:GDEV-114 -->
- Clear the bitmap (8000 bytes) and set the 1000 screen bytes (and colour RAM for multicolour) before turning the mode on, or blank the screen (`$D011` bit 4 = 0) while you do.

## 12. Multiply and divide (unsigned, shift-and-add)
All operands are zero-page bytes (`f1`, `f2`; 16-bit `m1`, `m2`, `dvd`, `dvs`, `rem`; 32-bit `prod`), low byte first; choose free bytes from `c64://gamedev/architecture` section 4. Decimal mode must be off (`cld`). X is used as the loop counter and ends at 0; Y is not touched. Local labels `_x` are 64tass style.
| Routine | Bytes | Cycles (with `rts`, without `jsr`) | Divide by zero |
|---|---|---|---|
| `mul8` 8x8 -> 16 | 18 | 134-166 | - | <!-- A:GDEV-116 -->
| `mul16` 16x16 -> 32 | 39 | 623-927 | - | <!-- A:GDEV-117 -->
| `div8` 8/8 | 19 | 158-174 | quotient `$FF`; test the divisor first | <!-- A:GDEV-118 A:GDEV-120 -->
| `div16` 16/16 | 44 | 655-1007 | quotient `$FFFF`; test the divisor first | <!-- A:GDEV-119 A:GDEV-120 -->
Verified by `test/knowledge/gdevTechniquesCode.test.mjs`: the code blocks below are assembled with 64tass 1.60 and run on the 6502-toolkit CPU emulator against exact results for all 65,536 input pairs of `mul8` and `div8`, and for all pairs of 12 edge values plus 4,000 pseudo-random pairs of `mul16` and `div16`; byte counts and cycle ranges are the extremes of those runs. Alternative for many 8x8 products: a table of squares, a*b = f(a+b) - f(a-b) with f(n) = floor(n*n/4) (arithmetic identity; no routine given). <!-- A:GDEV-121 A:GDEV-122 -->
```
; 8 x 8 -> 16 unsigned. In: f1, f2. Out: A = high byte, f1 = low byte. f2 kept.
mul8    lda #0
        ldx #8
        lsr f1
_m8     bcc _m8n
        clc
        adc f2
_m8n    ror a
        ror f1
        dex
        bne _m8
        rts
; 16 x 16 -> 32 unsigned. In: m1, m2. Out: prod..prod+3. m1 destroyed, m2 kept.
mul16   lda #0
        sta prod+2
        sta prod+3
        ldx #16
_m16    lsr m1+1
        ror m1
        bcc _m16n
        lda prod+2
        clc
        adc m2
        sta prod+2
        lda prod+3
        adc m2+1
        sta prod+3
_m16n   ror prod+3
        ror prod+2
        ror prod+1
        ror prod
        dex
        bne _m16
        rts
; 8 / 8 unsigned. In: f1 = dividend, f2 = divisor. Out: f1 = quotient, A = remainder.
div8    lda #0
        ldx #8
        asl f1
_d8     rol a          ; partial remainder < 128 before ROL: no carry out
        cmp f2
        bcc _d8n
        sbc f2          ; C = 1 here: quotient bit 1
_d8n    rol f1
        dex
        bne _d8
        rts
; 16 / 16 unsigned. In: dvd, dvs. Out: dvd = quotient, rem = remainder. dvs kept.
div16   lda #0
        sta rem
        sta rem+1
        ldx #16
_d16    asl dvd
        rol dvd+1
        rol rem
        rol rem+1      ; remainder < $8000 before ROL: no carry out
        lda rem
        cmp dvs
        lda rem+1
        sbc dvs+1
        bcc _d16n
        lda rem
        sbc dvs
        sta rem
        lda rem+1
        sbc dvs+1
        sta rem+1
        inc dvd
_d16n   dex
        bne _d16
        rts
```

## 13. Open side border and FLI (demo effects)
Both start from the routine "Stable raster" of section 1, at 1 MHz. Run on VICE only. <!-- A:GDEV-831 A:GDEV-832 -->

### Open side border with a sprite in it, PAL
The code takes the place of the comment line at `stable`, with `LINE = 248`: it opens the bottom border and, for the 21 lines of sprite 0 with Y = 251, both side borders. Set `$D015` to 1. In the right border a sprite 0 shows up to X 361, where the VIC fetches its next line: with X 338 all of it is visible. <!-- A:GDEV-831 -->
```asm
        lda #$13          ; line 250: RSEL 0 keeps the bottom border open
        sta $d011
        ldy #22           ; the 21 sprite lines and the end of the last one
        ldx #19
delay:  dex
        bne delay
        nop
        nop
        nop
side:   dec $d016         ; cycle 56: CSEL 0. Sprite DMA does not stop the two write cycles of DEC
        inc $d016         ; CSEL 1 again
        ldx #8
pause:  dex
        bne pause
        nop
        dey
        bne side          ; 60 cycles: 63 of a line less 3 for sprite 0
        lda #$1b          ; RSEL 1 for the next frame
        sta $d011
```
- `$D016` must hold CSEL 1 before (`$C8`). The loop must stay inside one page and outside bad lines (lines 48-247). Another set of sprites changes the 60 cycles: measure with a checkpoint at `side`, which must show `CYC` 50 in every line. <!-- A:GDEV-831 -->

### FLI: new colours in every line of a hires or multicolour bitmap, PAL
Writing the line's own YSCROLL to `$D011` in cycle 14 makes each line a bad line, and `$D018` selects one of 8 screens for its colours. Use VIC bank 1: screens at `$4000`, `$4400` to `$5C00`, bitmap at `$6000`. Raster line L takes its colours from screen (L - 51) AND 7. `LINE` is 46; `$D011` is `$3B` and `$D018` is `$08` at that time. <!-- A:GDEV-832 -->
```asm
        ldy #39           ; to line 52; the bad line 51 stops the CPU on the way
fwait:  dey
        bne fwait
        nop
        nop
        nop
        ldx #52
fli:    lda tab18,x
        sta $d018
        lda tab11,x
        sta $d011         ; cycle 14; the CPU goes on in cycle 55
        inx
        cpx #248          ; the last possible bad line is 247
        bne fli           ; 23 cycles: 9 behind the bad line and 14
        lda #$3b          ; as in line 51 of the next frame
        sta $d011
        lda #$08
        sta $d018
```
Tables, each at the start of a page (`tab18 = $3000`, `tab11 = $3100`), filled once:
```asm
fill:   ldx #52
ftab:   txa
        and #7
        ora #$38
        sta tab11,x
        txa
        sec
        sbc #51
        and #7
        asl a
        asl a
        asl a
        asl a
        ora #$08
        sta tab18,x
        inx
        bne ftab
        rts
```
- The three left columns show light grey for set and clear pixels, because the VIC reads `$FF` there: plan the picture without them. Lines 248-250 repeat the colours of line 247. No sprite DMA may fall into lines 51-247. <!-- A:GDEV-832 -->
- NTSC (65 cycles): one `nop` more in the loop and four more before `ldx #52`. <!-- A:GDEV-832 -->
