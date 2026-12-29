# C64 Game Toolchain, Build, Test and Reference Games

**Summary:** Pick one assembler or compiler, keep every address in one include file, build PRG/D64/CRT with a Makefile, pack with Exomizer, test in VICE first and on hardware second through c64bridge. MODERN releases add a `.cfg` and an REU image.
**Read when:** setting up a game project, choosing a language, producing release files (PRG, D64, CRT, `.cfg`, `.reu`).

Sources: the tools' own files and manuals (versions named per row; pinned in `doc/knowledge/sources.md`), firmware `1541ultimate@8094c1661` (GideonZ/1541ultimate master, 2026-12-03; paths below `software/`), VICE 3.10 source, and measurements on an Ultimate 64 Elite, firmware reported as 3.15a, and a C64 Ultimate, firmware 1.2.1, 2026-11-20.

## 1. Assemblers and compilers (assembly, C)
Default: assembly through `c64_project` with `toolchain: "64tass"` (`upload_run_asm` only for a single-file snippet, `ca65` only if the project already has ca65 or cc65 code, `builtin` when no external assembler is installed); C through Oscar64 (`toolchain: "oscar64"`; cc65 only if the project already uses it or needs a cc65-only library, llvm-mos only if C++ with LLVM is required; cc65, llvm-mos and Prog8 build on the command line, then `run_prg` with `symbolsFile`). Other tools and libraries: `c64://gamedev/tools`.
| Tool | Language | Trade-off | Source |
|---|---|---|---|
| KickAssembler 5.x | asm + script language | macros, segments, `.errorif`, `LoadSid()`, `BasicUpstart2`, `-showmem` memory map; runs on Java; distributed as a jar (reference manual; it does not state its version) | https://theweb.dk/KickAssembler | <!-- A:TCH-022 -->
| ACME | asm | macros, no script language; `-f cbm` writes a PRG with load address (the command-line default format is `plain`, without one); checked on the 2019 source mirror (release 0.96 series), later releases not checked | https://sourceforge.net/projects/acme-crossass/ | <!-- A:TCH-023 A:TCH-024 -->
| 64tass 1.60 | asm | macros, `-l` label file, `-L` listing, `--cbm-prg` PRG with load address, `-Wall` warnings; `c64_project` runs it without `-a`, unless the manifest option `ascii` is true or a comment in the entry has a command line with `-a` (`; 64tass -a main.asm`), so write text in capitals: `.text "HELLO"` gives PETSCII, after `.enc "screen"` screen codes; lower case gives graphics characters | https://tass64.sourceforge.net | <!-- A:TCH-002 A:TCH-002c -->
| ca65/cc65 | asm + C | linker configurations per target (`cfg/c64.cfg`) | https://cc65.github.io |
| Oscar64 (GPL-3.0) | C/C++ | C64 libraries in `include/c64`: `rasterirq.h` (IRQ chain), `sprites.h` (`vspr_*` virtual sprites), `memmap.h`, `reu.h`, `joystick.h`; overlays. Declare hardware registers and variables shared with interrupts `volatile`, a `$01` bank switch `volatile __memmap`; `__asm volatile {}` stops the optimiser changing that block (`oscar64.md` "volatile", "inline assembler") | https://github.com/drmortalwombat/oscar64 | <!-- A:TCH-025 A:TCH-026 -->
| llvm-mos | C/C++ (LLVM) | not verified in this audit; `mos-c64-clang`; writes an ELF file beside the PRG (README example `hello.elf`) | https://github.com/llvm-mos/llvm-mos-sdk | <!-- A:TCH-027 -->
| c64bridge `upload_run_asm` | asm | no installation; a source that needs more of 64tass is assembled with an installed 64tass; data, fill, align, `.if`, `.include`, `.incbin`, macro and repeat directives in ca65, 64tass, ACME and Kick Assembler spellings; `.segment` is accepted (each segment has its own program counter; ranges are checked only by `c64_project` with the built-in toolchain); anonymous `+` and `-` labels work outside macro and repeat bodies, within one file (`src/tools/translation/assembler.ts` adds them, `<>` and `.null` to `6502-toolkit` 0.10.0; see its `doc/syntax.md` in `node_modules/6502-toolkit`) | built in | <!-- A:TCH-019 A:TCH-020b -->
| c64bridge `c64_project` | asm | Assembly projects: default `c64_project` toolchain `64tass`; use `toolchain: "ca65"` (ca65 and ld65; `C64BRIDGE_TOOL_CA65` and `C64BRIDGE_TOOL_LD65` for non-PATH installs) only if the project already uses ca65/cc65 sources or ld65 configs; cc65 C is not supported yet. Options: `units` (manifest sources, default the entry), `config` (project ld65 config; it must emit the load address itself and may write output only through `file = %O`), `defines`, `cpu` (`6502` or `6502X`); without `config` the manifest segments become the ld65 memory areas | built in | <!-- A:TOOL-905 -->
| c64bridge `c64_project` | C | C: default `oscar64`; cc65 C is not built by `c64_project`: build it on the command line. `toolchain: "oscar64"` compiles the manifest entry (`.c`, or `.cpp` with `-pp`) with `oscar64 -n -g` (`C64BRIDGE_TOOL_OSCAR64` for a non-PATH install). Options: `optimize` (`O0`, `O1`, `O2`, `O3`, `Os`; default: the compiler default) and `defines`. Quoted `#include`, `#pragma compile("file.c")` and `#embed` must name files inside the project with string literals. The heap and stack of the program count as used RAM, so the manifest segments must cover them (the default `code` segment, `$0801-$9FFF`, does) | built in | <!-- A:TOOL-906 -->
Write IRQ chains, the multiplexer, the scroll copy and the music call in assembly; game logic may be assembly or C. Pin tool versions in the build. KickAssembler is a separate download: read its licence before bundling the jar.

