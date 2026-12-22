# 6510 Assembly Language

## Overview

MOS 6510 (C64 CPU) is a NMOS 6502 core with an 8‑bit data path, a 16‑bit address space (64 KiB) and a 6‑bit on‑chip I/O port at `$0000/$0001` (see `c64://memory/map`). <!-- A:CPU-002 -->
Registers: `A`, `X`, `Y` (8‑bit), `PC` (16‑bit), `SP` (8‑bit, stack at `$0100..$01FF`), `P` status `[N V - B D I Z C]`. <!-- A:CPU-003 -->
The stack grows downward; a push writes to `$0100+SP` and then decrements `SP`. <!-- A:CPU-004 -->
Bit 5 of `P` has no storage and reads as 1. `B` is not a stored flag: the copy of `P` pushed by `BRK` and `PHP` has `B`=1. <!-- A:CPU-005 -->
The copy of `P` pushed by an IRQ or NMI has `B`=0. <!-- A:CPU-005b -->

## Lexical Conventions

- **Numbers:** decimal `42`, hexadecimal `$2A`, binary `%00101010`. Immediate prefix `#`.
- **Identifiers:** `[A-Za-z_][A-Za-z0-9_]*`; symbol names are case‑sensitive (`loop` and `Loop` differ), mnemonics are not. <!-- A:CPU-006 -->
- **Labels:** an identifier defines the current address, with or without a trailing `:`. Reference with the bare identifier (optionally signed offsets in expressions). <!-- A:CPU-007 -->
- **Comments:** `;` to end of line. Whitespace is insignificant except as separator.
- **Expressions:** integers with `+ - * / & | ^ ~ << >>`, the byte selectors `<` (low byte) and `>` (high byte) and parentheses; precedence from high to low is unary `+ - ~`, `* /`, `+ -`, `<< >>`, `&`, `^`, `|`. They may refer to labels and the current location counter `*`. <!-- A:CPU-021 --> `<` and `>` in front of an expression apply to all of it, as in 64tass: `#>table+1` is the high byte of `table+1`; write `#(>table)+1` for the next page. ca65 reads `>table+1` as `(>table)+1`. <!-- A:CPU-021d --> In a `.byte` or `.word` list `*` is the address of the item, not of the statement. <!-- A:CPU-021b --> `==`, `!=` (also written `<>`), `<`, `<=`, `>` and `>=` between two values give 1 or 0. <!-- A:CPU-021c -->

## Addressing Modes (names and syntax) <!-- A:CPU-019 -->

| Abbrev | Name | Operand Syntax | Example |
|---|---|---|---|
| `A` | Accumulator | `A` or omitted | `ASL A` / `ASL` |
| `#` | Immediate | `#byte` | `LDA #$0F` |
| `ZP` | Zeropage | `$LL` | `LDA $00` |
| `ZPX` | Zeropage,X | `$LL,X` | `LDA $10,X` |
| `ZPY` | Zeropage,Y | `$LL,Y` | `LDX $10,Y` |
| `ABS` | Absolute | `$HHLL` | `LDA $C000` |
| `ABSX` | Absolute,X | `$HHLL,X` | `LDA $D000,X` |
| `ABSY` | Absolute,Y | `$HHLL,Y` | `LDA $D000,Y` |
| `IND` | Indirect | `($HHLL)` | `JMP ($FFFC)` |
| `IZX` | (ZP,X) | `($LL,X)` | `LDA ($40,X)` |
| `IZY` | (ZP),Y | `($LL),Y` | `LDA ($40),Y` |
| `REL` | Relative | label | `BEQ done` |
| `IMP` | Implied | — | `CLC` |

`JMP ($xxFF)` reads the low byte of the target from `$xxFF` and the high byte from `$xx00` of the same page, not from the next page. <!-- A:CPU-008 -->

## Labels and Symbol Rules

- **Definition:** `label:` binds `label` to the current address (`*`). Multiple labels may precede an instruction.
- **Use:** Any place an absolute/relative/address expression is expected (`LDA label`, `BEQ loop`).
- **Forward refs:** allowed; assembler resolves in a second pass. <!-- A:CPU-022 -->
- **Constants:** `name = expr` or `.equ name, expr`. Location counter may be set with `.org expr`. Data directives: `.byte`, `.word`, `.fill`, `.align`. These are the directives of this server's assembler; other assemblers name them differently. <!-- A:CPU-023 -->

## Instruction Semantics (brief)

- **Load/Store:** `LDA/LDX/LDY` load; `STA/STX/STY` store. Loads affect `N,Z`; stores do not affect any flag. <!-- A:CPU-024 -->
- **ALU:** `ADC/SBC` (use `CLC`/`SEC` before add/sub), `AND/ORA/EOR`, `INC/DEC` (memory), `INX/INY/DEX/DEY` (registers). Flags per the `set(...)` lists of the opcode table. <!-- A:CPU-025 -->
- **Shifts/Rotates:** `ASL/LSR/ROL/ROR` on `A` or memory. The shifted‑out bit enters `C`. <!-- A:CPU-026 -->
- **Compare:** `CMP/CPX/CPY` set `C` when the register is ≥ the operand (unsigned), `Z` when equal, `N` from bit 7 of the difference; the register is not changed. <!-- A:CPU-027 -->
- **Branch:** `BPL/BMI/BVC/BVS/BCC/BCS/BNE/BEQ` use a signed 8‑bit `REL` offset (−128..+127 from `PC+2`). A taken branch takes 1 more cycle than a branch not taken, and 1 more again when the target is on another page than `PC+2`. <!-- A:CPU-009 -->
- **Jumps/Calls:** `JMP` `ABS|IND`, `JSR ABS`, `RTS`, `BRK`/`RTI`. `JSR` pushes the address of its last byte, `RTS` returns to that address plus 1. <!-- A:CPU-028 -->
- **Stack/Flags/Xfer:** `PHA/PLA`, `PHP/PLP`, `TAX/TAY/TXA/TYA`, `TSX/TXS`, `CLC/SEC/CLI/SEI/CLD/SED/CLV`, `NOP`. <!-- A:CPU-029 -->
- **Decimal mode:** `SED` makes `ADC` and `SBC` work on packed BCD. The KERNAL reset code executes `CLD`, and the 6510 does not clear `D` when it takes an interrupt or `BRK`, so code that may run with `D=1` must execute `CLD` itself. <!-- A:CPU-013 -->
  In decimal mode `A` and `C` hold the BCD result. `Z` follows the binary sum. On the emulated NMOS 6510 (VICE 3.10) `N` and `V` are taken from the intermediate result after the low-nibble correction and before the high-nibble correction, so they can differ from the binary sum: `$79+$01` gives `A=$80`, `C=0`, `Z=0`, `N=1`, `V=1` (the binary sum `$7A` would give `N=0`, `V=0`), and `$99+$01` gives `A=$00`, `C=1`, `Z=0`, `N=1`, `V=0`. For `SBC` all flags follow the binary result. Behaviour of the Ultimate's CPU core in decimal mode is not verified. <!-- A:CPU-014 -->
  Other opcodes also depend on `D` in VICE 3.10: `ARR` has its own decimal path (BCD correction of both nibbles, `C` from the high-nibble correction, `V` from the pre-correction result), and `RRA` and `ISC` use the decimal `ADC` and `SBC`. The semantics column of those rows in the opcode table below describes binary mode (`D=0`). <!-- A:CPU-014 -->

## EBNF (assembly source) <!-- A:CPU-020 -->

```ebnf
program     = { line } ;
line        = [ label ] , [ instruction | directive ] , [ comment ] , EOL ;
label       = identifier , [ ":" ] ;                    (* the colon is optional *)
instruction = mnemonic , [ operand ] ;
directive   = "." , identifier , [ operandlist ]        (* .org .byte .word .fill .align .equ .text .ascii *)
            | "*" , "=" , expr                          (* location counter, same as .org *)
            | identifier , "=" , expr                   (* constant *)
            | "ds" , expr ;                             (* reserve zero bytes *)

operand     = expr
            | "#" , byte
            | "(" , expr , ")"                          (* IND for JMP *)
            | "(" , zp , "," , "X" , ")"                (* IZX *)
            | "(" , zp , ")" , "," , "Y"                (* IZY *)
            | expr , "," , "X"                          (* ABSX or ZPX *)
            | expr , "," , "Y"                          (* ABSY or ZPY *)
            ;
operandlist = item , { "," , item } ;
item        = expr | string ;                           (* string only for .byte, .text, .ascii *)

expr        = xor , { "|" , xor } ;                     (* lowest precedence *)
xor         = and , { "^" , and } ;
and         = shift , { "&" , shift } ;
shift       = sum , { ("<<"|">>") , sum } ;
sum         = term , { ("+"|"-") , term } ;
term        = factor , { ("*"|"/") , factor } ;
factor      = ["+"|"-"|"~"] , primary
            | ("<"|">") , expr ;                        (* low byte, high byte of the whole rest *)
primary     = number | charlit | identifier | "(" , expr , ")" | "*" ;

mnemonic    = "ADC"|"AND"|"ASL"|"BCC"|"BCS"|"BEQ"|"BIT"|"BMI"|"BNE"|"BPL"|
              "BRK"|"BVC"|"BVS"|"CLC"|"CLD"|"CLI"|"CLV"|"CMP"|"CPX"|"CPY"|
              "DEC"|"DEX"|"DEY"|"EOR"|"INC"|"INX"|"INY"|"JMP"|"JSR"|"LDA"|
              "LDX"|"LDY"|"LSR"|"NOP"|"ORA"|"PHA"|"PHP"|"PLA"|"PLP"|"ROL"|
              "ROR"|"RTI"|"RTS"|"SBC"|"SEC"|"SED"|"SEI"|"STA"|"STX"|"STY"|
              "TAX"|"TAY"|"TSX"|"TXA"|"TXS"|"TYA" ;

identifier  = ( "A".."Z" | "a".."z" | "_" ) , { "A".."Z" | "a".."z" | "0".."9" | "_" } ;
number      = dec | "$" hex | "%" bin ;
string      = '"' , { any-char-except-quote } , '"' ;
charlit     = "'" , any-char , "'" ;                   (* the character code, as in .byte 'H' *)
dec         = "0".."9" , { "0".."9" } ;
hex         = hexDigit , { hexDigit } ;
bin         = ( "0" | "1" ) , { "0" | "1" } ;
hexDigit    = "0".."9" | "A".."F" ;
byte        = number ;      (* assembler validates range *)
zp          = number ;      (* assembler may restrict to 0..255 for ZP *)
comment     = ";" , { any-not-EOL } ;
EOL         = "\n" ;
```

---

## Cycle and opcode tables