### Complete C program (Oscar64): joystick, sprite, raster interrupts
A sprite that the joystick in port 2 (`$DC00`) moves, and two raster interrupts that split the border colour. <!-- A:TCH-111 -->
```c
#include <c64/joystick.h>
#include <c64/rasterirq.h>
#include <c64/sprites.h>
#include <c64/vic.h>

char * const Screen = (char *)0x0400;
char * const Shape = (char *)0x0340;   // sprite block 13; $033C-$03FB is the tape buffer

RIRQCode top, bottom;

int main(void)
{
    int x = 172;                       // visible: 24 to 320
    char y = 140;                      // visible: 50 to 229

    for (char i = 0; i < 63; i++) Shape[i] = 0xff;
    spr_init(Screen);
    spr_set(0, true, x, y, 13, VCOL_YELLOW, false, false, false);

    rirq_init_kernal();                // the KERNAL keyboard scan and clock go on
    rirq_build(&top, 1);
    rirq_write(&top, 0, &vic.color_border, VCOL_LT_BLUE);
    rirq_set(0, 40, &top);             // slot 0 fires one line below line 40
    rirq_build(&bottom, 1);
    rirq_write(&bottom, 0, &vic.color_border, VCOL_RED);
    rirq_set(1, 200, &bottom);
    rirq_sort();
    rirq_start();

    for (;;)
    {
        rirq_wait();                   // once per frame, after the last raster interrupt
        joy_poll(0);                   // 0 = control port 2, 1 = control port 1
        x += joyx[0];
        y += joyy[0];
        if (x < 24) x = 24; else if (x > 320) x = 320;
        if (y < 50) y = 50; else if (y > 229) y = 229;
        spr_move(0, x, y);
        spr_color(0, joyb[0] ? VCOL_WHITE : VCOL_YELLOW);
    }
}
```
Build it with `c64_project` `toolchain: "oscar64"`, or on the command line with `oscar64 -n -g -o=main.prg main.c`, and start `main.prg` with `c64_program` `run_prg`. The program returns to the loop for each frame, so keep the work of one pass below one frame. <!-- A:TCH-111 -->