The tables below give the 6502 instruction cycle counts: the bytes and base cycles of each instruction by addressing mode, and which opcodes exist. Page crossing (`ABSX`, `ABSY`, `IZY`) and a taken branch add cycles as stated with the tables. <!-- A:CPU-010 A:CPU-011 -->

### Addressing‑Mode Profiles (bytes/cycles) <!-- A:CPU-010 A:CPU-011 -->

Unless noted, page cross on `ABSX/ABSY/IZY` adds **+1** cycle.

| Group | Mode → bytes/cycles | Notes |
|---|---|---|
| **ALU (ADC,AND,CMP,EOR,LDA,ORA,SBC)** | `#` 2/2 · `ZP` 2/3 · `ZPX` 2/4 · `ABS` 3/4 · `ABSX` 3/4+ · `ABSY` 3/4+ · `IZX` 2/6 · `IZY` 2/5+ | CMP shares counts; LDA as listed. |
| **CPX/CPY** | `#` 2/2 · `ZP` 2/3 · `ABS` 3/4 | Compare X or Y; no writeback. |
| **STA** | `ZP` 2/3 · `ZPX` 2/4 · `ABS` 3/4 · `ABSX` 3/5 · `ABSY` 3/5 · `IZX` 2/6 · `IZY` 2/6 | Store does **not** set `N,Z`. |
| **STX** | `ZP` 2/3 · `ZPY` 2/4 · `ABS` 3/4 | |
| **STY** | `ZP` 2/3 · `ZPX` 2/4 · `ABS` 3/4 | |
| **LDX** | `#` 2/2 · `ZP` 2/3 · `ZPY` 2/4 · `ABS` 3/4 · `ABSY` 3/4+ | |
| **LDY** | `#` 2/2 · `ZP` 2/3 · `ZPX` 2/4 · `ABS` 3/4 · `ABSX` 3/4+ | |
| **INC/DEC (mem)** | `ZP` 2/5 · `ZPX` 2/6 · `ABS` 3/6 · `ABSX` 3/7 | |
| **INX/INY/DEX/DEY** | `IMP` 1/2 | |
| **ASL/LSR/ROL/ROR** | `A` 1/2 · `ZP` 2/5 · `ZPX` 2/6 · `ABS` 3/6 · `ABSX` 3/7 | |
| **BIT** | `ZP` 2/3 · `ABS` 3/4 | On 6510 only ZP/ABS. |
| **JMP** | `ABS` 3/3 · `IND` 3/5 | Buggy wrap on `IND`. |
| **JSR/RTS/RTI/BRK** | `JSR ABS` 3/6 · `RTS` 1/6 · `RTI` 1/6 · `BRK` 1/7 | |
| **Branches (Bcc)** | `REL` 2/2(+1 taken, +1 xpage) | |
| **Flag ops** | `IMP` 1/2 | `CLC,CLD,CLI,CLV,SEC,SED,SEI` |
| **Stack ops** | `PHA,PHP` 1/3 · `PLA,PLP` 1/4 | |
| **Transfers** | `TAX,TAY,TXA,TYA,TSX,TXS` 1/2 | |
| **NOP** | `IMP` 1/2 | Documented form only. |

### Opcode × Addressing‑Mode Matrix (✓ = supported on 6510) <!-- A:CPU-012 -->

Modes (columns): `A  #  ZP ZPX ZPY ABS ABSX ABSY IND IZX IZY REL IMP`

| Mnemonic |A|#|ZP|ZPX|ZPY|ABS|ABSX|ABSY|IND|IZX|IZY|REL|IMP|
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| ADC | |✓|✓|✓| |✓|✓|✓| |✓|✓| | |
| AND | |✓|✓|✓| |✓|✓|✓| |✓|✓| | |
| ASL |✓| |✓|✓| |✓|✓| | | | | | |
| BCC | | | | | | | | | | | |✓| |
| BCS | | | | | | | | | | | |✓| |
| BEQ | | | | | | | | | | | |✓| |
| BIT | | |✓| | |✓| | | | | | | |
| BMI | | | | | | | | | | | |✓| |
| BNE | | | | | | | | | | | |✓| |
| BPL | | | | | | | | | | | |✓| |
| BRK | | | | | | | | | | | | |✓|
| BVC | | | | | | | | | | | |✓| |
| BVS | | | | | | | | | | | |✓| |
| CLC | | | | | | | | | | | | |✓|
| CLD | | | | | | | | | | | | |✓|
| CLI | | | | | | | | | | | | |✓|
| CLV | | | | | | | | | | | | |✓|
| CMP | |✓|✓|✓| |✓|✓|✓| |✓|✓| | |
| CPX | |✓|✓| | |✓| | | | | | | |
| CPY | |✓|✓| | |✓| | | | | | | |
| DEC | | |✓|✓| |✓|✓| | | | | | |
| DEX | | | | | | | | | | | | |✓|
| DEY | | | | | | | | | | | | |✓|
| EOR | |✓|✓|✓| |✓|✓|✓| |✓|✓| | |
| INC | | |✓|✓| |✓|✓| | | | | | |
| INX | | | | | | | | | | | | |✓|
| INY | | | | | | | | | | | | |✓|
| JMP | | | | | |✓| | |✓| | | | |
| JSR | | | | | |✓| | | | | | | |
| LDA | |✓|✓|✓| |✓|✓|✓| |✓|✓| | |
| LDX | |✓|✓| |✓|✓| |✓| | | | | |
| LDY | |✓|✓|✓| |✓|✓| | | | | | |
| LSR |✓| |✓|✓| |✓|✓| | | | | | |
| NOP | | | | | | | | | | | | |✓|
| ORA | |✓|✓|✓| |✓|✓|✓| |✓|✓| | |
| PHA | | | | | | | | | | | | |✓|
| PHP | | | | | | | | | | | | |✓|
| PLA | | | | | | | | | | | | |✓|
| PLP | | | | | | | | | | | | |✓|
| ROL |✓| |✓|✓| |✓|✓| | | | | | |
| ROR |✓| |✓|✓| |✓|✓| | | | | | |
| RTI | | | | | | | | | | | | |✓|
| RTS | | | | | | | | | | | | |✓|
| SBC | |✓|✓|✓| |✓|✓|✓| |✓|✓| | |
| SEC | | | | | | | | | | | | |✓|
| SED | | | | | | | | | | | | |✓|
| SEI | | | | | | | | | | | | |✓|
| STA | | |✓|✓| |✓|✓|✓| |✓|✓| | |
| STX | | |✓| |✓|✓| | | | | | | |
| STY | | |✓|✓| |✓| | | | | | | |
| TAX | | | | | | | | | | | | |✓|
| TAY | | | | | | | | | | | | |✓|
| TSX | | | | | | | | | | | | |✓|
| TXA | | | | | | | | | | | | |✓|
| TXS | | | | | | | | | | | | |✓|
| TYA | | | | | | | | | | | | |✓|

### Opcode Decode Table

#### Scope

- Table order is strictly ascending by opcode from `00` to `FF`.
- `IMM` is the canonical mode token for **immediate** addressing.
- Elsewhere in the spec, immediate operands may be written with `#`, e.g. `LDA #$01`.
- `cycles` is the base cycle count.
- `page_cross_penalty` is only populated where an extra cycle can occur due to page crossing or branch flow.
- `KIL` does not complete normal execution; `cycles=halt`.

#### Semantic Conventions

- `M` = operand value after address resolution
- `[EA]` = memory at effective address
- `EA.hi` = high byte of effective address
- `push(x)` / `pop` / `pop16` = stack operations
- `set(...)` = update listed flags from result
- `ROL(x)` / `ROR(x)` = rotate through carry
- `rel` = signed relative branch displacement
- Unofficial unstable opcodes are marked explicitly with `unstable;`

#### Table Format

```text
opcode mnemonic mode flags cycles page_cross_penalty semantics
```

- `flags`: `O` documented opcode, `U` undocumented, `H` halts the CPU, `S` store that ANDs with the high byte of the address plus one. <!-- A:CPU-015 -->
- `KIL` is the name used here for the opcodes that jam the CPU; VICE and the assembler of this server call them `JAM`. <!-- A:CPU-016 -->
- VICE 3.10 names for other undocumented opcodes: `ISC`=`ISB`, `ALR`=`ASR`, `XAA`=`ANE`, `AHX`=`SHA`, `TAS`=`SHS`, `AXS`=`SBX`, `LAX #imm`=`LXA`, `SBC #imm` at `$EB`=`USBC`; the extra `NOP` opcodes are `NOOP`. <!-- A:CPU-016 -->
- The cycle counts and page-cross penalties of all 256 rows are the ones measured on VICE 3.10 `x64sc` (display off). <!-- A:CPU-010 A:CPU-011 -->
- Undocumented opcodes behave as VICE 3.10 emulates them; their behaviour on the Ultimate's CPU core and on real 6510 chips is not verified, and the ones marked `unstable` differ between chips. `magic` is a chip-dependent constant (VICE 3.10 uses `$EF` for `XAA` and `$EE` for `LAX #imm`). <!-- A:CPU-017 -->
- The assembler of this server accepts the mnemonics of the table (`JAM` instead of `KIL`); for an opcode with duplicates it emits the documented one (`NOP` `$EA`, `SBC #imm` `$E9`) or, without a documented one, the lowest (`ANC #imm` `$0B`), so write the other duplicates with `.byte`. <!-- A:CPU-018 -->

#### Table

The `set(...)` lists and flag assignments of the semantics column name the flags an opcode changes. <!-- A:CPU-044 -->