### C compiler runtime facts (cc65, Oscar64, llvm-mos)
Read from each project's own files: cc65 `cc3c40c` (`doc/cc65-intern.sgml`, `doc/c64.sgml`, `cfg/c64.cfg`, `libsrc/c64/crt0.s`) and Oscar64 `f38a1f2` (`oscar64.md`, `include/crt.c`, `oscar64/MachineTypes.cpp`) were re-read on 2026-12-03. The llvm-mos column (llvm-mos-sdk `555253f`: `mos-platform/c64/link.ld`, `c64/clang.cfg`, `commodore/commodore.ld`, `commodore/save-basic.S`; llvm-mos `ae72e49`: `MOSCallingConv.td`) was not re-read (sources unavailable) and is not verified. Re-check after a version change.
| | cc65 (`-t c64`) | Oscar64 (`.prg` target) | llvm-mos (`mos-c64-clang`; not verified) |
|---|---|---|---|
| Zero page | Runtime uses `$02-$1B` (26 bytes: `c_sp`, `sreg`, `regsave`, `ptr1-4`, `tmp1-4`, 6-byte `regbank`), the whole `ZP` area of `c64.cfg`; extra `.zeropage` data needs a `.cfg` with a larger `ZP` | `$02` Y spill, `$03-$0C` mul/div/float work, `$0D-$18` function arguments, `$19-$1A` bytecode instruction pointer, `$1B-$1E` accumulator, `$1F-$20` address register, `$23-$24` stack pointer, `$25-$26` frame pointer, `$43-$52` caller-saved, `$53-$8F` callee-saved (default layout, `MachineTypes.cpp:3-15`; with `-xz` the registers move, `Compiler.cpp:61-90`; the manual's layout is "not yet final"). `__zeropage` globals go to region `zeropage`, `$00F7-$00FF` by default and `$0080-$00FF` with `-xz` (`oscar64/Compiler.cpp:575-582`); they are not initialised. `-xz`: more zero page, no return to BASIC | Imaginary registers `__rc0-__rc31` at `$02-$21`; zero-page variables `$22-$8F` (`-mlto-zp=110`); `$90-$FF` (KERNAL) untouched | <!-- A:TCH-013 A:TCH-016 -->
| Calling convention | Default `fastcall`: rightmost argument in A (low), X (high), `sreg` (bytes 2-3); the others pushed on the C stack (`c_sp`) left to right. Return in A/X/`sreg`; an 8-bit return must also set X to the high byte. Callee removes its arguments. Free in asm: Y, `tmp1-4`, `ptr1-4`, `regsave`, unused `sreg`; keep `regbank`. Variadic = `cdecl`, Y = bytes pushed | Chosen per function by the global analyser; parameters and locals on a static stack built from the call graph (recursion forces the dynamic stack). Inline asm reads locals and parameters by name but cannot change them. `__interrupt` saves the zero-page registers it uses; `__hwinterrupt` also saves A/X/Y and ends with `RTI` | Bytes go to A, X, then `__rc2-__rc15`; pointers first to `__rs1-__rs7` (register pairs); the rest on the soft stack. Return values use the same order. Caller-saved: A, X, Y, flags, `__rs1-__rs9`; callee-saved: `__rs0` (soft stack pointer), `__rs10-__rs15`. Variadic arguments always on the soft stack; structs passed by pointer | <!-- A:TCH-028 -->
| Linker configuration | `c64.cfg`: load address `$0801`, 13-byte `HEADER` (BASIC `SYS` stub), `MAIN` up to `__HIMEM__` = `$D000`, C stack `__STACKSIZE__` = `$800` below it. Assembly only: `-C c64-asm.cfg` (`--start-addr $C000`; `-u __EXEHDR__` adds the stub). Label file: `cl65 -Ln` | `#pragma region(name, start, end, flags, bank, {sections})`, `section`, `code()/data()/bss()`, `stacksize` (default 4 KB), `heapsize` (1 KB). Default regions `startup` `$0801-$0900`, `bytecode` `$0900-$0A00`, `main` `$0A00-$A000`; up to `$D000` with `#pragma region(main, 0x0a00, 0xd000, , , {code, data, bss, heap, stack})` and `mmap_set(MMAP_NO_BASIC)`. Writes `.map`, `.asm`, VICE `.lbl` (`al 0801 .startup`, accepted as `symbolsFile`); `-d64=` builds a disk | GNU-ld script `link.ld`: RAM from `$0801`, length `$C7FF`; soft stack `__stack = $D000` growing down; `.basic_header` = `SYS` to `_start` | <!-- A:TCH-012 A:TCH-015 A:TCH-017 A:TCH-008 -->
| Startup and exit | `crt0.s`: saves `$01`, sets `$01` to (`$01` AND `$F8`) OR `$06` (BASIC off, KERNAL and I/O on), saves SP and the 26 zero-page bytes, sets `c_sp` to the end of `MAIN`, prints `CHR$(14)` (lower-case set), runs constructors, clears BSS, calls `main`. Exit restores zero page, SP and `$01` and returns to BASIC with the exit code in ST. IRQ: chains the `$0314` vector to `.interruptor` routines | `crt.c` `startup` (region `$0801-$0900`): saves SP, clears BSS (`-dNOBSSCLEAR` skips) and zero-page BSS (`-dNOZPCLEAR`), calls `main` | `.init.010`: `$00 = $2F`, `$01 = $3E` (BASIC off); soft stack from `__stack`; `main`. Default exit loops forever; link `-l:save-basic.o` to save `$02-$8F` and SP and return to BASIC (`$01 = $3F` at exit) | <!-- A:TCH-014 -->

## 2. Project layout
```
game/
  Makefile
  src/main.asm  src/irq.asm  src/sprites.asm  src/scroll.asm  src/music.asm  src/states/*.asm
  src/memmap.inc          ; every address, size and ROM/RAM choice; build asserts on overlaps
  assets/  charset.ctm  sprites.spd  tune.sid  level*.tmx
  tools/   convert.py     ; asset -> .bin/.asm at build time
  build/   game.prg game.d64 game.crt game.sym game.map
```
- Print a memory report at build time (`-showmem` in Kick, link map elsewhere); fail on overlap.
- Write a label file and pass it as `symbolsFile` to `c64_program` `run_prg`/`load_prg`; `c64_memory` (`read`, `write`, `disassemble`) and `c64_debug` (`create_checkpoint`, `wait_for_state`) then accept label names as addresses. Accepted formats: VICE `al C:0810 .name`, `name = $0810` (64tass, ACME; bare digits are decimal), KickAssembler `.label name=$0810`. <!-- A:GDEV-138 A:TCH-003 A:TCH-005 A:TCH-006 -->
- Label file per tool (each output format checked against `src/tools/translation/symbolRegistry.ts`): cc65 `cl65 -Ln build/game.sym` (VICE format); 64tass 1.60 `-l build/game.sym` (lines `start\t\t= $0810`); KickAssembler 5.x `-vicesymbols` (writes a `.vs` file in VICE format) or `-symbolfile` (writes `<source>.sym` with lines `.label start = $0810` inside `.namespace` blocks; manual 12.6 and 12.7); ACME `--vicelabels build/game.sym` (lines `al C:0810 .start`, ACME `src/symbol.c`; its `-l` list adds `+2`/`+3` suffixes and `!addr` prefixes that the parser skips); Oscar64 writes `<name>.lbl` (`al 0801 .startup`); llvm-mos writes no label file: convert the ELF with `llvm-nm game.elf | awk '{print $3 " = $" substr($1,5)}'`. <!-- A:TCH-003 A:TCH-005 A:TCH-006 A:TCH-007 A:TCH-008 -->

## 3. Makefile skeleton (64tass + Exomizer + c1541; tabs required)
```
AS   = 64tass
FLAGS = -Wall --cbm-prg -l build/game.sym -L build/game.lst
build/game.prg: src/*.asm src/memmap.inc | build
	$(AS) $(FLAGS) -o $@ src/main.asm
build/game.x.prg: build/game.prg
	exomizer sfx sys -o $@ $<
build/game.d64: build/game.x.prg
	c1541 -format "game,01" d64 $@ -write $< game
build:
	mkdir -p build
run: build/game.prg
	x64sc -autostart build/game.prg
```
- Kick: `java -jar KickAss.jar src/main.asm -o build/game.prg -symbolfile`. ACME: `acme -f cbm -o build/game.prg src/main.asm`. cc65: `cl65 -t c64 -o build/game.prg src/main.c`. llvm-mos: `mos-c64-clang -Os -o build/game.prg src/main.c`. Oscar64: `oscar64 -O2 -o=build/game.prg src/main.c` (`-d64=build/game.d64` adds a disk image). <!-- A:TCH-031 A:TCH-004 -->
- Exomizer (`exo20info.txt`, the 2.0 manual; `exo31info.txt` lists only the 3.1 changes, so 3.x behaviour of these options is not verified): `sfx sys` makes a self-decrunching PRG that jumps to the address of the `SYS` line it finds at the BASIC start; `mem -l none part.bin@0xADDR -o part.exo` writes plain crunched data (no load address) for the in-game decruncher `exodecrs/exodecrunch.s`, which decrunches backwards unless `DECRUNCH_FORWARDS` is set (from the header of the 3.x-era file, copyright 2002-2020, not the 2.0 manual). <!-- A:TCH-029 -->
- BASIC start stub at `$0801`: `10 SYS 2064` bytes `0B 08 0A 00 9E 32 30 36 34 00 00 00`; code starts at `$0810`. Kick: `BasicUpstart2(start)`. <!-- A:TCH-009 -->

## 4. Formats and packaging
| Output | How | Notes |
|---|---|---|
| `.prg` | `c64_disk` `build_image` for one `.bas` or `.asm` source; `c64_project` `build` for several files or C | 2-byte load address first; runs on all targets | <!-- A:TOOL-973b -->
| `.d64` | `c64_disk` `build_image` by default; `c1541` (VICE) in a build script or for D71, D81 and G64; `cc1541 -f game -w game.prg game.d64` (cc1541 README; MIT) only if sector interleave (`-s`) or directory art is needed | several files: see below | <!-- A:TCH-010 A:TCH-035 -->
| `.crt` | `c64_disk` `build_image` by default (8 KB, 16 KB, Magic Desk; see below); `cartconv -t <type> -i game.bin -o game.crt` (VICE 3.10) in a build script or for the other types of `cartconv --types`, for example EasyFlash | MODERN: cartridges that use `$DF00-$DF0A` collide with the REU registers while `RAM Expansion Unit` is enabled (default `Disabled`); `$DF20-$DFFF` overlaps Ultimate Audio while `Map Ultimate Audio $DF20-DFFF` is enabled (`c64://ultimate/reu`) | <!-- A:TCH-011 A:GDEV-139 -->
| `.sid` | tracker export | input for the player, not an output |
- Loaders: KERNAL `LOAD` (`$FFD5`) needs the KERNAL ROM and I/O banked in (`$01` = `$36` or `$37`); a fastloader (for example bitfire, `c64://gamedev/tools`) replaces it for real or emulated drives, per its own documentation. On Ultimate devices, UCI file reads and REU loads do not use the serial bus (pointer to `c64://ultimate/uci` and `c64://ultimate/reu` for the commands; the claim itself is not verified here). Disk handling from the bridge: `c64_disk`, `c64_drive`. <!-- A:TCH-036 -->
- Release set: `.prg` + `.d64` (+ `.crt`), `.cfg` and `.reu` for MODERN (section 7), checksums, README naming target and Ultimate settings.

### Disk image (D64) with several files or program parts

Call `c64_disk` with:

```json
{"op": "build_image", "path": "build/game.d64", "diskname": "GAME", "files": [{"path": "build/part1.prg"}, {"path": "build/part2.prg"}]}
```
In a build script, this line writes the same files:

```sh
c1541 -format "game,01" d64 build/game.d64 -write build/part1.prg part1 -write build/part2.prg part2
```
Lower-case names on the host are upper-case names on the C64. `LOAD"*",8` loads the first file after a reset, then `RUN`; part 1 loads and starts part 2 with the code in `c64://drive/spec#load-the-next-part`. <!-- A:TCH-108 -->

### Save a BASIC or assembly source as a PRG file or on a D64

`c64_disk` `build_image` tokenizes a `.bas` source and assembles an `.asm`, `.s` or `.a65` source. The ending of `path` selects a PRG file on the host or a disk image: <!-- A:TOOL-973b -->

```json
{"op": "build_image", "path": "build/menu.prg", "files": [{"path": "menu.bas"}]}
{"op": "build_image", "path": "build/menu.d64", "files": [{"path": "menu.bas"}, {"path": "game.asm"}]}
```

### Cartridge image (CRT) that starts by itself, 8 KB

A program assembled for `$0801` does not run from a cartridge: assemble it for `$8000-$9FFF`. The KERNAL jumps to the first vector at reset when it finds `CBM80` at `$8004`; the four calls do what it would have done itself. <!-- A:TCH-109 -->

```asm
* = $8000
        .word cold, warm    ; start at reset, RESTORE key
        .byte $c3,$c2,$cd,$38,$30   ; "CBM80"
cold:   stx $d016
        jsr $fda3           ; CIAs and SID
        jsr $fd50           ; clear low memory, find the RAM size
        jsr $fd15           ; KERNAL vectors
        jsr $ff5b           ; screen editor and VIC-II
        cli
        ldx #0
next:   lda text,x
        beq main
        jsr $ffd2
        inx
        bne next
main:   jmp main            ; your program
warm:   jmp $febc           ; RESTORE key: restore the registers and return
text:   .text "CARTRIDGE RUNS"
        .byte 0
        .fill $a000-*, $ff  ; cartconv needs a full ROM size
```
Call `c64_disk`: <!-- A:TCH-110d -->

```json
{"op": "build_image", "path": "build/cart.crt", "files": [{"path": "build/cart.prg"}]}
```
In a script:

```sh
cartconv -t normal -i build/cart.prg -o build/cart.crt -n cart
x64sc -cartcrt build/cart.crt
```
`c64_program` `run_crt` starts it on every backend. <!-- A:TCH-110 -->
Every variable of the program must be in RAM, not in a `.byte` line of the ROM: a write to the ROM is lost. That holds for the variables of the test hook as well: `c64://gamedev/test-hook#in-a-cartridge`. <!-- A:TCH-113 A:GDEV-812 -->
Pass its label file as `symbolsFile`: `run_crt` ends the labels of the program before it. <!-- A:TCH-110b -->
To test the cartridge on VICE with `c64_test`, call `run_crt` and `c64_vice` `snapshot_save`, then `run_scenario` with that file as `snapshot` and `program: { prgPath, symbolsFile }` of the assembled program. <!-- A:TCH-110c -->

### Cartridge image larger than 16 KB: Magic Desk bank switching
Default for 32 to 128 KB: the Magic Desk type, 4, 8 or 16 banks of 8 KB. A write to `$DE00` selects the bank at `$8000-$9FFF`, and reset selects bank 0. Bank 0 holds the program above; the other banks hold data. The routine that switches must not run in the ROM that it switches off, so it runs from RAM, with interrupts off, because an interrupt handler in bank 0 is switched off as well. <!-- A:TCH-112c --> In the source above replace the line `main:` with: <!-- A:TCH-112 -->
```asm
main:   lda #1
        jsr getbank         ; bank 1 is now at $4000-$5FFF
idle:   jmp idle            ; your program

getbank: php                ; A = bank: copies its 8 KB to $4000-$5FFF
        sei
        pha
        ldx #ramend-ram-1
copy:   lda ram,x
        sta $0340,x         ; tape buffer
        dex
        bpl copy
        pla
        ldx #32             ; pages
        ldy #0
        jmp $0340
ram:    sta $de00
from:   lda $8000,y
to:     sta $4000,y
        iny
        bne from
        inc $0340+from-ram+2
        inc $0340+to-ram+2
        dex
        bne from
        stx $de00           ; X = 0: back to bank 0
        plp
        rts
ramend:
```
Call `c64_disk` with the banks in order; each file begins a new bank, and missing banks are filled up with `$FF`: <!-- A:TCH-112b -->

```json
{"op": "build_image", "path": "build/game.crt", "files": [{"path": "build/cart.prg"}, {"path": "build/bank1.bin"}, {"path": "build/bank2.bin"}, {"path": "build/bank3.bin"}]}
```
In a script:

```sh
{ tail -c +3 build/cart.prg; cat build/bank1.bin build/bank2.bin build/bank3.bin; } > build/all.bin
cartconv -t md -i build/all.bin -o build/game.crt -n game
```
For `cartconv` each bank file has exactly 8192 bytes, and `all.bin` 32, 64 or 128 KB; `cartconv` refuses other sizes. <!-- A:TCH-112 -->

## 5. Asset tools
Sprites, fonts, tiles and editor files: `c64_graphics` converters and `import`; music and effects: SIDSOURCE `c64_sidsource` `compile` (`c64://gamedev/workflow#4`); other tools: `c64://gamedev/tools`. Convert at build time; commit sources. PCM for the sampler: `c64_sound` `convert_sample`; Upic pictures: `c64_graphics` `convert_upic`; data layouts in `data/ultimate/converters.md`, formats in `c64://ultimate/streaming`. <!-- A:ULT-131 -->

## 6. Test loop with c64bridge
1. Build on the host, then VICE: `c64_select_backend` `vice`, `run_prg` the PRG with `symbolsFile` (the same call works on Ultimate with `location: "host"`, see step 4). Use `x64sc` (the cycle-based C64 emulator), `-warp` for long loads, and test both video standards with `-pal` and `-ntsc` (VICE 3.11 `doc/vice.texi`). <!-- A:TCH-032 -->
2. Assert state: `c64_memory` `read`/`wait_for_text`/`read_screen`; `c64_graphics` `capture_frame` PNG; `c64_input` `joystick`.
3. Debug: `c64_debug` `create_checkpoint` on a label name (`address: "game_loop"`), `wait_for_state` for PC, `get_registers`, `step`. Remove checkpoints before timing runs.
4. Hardware gate (MODERN or authentic release): `c64_select_backend` `c64u`, `run_prg` with `location: "host"` and `symbolsFile` (the host PRG is uploaded, 2 to 65,538 bytes; no device storage needed; `location: "device"` runs a PRG already on device storage such as `/Usb0/`); compare a captured frame with VICE; check raster effects, turbo, SID layout, REU/UCI. <!-- A:TCH-021 -->
5. VICE gaps for MODERN (VICE 3.11 x64sc): no UCI, no turbo (`$D030`/`$D031` are unused VIC-II addresses and read `$FF`, Bauer 3.2), no Ultimate Audio. VICE REU DMA moves one byte per CPU cycle plus VIC stalls (`src/c64/cart/reu.c:819-849`); Ultimate rates at turbo speeds are in `c64://ultimate/reu`. VICE loads an REU image (`-reuimage`) only when the file size equals `-reusize` exactly; otherwise it logs "Reading REU image ... failed" and starts with an empty REU (`src/util.c:373`, `reu.c:694`). <!-- A:TCH-034 A:TCH-033 -->
6. Keep a hardware log per run: product, firmware and core version (`GET /v1/info`), result, captured frame.
7. Do not interrupt another user's running program or flash on a shared device; power operations need explicit user authorisation.

## 7. MODERN packaging: `.cfg` and REU image
A sidecar `.cfg` has the program's file name with the extension `.cfg`, in the same directory. Firmware `1541ultimate@8094c1661` loads it as follows: <!-- A:GDEV-131 -->

| Start path | Sidecar applied | Source |
|---|---|---|
| File browser Run or Load of a PRG; `.usr` of the same name when there is no `.cfg` | yes | `filetypes/filetype_prg.cc:164-168` | <!-- A:GDEV-127 -->
| REST `PUT runners:run_prg` / `load_prg` with `file=` (c64_program `run_prg`, `location: "device"`) | yes | `filetype_prg.cc:188-190`; measured | <!-- A:GDEV-127 A:GDEV-128 -->
| File browser CRT start; TAP Run; D64/D81/G64 "Run Disk" | yes | `filetype_crt.cc:72`, `filetype_tap.cc:246`, `filetype_d64.cc:118`, `filetype_g64.cc:87` | <!-- A:GDEV-127 -->
| File browser `DMA`, `Mount & Run` and `Real Run` of a PRG | no | `filetype_prg.cc:154-171`: the sidecar is loaded only in the `else if (run_code)` branch (`Run`, `Load`), not in the mount branch or the raw DMA branch | <!-- A:GDEV-127 -->
| "Mount Disk" (measured with REST `drives:mount`; the menu action, `filetype_d64.cc:73`, loads no config); REST `run_crt`; any host upload (POST, `location: "host"`, stored as `temp<hex>`; only a `.cfg` named like it minus its last character matches) | no | measured on U64 3.15a (`ea0ec543`) and C64U 1.2.1; fixed on firmware master (PR #1191, 2026-12-10) | <!-- A:GDEV-128 -->

`c64_config` `op: "write_cfg"` with `machine` and `prgPath` writes this file from a machine profile (items valid on every product; warnings for speeds that one product lacks). <!-- A:GDEV-137 -->

File format (`userinterface/configio.cc:230-440`): `[Store Name]` starts a section; `Item=value` lines; `#` or `;` starts a comment; at most 319 characters per line (C64U 1.2.1 answered `89` at 319). Store and item names match case-insensitively; a store also matches its alternate name, so `[U64 Specific Settings]` and `[C64U Specific Settings]` are the same store. An enum value matches one label of the item case-insensitively, ignoring leading and trailing spaces, and without the unit: `CPU Speed=48`, not `48 MHz`. <!-- A:UCI-255 A:UCI-191 A:GDEV-123 -->

| Line | Result |
|---|---|
| Section the machine does not have, or item the store does not have | line skipped, not an error | <!-- A:GDEV-133 -->
| Enum value not in the item's list, number that does not parse, no `=`, item outside a section | line skipped, error | <!-- A:GDEV-133 -->
| Valid line | value changed in RAM (C64U 1.2.1, U64 `ea0ec543`) and marked unsaved (not observed); it reaches flash only when the user leaves the configuration menu with `Auto Save Config` = `Yes`, or `Ask` and answers Yes (`userinterface/config_menu.cc:169-200`); otherwise a power cycle restores the flash values | <!-- A:GDEV-134 -->

What an error does depends on the path:
- Sidecar and file browser: every valid line takes effect even when other lines are errors; a sidecar load shows no message (`configio.cc:436-506`; not measured). <!-- A:GDEV-133 -->
- UCI `LOAD_CONFIG` (`04 50 <path>`): valid lines change the stored values, but when any line is an error no store is effectuated: nothing takes effect until a later successful load. Status `89,CONFIG FILE HAD ERRORS`, data `Line 3: Value 'BOGUS' is not a valid choice for item Vol Drive 2`; success `00,OK`; missing file `88,CANNOT OPEN CONFIG FILE` (`io/command_interface/control_target.cc:563-613`; status texts measured). Details: `c64://ultimate/uci`. <!-- A:UCI-194 A:UCI-193 A:UCI-197 -->

```
[U64 Specific Settings]
Turbo Control=U64 Turbo Registers
CPU Speed=48
[C64 and Cartridge Settings]
RAM Expansion Unit=Enabled
REU Size=16 MB
```

C64 Ultimate example (only the `Turbo Control` label was measured on C64 Ultimate, firmware 1.2.1, 2026-12-10; `CPU Speed=48` is not verified for it):

```
[U64 Specific Settings]
Turbo Control=C64U Turbo Registers
CPU Speed=48
```
Accepted values in `1541ultimate@8094c1661` (`u64/u64_config.cc:324-328,390-394`, `io/c64/c64.cc:137,147,167-171`):

| Item | Ultimate 64 / Elite (MK1) | Ultimate 64 Elite II | C64 Ultimate (firmware 1.2.1) |
|---|---|---|---|
| `Turbo Control` (source) | `Off`, `Manual`, `U64 Turbo Registers`, `TurboEnable Bit` | same as MK1 (one array in the public source, no model condition) | no public source | <!-- A:GDEV-123 -->
| `Turbo Control` (measured) | as source (U64 Elite) | not measured here | `Off`, `Manual`, `C64U Turbo Registers`, `TurboEnable Bit` (2026-12-10) | <!-- A:GDEV-130 -->
| `CPU Speed` (index 0-15) | 1 2 3 4 5 6 8 10 12 14 16 20 24 32 40 48 | 1 2 3 4 6 8 10 12 14 16 20 24 32 40 48 64 | labels as the Elite II (64, no 5); `$D031` indices 14 and 15 measured at 47 and 63 times PHI2 (48 and 64 MHz; bench 2026-11-13) | <!-- A:GDEV-124 -->
| `RAM Expansion Unit` | `Disabled`, `Enabled`, `GeoRAM Mode` | same | same | <!-- A:GDEV-125 -->
| `REU Size` | `128 KB` ... `16 MB` (8 steps) | same | same | <!-- A:GDEV-125 -->

Rules for a game `.cfg`:
- Write only values from this table. `CPU Speed=48` is valid on the Ultimate 64 and Elite II (source) and, by analogy, on the C64 Ultimate (not verified as a `CPU Speed` label; its `$D031` index 14 measured 47 times PHI2); `64` is an error on MK1. A `Turbo Control` line with a label the firmware lacks (`C64U Turbo Registers` on a U64 or Elite II, `U64 Turbo Registers` on a C64U) is an error: the sidecar path skips it and keeps the valid line, `LOAD_CONFIG` answers `89` (CONFIG FILE HAD ERRORS), skips that line and applies the valid ones (measured on C64 Ultimate, firmware 1.2.1, 2026-12-10). A single `.cfg` that must work on the U64 family and the C64 Ultimate cannot name the registers mode; ship one file per product family or use `Manual` plus `CPU Speed`. <!-- A:GDEV-136 A:GDEV-130 -->
- The same index means different speeds: index 4 is 5 MHz on MK1 and 6 MHz on Elite II. Choose by label in the `.cfg`; read the speed at run time (`c64://gamedev/techniques` section 10). <!-- A:GDEV-136 -->
- Keep the 1 MHz path: the `.cfg` is not applied on the paths marked "no" above, and a game started that way runs with the user's settings. <!-- A:GDEV-128 -->
- REU image: when `REU Preload` is `Enabled` at firmware start, and `RAM Expansion Unit` is `Enabled` (or `GeoRAM Mode`) when the load runs, the firmware loads `REU Preload Image` (default `/Usb0/preload.reu`; load not measured) once, at volume mount, at `REU Preload Offset`, up to the REU size (`io/c64/reu_preloader.cc:14-115`). A game that must not depend on it loads the file itself (UCI commands, `c64://ultimate/reu`). Build the image from level files: <!-- A:GDEV-135 -->
```python
import struct, zlib
blocks = [open(f, "rb").read() for f in ("level1.bin", "level2.bin")]  # each at most 64 KB
img = bytearray(256)                     # header: magic, version, count, table (20 rows fit)
img[0:6] = b"GREU\x01" + bytes([len(blocks)])
for i, b in enumerate(blocks):           # row: offset, crc32, length (little endian)
    img[8 + 12*i : 20 + 12*i] = struct.pack("<III", len(img), zlib.crc32(b), len(b))
    img += b + bytes(-len(b) % 256)      # next block on a page boundary
open("preload.reu", "wb").write(img)
```
- Emit the same offsets as an include file for the game (`reu_layout`); the game checks magic and CRCs after loading. <!-- A:GDEV-129 -->

## 8. Reference projects
Open-source games, libraries and licences (read for technique, never copy GPL-3.0 or unlicensed code): `c64://gamedev/references`.

## Not verified
- `Turbo Control` labels on C64 Ultimate firmware other than 1.2.1 may differ; on 1.2.1 they are `Off`, `Manual`, `C64U Turbo Registers`, `TurboEnable Bit` (measured on C64 Ultimate, firmware 1.2.1, 2026-12-10). The suggested request path `GET /v1/configs/C64U%20Specific%20Settings/Turbo%20Control` does not exist (404); the category is `U64 Specific Settings`. <!-- A:GDEV-130 -->