```text
00 BRK IMP O 7 - interrupt; push(PC+2,P|B); I←1; PC←[FFFE]
01 ORA IZX O 6 - A←A|M; set(Z,N)
02 KIL IMP U,H halt - halt
03 SLO IZX U 8 - M←M<<1; A←A|M; set(C,Z,N)
04 NOP ZP U 3 - no-op
05 ORA ZP O 3 - A←A|M; set(Z,N)
06 ASL ZP O 5 - M←M<<1; set(C,Z,N)
07 SLO ZP U 5 - M←M<<1; A←A|M; set(C,Z,N)
08 PHP IMP O 3 - push(P|B)
09 ORA IMM O 2 - A←A|M; set(Z,N)
0A ASL A O 2 - A←A<<1; set(C,Z,N)
0B ANC IMM U 2 - A←A&#; C←bit7(A); set(Z,N)
0C NOP ABS U 4 - no-op
0D ORA ABS O 4 - A←A|M; set(Z,N)
0E ASL ABS O 6 - M←M<<1; set(C,Z,N)
0F SLO ABS U 6 - M←M<<1; A←A|M; set(C,Z,N)
10 BPL REL O 2 +1 if branch taken; +1 more if page-cross if N=0 then PC←PC+rel
11 ORA IZY O 5 +1 if page-cross A←A|M; set(Z,N)
12 KIL IMP U,H halt - halt
13 SLO IZY U 8 - M←M<<1; A←A|M; set(C,Z,N)
14 NOP ZPX U 4 - no-op
15 ORA ZPX O 4 - A←A|M; set(Z,N)
16 ASL ZPX O 6 - M←M<<1; set(C,Z,N)
17 SLO ZPX U 6 - M←M<<1; A←A|M; set(C,Z,N)
18 CLC IMP O 2 - C←0
19 ORA ABSY O 4 +1 if page-cross A←A|M; set(Z,N)
1A NOP IMP U 2 - no-op
1B SLO ABSY U 7 - M←M<<1; A←A|M; set(C,Z,N)
1C NOP ABSX U 4 +1 if page-cross no-op
1D ORA ABSX O 4 +1 if page-cross A←A|M; set(Z,N)
1E ASL ABSX O 7 - M←M<<1; set(C,Z,N)
1F SLO ABSX U 7 - M←M<<1; A←A|M; set(C,Z,N)
20 JSR ABS O 6 - push(PC-1); PC←EA
21 AND IZX O 6 - A←A&M; set(Z,N)
22 KIL IMP U,H halt - halt
23 RLA IZX U 8 - M←ROL(M); A←A&M; set(C,Z,N)
24 BIT ZP O 3 - Z←(A&M)=0; N←bit7(M); V←bit6(M)
25 AND ZP O 3 - A←A&M; set(Z,N)
26 ROL ZP O 5 - M←ROL(M); set(C,Z,N)
27 RLA ZP U 5 - M←ROL(M); A←A&M; set(C,Z,N)
28 PLP IMP O 4 - P←pop
29 AND IMM O 2 - A←A&#; set(Z,N)
2A ROL A O 2 - A←ROL(A); set(C,Z,N)
2B ANC IMM U 2 - A←A&#; C←bit7(A); set(Z,N)
2C BIT ABS O 4 - Z←(A&M)=0; N←bit7(M); V←bit6(M)
2D AND ABS O 4 - A←A&M; set(Z,N)
2E ROL ABS O 6 - M←ROL(M); set(C,Z,N)
2F RLA ABS U 6 - M←ROL(M); A←A&M; set(C,Z,N)
30 BMI REL O 2 +1 if branch taken; +1 more if page-cross if N=1 then PC←PC+rel
31 AND IZY O 5 +1 if page-cross A←A&M; set(Z,N)
32 KIL IMP U,H halt - halt
33 RLA IZY U 8 - M←ROL(M); A←A&M; set(C,Z,N)
34 NOP ZPX U 4 - no-op
35 AND ZPX O 4 - A←A&M; set(Z,N)
36 ROL ZPX O 6 - M←ROL(M); set(C,Z,N)
37 RLA ZPX U 6 - M←ROL(M); A←A&M; set(C,Z,N)
38 SEC IMP O 2 - C←1
39 AND ABSY O 4 +1 if page-cross A←A&M; set(Z,N)
3A NOP IMP U 2 - no-op
3B RLA ABSY U 7 - M←ROL(M); A←A&M; set(C,Z,N)
3C NOP ABSX U 4 +1 if page-cross no-op
3D AND ABSX O 4 +1 if page-cross A←A&M; set(Z,N)
3E ROL ABSX O 7 - M←ROL(M); set(C,Z,N)
3F RLA ABSX U 7 - M←ROL(M); A←A&M; set(C,Z,N)
40 RTI IMP O 6 - P←pop; PC←pop16
41 EOR IZX O 6 - A←A^M; set(Z,N)
42 KIL IMP U,H halt - halt
43 SRE IZX U 8 - M←M>>1; A←A^M; set(C,Z,N)
44 NOP ZP U 3 - no-op
45 EOR ZP O 3 - A←A^M; set(Z,N)
46 LSR ZP O 5 - M←M>>1; set(C,Z,N)
47 SRE ZP U 5 - M←M>>1; A←A^M; set(C,Z,N)
48 PHA IMP O 3 - push(A)
49 EOR IMM O 2 - A←A^M; set(Z,N)
4A LSR A O 2 - A←A>>1; set(C,Z,N)
4B ALR IMM U 2 - A←(A&#)>>1; set(C,Z,N)
4C JMP ABS O 3 - PC←EA
4D EOR ABS O 4 - A←A^M; set(Z,N)
4E LSR ABS O 6 - M←M>>1; set(C,Z,N)
4F SRE ABS U 6 - M←M>>1; A←A^M; set(C,Z,N)
50 BVC REL O 2 +1 if branch taken; +1 more if page-cross if V=0 then PC←PC+rel
51 EOR IZY O 5 +1 if page-cross A←A^M; set(Z,N)
52 KIL IMP U,H halt - halt
53 SRE IZY U 8 - M←M>>1; A←A^M; set(C,Z,N)
54 NOP ZPX U 4 - no-op
55 EOR ZPX O 4 - A←A^M; set(Z,N)
56 LSR ZPX O 6 - M←M>>1; set(C,Z,N)
57 SRE ZPX U 6 - M←M>>1; A←A^M; set(C,Z,N)
58 CLI IMP O 2 - I←0
59 EOR ABSY O 4 +1 if page-cross A←A^M; set(Z,N)
5A NOP IMP U 2 - no-op
5B SRE ABSY U 7 - M←M>>1; A←A^M; set(C,Z,N)
5C NOP ABSX U 4 +1 if page-cross no-op
5D EOR ABSX O 4 +1 if page-cross A←A^M; set(Z,N)
5E LSR ABSX O 7 - M←M>>1; set(C,Z,N)
5F SRE ABSX U 7 - M←M>>1; A←A^M; set(C,Z,N)
60 RTS IMP O 6 - PC←pop16+1
61 ADC IZX O 6 - A←A+M+C; set(C,Z,N,V)
62 KIL IMP U,H halt - halt
63 RRA IZX U 8 - M←ROR(M); A←A+M+C; set(C,Z,N,V)
64 NOP ZP U 3 - no-op
65 ADC ZP O 3 - A←A+M+C; set(C,Z,N,V)
66 ROR ZP O 5 - M←ROR(M); set(C,Z,N)
67 RRA ZP U 5 - M←ROR(M); A←A+M+C; set(C,Z,N,V)
68 PLA IMP O 4 - A←pop; set(Z,N)
69 ADC IMM O 2 - A←A+#+C; set(C,Z,N,V)
6A ROR A O 2 - A←ROR(A); set(C,Z,N)
6B ARR IMM U 2 - A←ROR(A&#); C←bit6(A); V←bit6(A)^bit5(A); set(Z,N)
6C JMP IND O 5 - PC←EA
6D ADC ABS O 4 - A←A+M+C; set(C,Z,N,V)
6E ROR ABS O 6 - M←ROR(M); set(C,Z,N)
6F RRA ABS U 6 - M←ROR(M); A←A+M+C; set(C,Z,N,V)
70 BVS REL O 2 +1 if branch taken; +1 more if page-cross if V=1 then PC←PC+rel
71 ADC IZY O 5 +1 if page-cross A←A+M+C; set(C,Z,N,V)
72 KIL IMP U,H halt - halt
73 RRA IZY U 8 - M←ROR(M); A←A+M+C; set(C,Z,N,V)
74 NOP ZPX U 4 - no-op
75 ADC ZPX O 4 - A←A+M+C; set(C,Z,N,V)
76 ROR ZPX O 6 - M←ROR(M); set(C,Z,N)
77 RRA ZPX U 6 - M←ROR(M); A←A+M+C; set(C,Z,N,V)
78 SEI IMP O 2 - I←1
79 ADC ABSY O 4 +1 if page-cross A←A+M+C; set(C,Z,N,V)
7A NOP IMP U 2 - no-op
7B RRA ABSY U 7 - M←ROR(M); A←A+M+C; set(C,Z,N,V)
7C NOP ABSX U 4 +1 if page-cross no-op
7D ADC ABSX O 4 +1 if page-cross A←A+M+C; set(C,Z,N,V)
7E ROR ABSX O 7 - M←ROR(M); set(C,Z,N)
7F RRA ABSX U 7 - M←ROR(M); A←A+M+C; set(C,Z,N,V)
80 NOP IMM U 2 - no-op
81 STA IZX O 6 - [EA]←A
82 NOP IMM U 2 - no-op
83 SAX IZX U 6 - [EA]←A&X
84 STY ZP O 3 - [EA]←Y
85 STA ZP O 3 - [EA]←A
86 STX ZP O 3 - [EA]←X
87 SAX ZP U 3 - [EA]←A&X
88 DEY IMP O 2 - Y←Y-1; set(Z,N)
89 NOP IMM U 2 - no-op
8A TXA IMP O 2 - A←X; set(Z,N)
8B XAA IMM U 2 - unstable; A←(A|magic)&X&#; set(Z,N)
8C STY ABS O 4 - [EA]←Y
8D STA ABS O 4 - [EA]←A
8E STX ABS O 4 - [EA]←X
8F SAX ABS U 4 - [EA]←A&X
90 BCC REL O 2 +1 if branch taken; +1 more if page-cross if C=0 then PC←PC+rel
91 STA IZY O 6 - [EA]←A
92 KIL IMP U,H halt - halt
93 AHX IZY U,S 6 - unstable; [EA]←A&X&(EA.hi+1)
94 STY ZPX O 4 - [EA]←Y
95 STA ZPX O 4 - [EA]←A
96 STX ZPY O 4 - [EA]←X
97 SAX ZPY U 4 - [EA]←A&X
98 TYA IMP O 2 - A←Y; set(Z,N)
99 STA ABSY O 5 - [EA]←A
9A TXS IMP O 2 - SP←X
9B TAS ABSY U,S 5 - unstable; SP←A&X; [EA]←SP&(EA.hi+1)
9C SHY ABSX U,S 5 - unstable; [EA]←Y&(EA.hi+1)
9D STA ABSX O 5 - [EA]←A
9E SHX ABSY U,S 5 - unstable; [EA]←X&(EA.hi+1)
9F AHX ABSY U,S 5 - unstable; [EA]←A&X&(EA.hi+1)
A0 LDY IMM O 2 - Y←#; set(Z,N)
A1 LDA IZX O 6 - A←M; set(Z,N)
A2 LDX IMM O 2 - X←#; set(Z,N)
A3 LAX IZX U 6 - A←M; X←M; set(Z,N)
A4 LDY ZP O 3 - Y←M; set(Z,N)
A5 LDA ZP O 3 - A←M; set(Z,N)
A6 LDX ZP O 3 - X←M; set(Z,N)
A7 LAX ZP U 3 - A←M; X←M; set(Z,N)
A8 TAY IMP O 2 - Y←A; set(Z,N)
A9 LDA IMM O 2 - A←#; set(Z,N)
AA TAX IMP O 2 - X←A; set(Z,N)
AB LAX IMM U 2 - unstable; A←X←(A|magic)&#; set(Z,N)
AC LDY ABS O 4 - Y←M; set(Z,N)
AD LDA ABS O 4 - A←M; set(Z,N)
AE LDX ABS O 4 - X←M; set(Z,N)
AF LAX ABS U 4 - A←M; X←M; set(Z,N)
B0 BCS REL O 2 +1 if branch taken; +1 more if page-cross if C=1 then PC←PC+rel
B1 LDA IZY O 5 +1 if page-cross A←M; set(Z,N)
B2 KIL IMP U,H halt - halt
B3 LAX IZY U 5 +1 if page-cross A←M; X←M; set(Z,N)
B4 LDY ZPX O 4 - Y←M; set(Z,N)
B5 LDA ZPX O 4 - A←M; set(Z,N)
B6 LDX ZPY O 4 - X←M; set(Z,N)
B7 LAX ZPY U 4 - A←M; X←M; set(Z,N)
B8 CLV IMP O 2 - V←0
B9 LDA ABSY O 4 +1 if page-cross A←M; set(Z,N)
BA TSX IMP O 2 - X←SP; set(Z,N)
BB LAS ABSY U 4 +1 if page-cross unstable; A←M&SP; X←A; SP←A; set(Z,N)
BC LDY ABSX O 4 +1 if page-cross Y←M; set(Z,N)
BD LDA ABSX O 4 +1 if page-cross A←M; set(Z,N)
BE LDX ABSY O 4 +1 if page-cross X←M; set(Z,N)
BF LAX ABSY U 4 +1 if page-cross A←M; X←M; set(Z,N)
C0 CPY IMM O 2 - tmp←Y-#; set(C,Z,N)
C1 CMP IZX O 6 - tmp←A-M; set(C,Z,N)
C2 NOP IMM U 2 - no-op
C3 DCP IZX U 8 - M←M-1; tmp←A-M; set(C,Z,N)
C4 CPY ZP O 3 - tmp←Y-M; set(C,Z,N)
C5 CMP ZP O 3 - tmp←A-M; set(C,Z,N)
C6 DEC ZP O 5 - M←M-1; set(Z,N)
C7 DCP ZP U 5 - M←M-1; tmp←A-M; set(C,Z,N)
C8 INY IMP O 2 - Y←Y+1; set(Z,N)
C9 CMP IMM O 2 - tmp←A-#; set(C,Z,N)
CA DEX IMP O 2 - X←X-1; set(Z,N)
CB AXS IMM U 2 - X←(A&X)-#; set(C,Z,N)
CC CPY ABS O 4 - tmp←Y-M; set(C,Z,N)
CD CMP ABS O 4 - tmp←A-M; set(C,Z,N)
CE DEC ABS O 6 - M←M-1; set(Z,N)
CF DCP ABS U 6 - M←M-1; tmp←A-M; set(C,Z,N)
D0 BNE REL O 2 +1 if branch taken; +1 more if page-cross if Z=0 then PC←PC+rel
D1 CMP IZY O 5 +1 if page-cross tmp←A-M; set(C,Z,N)
D2 KIL IMP U,H halt - halt
D3 DCP IZY U 8 - M←M-1; tmp←A-M; set(C,Z,N)
D4 NOP ZPX U 4 - no-op
D5 CMP ZPX O 4 - tmp←A-M; set(C,Z,N)
D6 DEC ZPX O 6 - M←M-1; set(Z,N)
D7 DCP ZPX U 6 - M←M-1; tmp←A-M; set(C,Z,N)
D8 CLD IMP O 2 - D←0
D9 CMP ABSY O 4 +1 if page-cross tmp←A-M; set(C,Z,N)
DA NOP IMP U 2 - no-op
DB DCP ABSY U 7 - M←M-1; tmp←A-M; set(C,Z,N)
DC NOP ABSX U 4 +1 if page-cross no-op
DD CMP ABSX O 4 +1 if page-cross tmp←A-M; set(C,Z,N)
DE DEC ABSX O 7 - M←M-1; set(Z,N)
DF DCP ABSX U 7 - M←M-1; tmp←A-M; set(C,Z,N)
E0 CPX IMM O 2 - tmp←X-#; set(C,Z,N)
E1 SBC IZX O 6 - A←A-M-(1-C); set(C,Z,N,V)
E2 NOP IMM U 2 - no-op
E3 ISC IZX U 8 - M←M+1; A←A-M-(1-C); set(C,Z,N,V)
E4 CPX ZP O 3 - tmp←X-M; set(C,Z,N)
E5 SBC ZP O 3 - A←A-M-(1-C); set(C,Z,N,V)
E6 INC ZP O 5 - M←M+1; set(Z,N)
E7 ISC ZP U 5 - M←M+1; A←A-M-(1-C); set(C,Z,N,V)
E8 INX IMP O 2 - X←X+1; set(Z,N)
E9 SBC IMM O 2 - A←A-#-(1-C); set(C,Z,N,V)
EA NOP IMP O 2 - no-op
EB SBC IMM U 2 - A←A-#-(1-C); set(C,Z,N,V)
EC CPX ABS O 4 - tmp←X-M; set(C,Z,N)
ED SBC ABS O 4 - A←A-M-(1-C); set(C,Z,N,V)
EE INC ABS O 6 - M←M+1; set(Z,N)
EF ISC ABS U 6 - M←M+1; A←A-M-(1-C); set(C,Z,N,V)
F0 BEQ REL O 2 +1 if branch taken; +1 more if page-cross if Z=1 then PC←PC+rel
F1 SBC IZY O 5 +1 if page-cross A←A-M-(1-C); set(C,Z,N,V)
F2 KIL IMP U,H halt - halt
F3 ISC IZY U 8 - M←M+1; A←A-M-(1-C); set(C,Z,N,V)
F4 NOP ZPX U 4 - no-op
F5 SBC ZPX O 4 - A←A-M-(1-C); set(C,Z,N,V)
F6 INC ZPX O 6 - M←M+1; set(Z,N)
F7 ISC ZPX U 6 - M←M+1; A←A-M-(1-C); set(C,Z,N,V)
F8 SED IMP O 2 - D←1
F9 SBC ABSY O 4 +1 if page-cross A←A-M-(1-C); set(C,Z,N,V)
FA NOP IMP U 2 - no-op
FB ISC ABSY U 7 - M←M+1; A←A-M-(1-C); set(C,Z,N,V)
FC NOP ABSX U 4 +1 if page-cross no-op
FD SBC ABSX O 4 +1 if page-cross A←A-M-(1-C); set(C,Z,N,V)
FE INC ABSX O 7 - M←M+1; set(Z,N)
FF ISC ABSX U 7 - M←M+1; A←A-M-(1-C); set(C,Z,N,V)
```

### Vector Entry Points (C64)

- NMI `$FFFA/B`, RESET `$FFFC/D`, IRQ/BRK `$FFFE/F`. After RESET, execution starts at the address in `$FFFC/D`, which is the KERNAL reset routine at `$FCE2` in KERNAL 901227-02 and -03. <!-- A:CPU-030 -->

### Minimal Directives (common)

- Location: `.org addr` / `* = addr` <!-- A:CPU-031 -->
- Data: `.byte expr[,…]`, `.word expr[,…]` <!-- A:CPU-032 -->
- Symbols: `name = expr` / `.equ name, expr` <!-- A:CPU-033 -->
- Alignment and fill: `.align n` pads to a multiple of `n`, `.fill count, value` emits `count` bytes; `ds count` is accepted as well. <!-- A:CPU-034 -->
- Variables: between `.virtual addr` and `.endv`, `name .byte ?`, `name .word ?` and `name .fill n` give addresses and store nothing; elsewhere `?` reserves memory. <!-- A:CPU-034b -->
- Text: `.text "str"` / `.ascii "str"` convert ASCII to PETSCII for the default upper-case/graphics set: `a`-`z` and `A`-`Z` both become codes `$41`-`$5A`, `\n` becomes RETURN (`$0D`), other ASCII characters (digits, punctuation, space) are unchanged, and characters above `$7F` are an error. The conversion applies to `.text` and `.ascii` only: a string or character literal in `.byte` is stored as its ASCII code (`.byte "a"` stores `$61`). <!-- A:CPU-036 -->
- Screen codes: `!scr "hello"` stores the codes for a direct write to screen RAM. Write lower case: `a`-`z` become `$01`-`$1A`, which are the capital letters of the default set. `!scr "HELLO"` stores `$48 $45 $4C $4C $4F`, which are graphics characters there and capitals only in the lower/upper-case set. `.enc` and `.scrcode` are not supported. <!-- A:CPU-046 -->
- `.equ` accepts both `name .equ expr` and `.equ name, expr`; `.fill count[, value]` and `.align n[, fill]` default the fill byte to 0. <!-- A:CPU-035 -->

## Tips and Tricks

### Basic Start Header

- PRG file = 2-byte little-endian load address + bytes <!-- A:CPU-037 -->
- Place a tokenized BASIC line at $0801, e.g. `10 SYS 4096` (token SYS = $9E) to jump to $1000 <!-- A:CPU-038 -->
- Ensure load-address at PRG start matches where BASIC was placed (e.g. $01 $08) <!-- A:CPU-039 -->
- Machine code may live at $1000 or directly after BASIC; adjust SYS target accordingly

### Display Text on Screen

1) KERNAL CHROUT (portable)
   - Put PETSCII byte in A; JSR $FFD2 to print at cursor. Handles charset mapping. <!-- A:CPU-040 -->
   - Use for portability and when charset may vary.
2) Direct screen writes (fast)
   - STA $0400,X writes VIC-II screen codes directly into the default screen RAM. Use when you control charset and need speed. <!-- A:CPU-041 -->
   - Color via STA $D800,X (4-bit color index); colour RAM is visible at `$D800` only while I/O is mapped in (`$01` bit 2 = 1 and not all-RAM). <!-- A:CPU-041 -->

Screen-code conversion

- Fixed text: let the assembler convert it, `!scr "hello"` in lower case (see Minimal Directives). <!-- A:CPU-046 -->
- A PETSCII letter code `$41`-`$5A` (upper-case ASCII has the same codes) becomes the screen code `$01`-`$1A`: screen = PETSCII - $40 (e.g. $41→$01). For text known only at run time, convert in a small loop. <!-- A:CPU-042 -->

This file is intentionally minimal: use `src/tools/translation/basicTokenizer.ts` / `src/tools/translation/assembler.ts` for tokenization/PRG building and `data/graphics/character-set.csv` for exact screen-code mappings. <!-- A:CPU-043 -->
