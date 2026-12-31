# Commodore 64 BASIC V2 Specification

## 1. Overview

C64 BASIC V2 is a line-numbered, interpreted, tokenised language stored in ROM.  
Each program consists of linked line records beginning at `$0801`, and executes sequentially unless redirected by explicit control flow. The interpreter manages variables, arrays, and strings in RAM regions immediately following the program text.

---

## 2. Memory and Program Layout

### 2.1 System Pointers (Zero Page) <!-- A:BAS-001 -->

| Name | Address | Meaning |
|------|----------|----------|
| **TXTTAB** | `$002B–002C` | Start of BASIC text (default `$0801`) |
| **VARTAB** | `$002D–002E` | Start of variable table |
| **ARYTAB** | `$002F–0030` | Start of array storage |
| **STREND** | `$0031–0032` | End of arrays (+1) |
| **FRETOP** | `$0033–0034` | Bottom of string storage |
| **MEMSIZ** | `$0037–0038` | Address above the highest BASIC RAM byte (`$A000` after power-up) |

Scalar variables start at `VARTAB`, directly after the program text, and arrays start at `ARYTAB`. Both grow upward. Strings grow downward from `MEMSIZ`, which holds `$A000` after power-up. <!-- A:BAS-040 -->
`ARYTAB` follows the scalar variables. Creating a new scalar after arrays exist moves the arrays up by 7 bytes. <!-- A:BAS-006 -->

---

### 2.2 BASIC Program Storage (PRG Format)

Each BASIC program in memory (and on disk/tape) is a contiguous block:

| Field | Size | Description |
|--------|------|-------------|
| Load address | 2 bytes | `$0801` little-endian; PRG file only, not in memory | <!-- A:BAS-002 -->
| Next line pointer | 2 bytes | Absolute address of next line | <!-- A:BAS-002 -->
| Line number | 2 bytes | 0–63999 (a larger number gives `?SYNTAX ERROR`) | <!-- A:BAS-003 -->
| Tokenised PETSCII text | variable | Zero-terminated statement list | <!-- A:BAS-002 -->
| Terminator | 2 bytes | Final `$0000` sentinel | <!-- A:BAS-002 -->

Pointers increase monotonically. The final record’s pointer references the terminator. <!-- A:BAS-002 -->
Tokenisation replaces keywords by single-byte codes (`$80–$CB`, including the operator tokens `$AA–$AE` for `+ - * / ↑` and `$B1–$B3` for `> = <`; π is `$FF`). <!-- A:BAS-004 -->
The tokenizer does not replace keywords inside quoted strings or after `REM`, and not in the data items of a `DATA` statement. <!-- A:BAS-034 -->
A line number alone, with nothing or only spaces after it, deletes that line instead of storing an empty line. A line that holds only `:` is stored. <!-- A:BAS-005 -->

---

## 3. Variables and Data Model

### 3.1 Variable Types

Each scalar variable occupies **7 bytes** in the variable table. <!-- A:BAS-006 -->
The first two bytes encode the name and type; the remaining five bytes store the data or descriptor. <!-- A:BAS-006 -->

| Type | Suffix | Range | Storage | Notes |
|------|---------|--------|----------|-------|
| **Real (Float)** | none | ±2.93873588×10⁻³⁹ … ±1.70141183×10³⁸ | 1-byte exponent + 4-byte mantissa | Default numeric type. A smaller magnitude becomes 0 without an error; a larger one gives `?OVERFLOW ERROR`. The 32-bit mantissa gives about 9.6 decimal digits, and `PRINT` shows 9. | <!-- A:BAS-007 A:BAS-026 -->
| **Integer** | `%` | −32768 … 32767 | 2 bytes (hi-lo) | High bit set on both name bytes; slower than float due to conversion. A value outside the range gives `?ILLEGAL QUANTITY ERROR`. | <!-- A:BAS-008 A:BAS-006 -->
| **String** | `$` | 0–255 chars | 1-byte length + 2-byte pointer | High bit set on second name byte; pointer references PETSCII data. A longer result gives `?STRING TOO LONG ERROR`. | <!-- A:BAS-009 A:BAS-006 -->
| **Boolean** | — | No separate type | Numeric | Comparisons give `0` (false) or `−1` (true). `IF` treats any non-zero value as true. | <!-- A:BAS-021 -->

#### Name Encoding

- Only the first two characters are significant (`CO` and `COUNT` are the same variable). <!-- A:BAS-010 -->
- Letters A–Z, digits 0–9; must start with a letter.
- Case-insensitive; stored uppercase.
- The type suffix distinguishes variants (`A`, `A%`, `A$`).
- `ST`, `TI` and `TI$` are reserved, and so is every floating-point name whose first two characters are `ST` or `TI` (`TIME`, `TIMER`, `START`, `STATE`, `STATUS`): reading such a name returns the status byte `ST` or the jiffy clock `TI` (a `TI`-name used as a number returns `TI`), and assigning to it gives `?SYNTAX ERROR`. Integer names (`TIME%`, `STATE%`) and string names starting with `ST` (`STATE$`) are ordinary variables; string names starting with `TI` (`TIMER$`) are aliases of `TI$`, so assigning a 6-character string sets the jiffy clock and any other length gives `?ILLEGAL QUANTITY ERROR`. A name that contains a keyword is tokenized at the keyword. It usually gives `?SYNTAX ERROR` (for example `TOTAL`, which contains `TO`), but at the start of a statement a name that starts with a statement keyword runs that statement on the rest of the text. `LET`, `REM` and `DATA` run or hide it without an error (`LETTER=1` is `LET TER=1`), and `PRINTER=1` is `PRINT ER=1`, which prints 0; `SYS` and other keywords that evaluate an expression or ignore trailing text behave the same way (`SYSTEM=1` is `SYS 0`, derived from the ROM, not run). `STOPWATCH=1` gives `?SYNTAX ERROR`, because `STOP` returns when text follows, as `END` does. A name that starts with `END`, `NEW` or `RUN` gives `?SYNTAX ERROR` or `?UNDEF'D STATEMENT ERROR`, and a keyword in the middle of a name gives `?SYNTAX ERROR`; avoid keyword substrings. <!-- A:BAS-011 -->
- When typed at the keyboard, a name can be as long as the 80-character line allows.

**Example collision:**

```
10 A$="1":AA$="2":AAA$="3":PRINT A$,AA$,AAA$
→ 1 3 3
```
<!-- A:BAS-010 -->

---

### 3.2 Internal Representation

| Offset | Field | Description |
|--------:|--------|-------------|
| 0–1 | Name (2 chars) with high bits as type markers | Identifier |
| 2–6 | Data payload | Depends on type |

**Encoding rules:**

- *Real*: ASCII name, 2nd byte zero if single char.  
- *Integer*: both name bytes have high-bit set.  
- *String*: only 2nd byte has high-bit set.

**Payload:**

- Real: exponent + mantissa (5 bytes).  
- Integer: 2-byte value, 3 bytes padding 0.  
- String: length (1 byte), pointer (2 bytes LE), padding 0s.

---

### 3.3 Arrays

Declared via `DIM`, e.g. `DIM A(7)` (indices 0–7).  
If a program uses an array without prior `DIM`, BASIC auto-DIMs it to 11 elements per dimension (0–10). <!-- A:BAS-012 -->
Re-DIMing → `?REDIM'D ARRAY ERROR`. <!-- A:BAS-012 -->
An index that is negative or above 32767 gives `?ILLEGAL QUANTITY ERROR`; an index above the dimension gives `?BAD SUBSCRIPT ERROR`. <!-- A:BAS-012 -->

#### Internal Layout

```
name(2) , offset_to_next(2) , dimensions(1) ,
length1(2) [, length2(2)...] , data...
```

- `offset_to_next` is the size in bytes of this array including its header (the distance to the next array). <!-- A:BAS-013 -->
- `dimensions` is the number of axes; its upper limit is not verified. <!-- A:BAS-013 -->
- Each `length` is the number of elements of that axis (dimension + 1), high byte first. The lengths are stored last axis first (`DIM A%(1,2)` stores 3, then 2). <!-- A:BAS-013 -->
- Elements are stored with the leftmost index varying fastest. <!-- A:BAS-013 -->
- Element sizes: Real 5 B, Integer 2 B (high byte first), String 3 B descriptor. <!-- A:BAS-013 -->

**Examples:**

```
DIM C%(2,3)  → 3×4 = 12 integers
DIM S$(1,2,3) → 2×3×4 = 24 string descriptors
```

---

### 3.4 Strings

Strings hold PETSCII text of up to 255 chars.  
The descriptor’s pointer targets either:

- an in-place literal within BASIC text (for quoted constants), or  
- an allocated region in the **string heap** (descending from `FRETOP`).

New strings are created whenever:

- concatenation (`+`),
- substring (`LEFT$`, `MID$`, `RIGHT$`),
- or runtime expression evaluation occurs.

Garbage collection exists (`$B526`): it runs when string space is exhausted and on every `FRE()` call, and can pause the program noticeably. <!-- A:BAS-022 -->
`CLR` or `NEW` frees all strings.

**Efficiency notes**

- Prefer `PRINT A$;B$` instead of `PRINT A$+B$` (no new allocation).  
- Define and reuse variables to prevent heap growth.  
- String operations in direct mode create temporary strings in the same way.

**Advanced manipulation:**  
Changing the length and pointer of the 7-byte entry of a string variable (found through `PTRGET`; the first created scalar variable is at `VARTAB`) can create scrolling or “windowed” text effects without copying data. Not verified; a pointer into program text is not protected from garbage collection.

---

### 3.5 Variable Optimisation Guidelines

- Declare scalar variables before arrays (avoids array shifting).  
- Use short two-character names for speed.  
- Avoid redundant `LET`.  
- Keep string operations minimal in loops.  
- Use `FRE(0)` to inspect available memory. It returns a signed 16-bit value, so a result above 32767 is shown as a negative number: add 65536. <!-- A:BAS-019 -->  
- To locate start of variable table:

  ```
  VT = PEEK(46)*256 + PEEK(45)
  ```

---

## 4. Operators <!-- A:BAS-014 -->

| Rank | Operators | Description |
|------|------------|-------------|
| 1 | `^` | Exponentiation |
| 2 | unary `+ −` | Sign prefix |
| 3 | `* /` | Multiplication / Division |
| 4 | `+ −` | Addition, Subtraction, String concatenation |
| 5 | `< <= = >= > <>` | Comparison |
| 6 | `NOT` | Logical NOT / bitwise invert |
| 7 | `AND` | Logical AND / bitwise AND |
| 8 | `OR` | Logical OR / bitwise OR |

Parentheses can nest at least 30 levels (measured on VICE 3.11); the limit was not determined above 30 (probably stack depth), and it is not 10. <!-- A:BAS-015 -->
Division by 0 → `?DIVISION BY ZERO ERROR`. <!-- A:BAS-016 -->
`AND`, `OR` and `NOT` convert their operands to signed 16-bit integers and act bitwise on them (`NOT 5` is −6). <!-- A:BAS-029 -->

---

## 5. Syntax Definition (EBNF)

Informal summary for program analysis; not verified against the ROM parser (valid programs may be rejected, for example `A+NOT B`; `GET#`, `INPUT#`, `PRINT#` and the print-only `TAB(` and `SPC(` are simplified). <!-- A:BAS-017 -->

```
program      = { line }, endmarker ;
line         = nextptr word , lineno word , stmtlist , 0x00 ;
stmtlist     = statement , { ":" , statement } ;

statement =
  "REM" , { <any PETSCII except CR> } |
  "FOR" , var , "=" , expr , "TO" , expr , [ "STEP" , expr ] |
  "NEXT" , [ var , { "," , var } ] |
  "IF" , expr , ( "THEN" , ( stmtlist | lineno ) | "GOTO" , lineno ) |
  ( "GOTO" | ( "GO" , "TO" ) ) , lineno |
  "GOSUB" , lineno | "RETURN" |
  "ON" , expr , ( "GOTO" | "GOSUB" ) , lineno , { "," , lineno } |
  "DEF" , "FN" , fnname , "(" , var , ")" , "=" , expr |
  "INPUT" , [ string , ";" ] , varlist | "INPUT#" , expr , "," , varlist |
  "GET" , varlist | "GET#" , expr , "," , var |
  "PRINT" , [ printlist ] | "PRINT#" , expr , [ "," , printlist ] |
  "OPEN" , expr , [ "," , expr , [ "," , expr , [ "," , expr ] ] ] |
  "CLOSE" , expr | "CMD" , expr , [ "," , printlist ] |
  "LOAD" , [ fname [ "," , dev [ "," , secdev ] ] ] |
  "SAVE" , [ fname [ "," , dev [ "," , secdev ] ] ] |
  "VERIFY" , [ fname [ "," , dev [ "," , secdev ] ] ] |
  "READ" , varlist | "RESTORE" | "DATA" , datalist |
  "POKE" , expr , "," , expr |
  "WAIT" , expr , "," , expr , [ "," , expr ] |
  "SYS" , expr | [ "LET" ] , var , "=" , expr |
  "DIM" , var , "(" , expr , { "," , expr } , ")" , { "," , var , "(" , expr , { "," , expr } , ")" } |
  "RUN" , [ lineno ] | "STOP" | "END" | "CONT" |
  "LIST" , [ listRange ] | "NEW" | "CLR" ;

printlist = { expr | "TAB(" , expr , ")" | "SPC(" , expr , ")" | ";" | "," } ;

expr  = term , { "OR" , term } ;
term  = factor , { "AND" , factor } ;
factor= [ "NOT" ] , relation ;
relation = sum , { ( "=" | "<" | ">" | "<=" | ">=" | "<>" ) , sum } ;
sum   = product , { ( "+" | "-" ) , product } ;
product = unary , { ( "*" | "/" ) , unary } ;
unary = [ "+" | "-" ] , power ;
power = primary , { "^" , unary } ;
primary = number | string | var | fncall | "FN" , fnname , "(" , expr , ")" | "(" , expr , ")" ;

fncall = ( "SGN" | "INT" | "ABS" | "USR" | "FRE" | "POS" | "SQR" | "RND" |
           "LOG" | "EXP" | "COS" | "SIN" | "TAN" | "ATN" | "PEEK" | "LEN" |
           "STR$" | "VAL" | "ASC" | "CHR$" ), "(" , expr , ")" |
         ( "LEFT$" | "RIGHT$" ) , "(" , expr , "," , expr , ")" |
         "MID$" , "(" , expr , "," , expr , [ "," , expr ] , ")" ;
```

---

## 6. Commands and Functions <!-- A:BAS-004 -->

**Flow Control**  
`FOR–TO–STEP–NEXT`, `IF–THEN`, `GOTO`, `GOSUB`, `RETURN`, `ON–GOTO/GOSUB`, `DEF FN`.

**Input/Output**  
`INPUT`, `INPUT#`, `GET`, `PRINT`, `PRINT#`, `SPC(n)`, `TAB(n)`, `POS()`.

**File Operations**  
`LOAD`, `SAVE`, `VERIFY`, `OPEN`, `CLOSE`, `CMD`, `ST`.

**Data Access**  
`DATA`, `READ`, `RESTORE`.

**Math / Logic**  
`ABS`, `ATN`, `COS`, `EXP`, `INT`, `LOG`, `RND`, `SGN`, `SIN`, `SQR`, `TAN`;  
Operators `+ − * / ^ AND OR NOT`.

**String Processing**  
`LEN`, `LEFT$`, `RIGHT$`, `MID$`, `STR$`, `VAL`, `ASC`, `CHR$`, `+` (concat).

**Memory / System**  
`PEEK`, `POKE`, `WAIT`, `SYS`, `USR`.

**Program Control**  
`RUN`, `STOP`, `END`, `CONT`, `NEW`, `CLR`, `LIST`, `FRE(0)`.

Constants: `π`, `TI`, `TI$`.

---

## 7. Keywords and Abbreviations (BASIC V2) <!-- A:BAS-018 -->

The table lists the 68 word tokens in token order; the 8 symbol operator tokens (`+ - * / ^ > = <`) are listed in section 2.2. In `Abbrev.`, lower-case letters are typed unshifted and the last letter is typed with SHIFT; the tokenizer takes the first keyword in this order that matches. `—` means the keyword has no shorter abbreviation. Typing the keyword with a shifted last letter does not always give the keyword: `inpuT` and `prinT` match `INPUT#` and `PRINT#` first, because those precede `INPUT` and `PRINT` in the table. Write `INPUT` and `PRINT` in full. `?` is accepted as `PRINT`.
Abbreviations are a property of keyboard input (typed into the screen editor, such as the keyboard feed of VICE). `c64_input` `write_text` sends letters as unshifted PETSCII, so it cannot type the SHIFT letter of an abbreviation except as a `{$xx}` code or raw byte (not verified). `upload_run_basic` tokenizes on the host and expands only `?`; `gO20` becomes the keyword `GO` (token `$CB`) followed by 20, which is a syntax error at run time because GO needs TO, and `sT` becomes the variable `ST`. In programs sent to `upload_run_basic`, write every keyword in full. <!-- A:BAS-063 -->

| Hex | Keyword | Abbrev. | Keystroke | Description |
|------|----------|----------|------------|-------------|
| 80 | END | eN | E + Shift-N | End program |
| 81 | FOR | fO | F + Shift-O | Loop start |
| 82 | NEXT | nE | N + Shift-E | Loop end |
| 83 | DATA | dA | D + Shift-A | Literal data |
| 84 | INPUT# | iN | I + Shift-N | File input |
| 85 | INPUT | — | — | Keyboard input |
| 86 | DIM | dI | D + Shift-I | Array declaration |
| 87 | READ | rE | R + Shift-E | Read DATA |
| 88 | LET | lE | L + Shift-E | Assignment |
| 89 | GOTO | gO | G + Shift-O | Branch |
| 8A | RUN | rU | R + Shift-U | Execute program |
| 8B | IF | — | — | Conditional |
| 8C | RESTORE | reS | R,E + Shift-S | Reset DATA pointer |
| 8D | GOSUB | goS | G,O + Shift-S | Subroutine |
| 8E | RETURN | reT | R,E + Shift-T | Return |
| 8F | REM | — | — | Comment |
| 90 | STOP | sT | S + Shift-T | Halt |
| 91 | ON | — | — | Indexed branch |
| 92 | WAIT | wA | W + Shift-A | Wait for mask |
| 93 | LOAD | lO | L + Shift-O | Load file |
| 94 | SAVE | sA | S + Shift-A | Save file |
| 95 | VERIFY | vE | V + Shift-E | Verify file |
| 96 | DEF | dE | D + Shift-E | Define FN |
| 97 | POKE | pO | P + Shift-O | Write memory |
| 98 | PRINT# | pR | P + Shift-R | Output to file |
| 99 | PRINT | ? | ? key | Output to screen |
| 9A | CONT | cO | C + Shift-O | Continue |
| 9B | LIST | lI | L + Shift-I | List program |
| 9C | CLR | cL | C + Shift-L | Clear vars |
| 9D | CMD | cM | C + Shift-M | Redirect output |
| 9E | SYS | sY | S + Shift-Y | Call machine code |
| 9F | OPEN | oP | O + Shift-P | Open device |
| A0 | CLOSE | clO | C,L + Shift-O | Close device |
| A1 | GET | gE | G + Shift-E | Read char |
| A2 | NEW | — | — | Clear program |
| A3 | TAB( | tA | T + Shift-A | Tab cursor |
| A4 | TO | — | — | Range keyword |
| A5 | FN | — | — | Function prefix |
| A6 | SPC( | sP | S + Shift-P | Space in print |
| A7 | THEN | tH | T + Shift-H | IF branch |
| A8 | NOT | nO | N + Shift-O | Logical NOT |
| A9 | STEP | stE | S,T + Shift-E | Loop increment |
| AF | AND | aN | A + Shift-N | Logical AND |
| B0 | OR | — | — | Logical OR |
| B4 | SGN | sG | S + Shift-G | Sign |
| B5 | INT | — | — | Floor: the largest integer not above the argument (`INT(-3.7)` is -4) | <!-- A:BAS-069 -->
| B6 | ABS | aB | A + Shift-B | Absolute |
| B7 | USR | uS | U + Shift-S | User routine |
| B8 | FRE | fR | F + Shift-R | Free memory |
| B9 | POS | — | — | Cursor position |
| BA | SQR | sQ | S + Shift-Q | Square root |
| BB | RND | rN | R + Shift-N | Random number |
| BC | LOG | — | — | Natural log |
| BD | EXP | eX | E + Shift-X | Exponent |
| BE | COS | — | — | Cosine |
| BF | SIN | sI | S  + Shift-I | Sine |
| C0 | TAN | — | — | Tangent |
| C1 | ATN | aT | A + Shift-T | Arctangent |
| C2 | PEEK | pE | P + Shift-E | Read memory |
| C3 | LEN | — | — | String length |
| C4 | STR$ | stR | S,T + Shift-R | Number→String |
| C5 | VAL | vA | V + Shift-A | String→Number |
| C6 | ASC | aS | A + Shift-S | ASCII code |
| C7 | CHR$ | cH | C + Shift-H | Code→Char |
| C8 | LEFT$ | leF | L,E + Shift-F | Left substring |
| C9 | RIGHT$ | rI | R + Shift-I | Right substring |
| CA | MID$ | mI | M + Shift-I | Middle substring |
| CB | GO | — | — | Only valid as `GO TO` (same as GOTO); `GO SUB` gives `?SYNTAX ERROR` | <!-- A:BAS-070 -->

---

## 8. System Constants and Status

| Name | Meaning | Typical Range |
|------|----------|----------------|
| `π` | 3.14159265 | Constant (π character, token `$FF`) | <!-- A:BAS-020 -->
| `ST` | I/O status byte | Serial bus: bit 6 = end of file, bit 7 = device not present; other devices use other bits | <!-- A:BAS-020 -->
| `TI` | System tick counter | 1/60 s resolution (about 60 ticks per second) | <!-- A:BAS-020 A:KRN-001 -->
| `TI$` | Time string | "hhmmss" | <!-- A:BAS-020 -->
| `FRE(0)` | Free memory in bytes, as a signed 16-bit value (negative above 32767; add 65536) | 0–38909 at power-up (the banner shows 38911) | <!-- A:BAS-019 -->
| `TRUE` | −1 ($FFFF) | Result of a true comparison (no keyword) | <!-- A:BAS-021 -->
| `FALSE` | 0 | Result of a false comparison (no keyword) | <!-- A:BAS-021 -->

### 8.1 Screen colours: change or set the border color and background color

`POKE 53280,c` ($D020) sets the border colour and `POKE 53281,c` ($D021) the background colour. <!-- A:VIC-032 -->
Colour numbers `c`: 0 black, 1 white, 2 red, 3 cyan, 4 purple, 5 green, 6 blue, 7 yellow, 8 orange, 9 brown, 10 light red, 11 dark gray, 12 medium gray, 13 light green, 14 light blue, 15 light gray. <!-- A:VIC-039 -->

---

## 9. Validation Rules

- Line numbers: 0–63999. <!-- A:BAS-003 -->
- Each program ends with `$0000` sentinel. <!-- A:BAS-002 -->
- Parentheses can nest at least 30 levels (section 4). <!-- A:BAS-015 -->
- Array redefinition → `?REDIM'D ARRAY ERROR`. <!-- A:BAS-012 -->
- Division by zero → `?DIVISION BY ZERO ERROR`. <!-- A:BAS-016 -->
- Out of memory → `?OUT OF MEMORY ERROR`; a string longer than 255 characters → `?STRING TOO LONG ERROR`. <!-- A:BAS-009 A:BAS-016 -->
- A keyword inside a variable name is tokenized: usually `?SYNTAX ERROR`; for example a name at the start of a statement that begins with `LET`, `REM`, `DATA` or `PRINT` is executed or hidden without an error. <!-- A:BAS-011 -->

---

## 10. Performance and Optimisation Guidelines

C64 BASIC V2 is fully interpreted and float-based. Optimise by reducing parsing, conversions, and heap movement. Every line lookup and variable access incurs cost; fast programs minimise interpreter work.

### 10.1 Execution Model

- Each line is linked. `GOTO`, `GOSUB` and `IF…THEN <line>` search forward from the current line when the target line number is higher, and from the start of the program otherwise, so a backward jump costs more the later the target is in the program. <!-- A:BAS-023 -->
- Keywords are tokenised; variables and literals parsed at runtime.
- Numeric work is float unless explicitly integer; type conversions are slow.

### 10.2 Variables

- Only first two name letters count—use short names.
- Define scalars before arrays; new scalars shift arrays by 7 B each.
- Floats are faster than integers; mixed arithmetic incurs conversion. Integer arrays are for saving memory (2 bytes per element instead of 5), not for speed.
- `FRE(0)` scans all variables—use sparingly.
- Use 0 and −1 for Boolean logic.

### 10.3 Arrays

- Always `DIM`; undeclared arrays auto-DIM 11 elements per dimension.
- Re-DIM → error; index 0–32767 only.
- Keep dimensions small and fixed; leftmost index varies fastest.

### 10.4 Arithmetic

- Replace `^` with multiplication; pre-compute constants and function results.
- Avoid mixing integers and floats (not measured).
- Keep loops tight; the interpreter re-parses the statement text on every iteration (not measured).

### 10.5 Strings

- Heap grows downward; garbage collection runs when it is exhausted and on `FRE()`.
- Avoid `A$=A$+B$` in loops; prefer `PRINT A$;B$`.
- BASIC V2 has no `MID$(A$,p,n)=...` assignment (that is BASIC 4 and 7); to change part of a string, build a new string with `LEFT$`, `MID$` and `RIGHT$`. <!-- A:BAS-064 -->
- `CLR` deletes every variable and array, forgets all open files without closing them (CLALL zeroes the file count and resets the channels (CLRCHN sends UNLISTEN or UNTALK to a serial channel), but no CLOSE is sent, so data written to a drive file is not flushed; `CLOSE` files first) and resets the stack and the `DATA` pointer; <!-- A:BAS-072 --> use it only at the start of a program or before reserving memory. `LEFT$/RIGHT$/MID$` create new descriptors—use sparingly.

### 10.6 Control Flow

- Prefer `FOR…NEXT` to manual `GOTO` loops.
- Keep `IF` expressions short (not measured).
- Combine short statements with `:`. A line typed at the keyboard is limited to 80 characters; a program sent to `upload_run_basic` may use up to 250 bytes per line after tokenizing. <!-- A:BAS-063 A:BAS-063b -->

### 10.7 Program Structure & I/O

- Put constants/setup early; `DATA` and rarely used routines last.
- Remove `REM` in loops; still parsed.
- Minimise disk/tape/printer I/O; buffer in memory.
- `CMD` redirection is slow—set once.
- Avoid frequent `TI$`; use loop counters instead.
- Use `SYS` for time-critical routines.

### 10.8 Memory Use

- Each scalar = 7 B; an array stores a header of 5 + 2 bytes per dimension followed by its elements. <!-- A:BAS-013 -->
- Pack short related statements on one line.
- Write keywords in full. Abbreviations save characters only when typed at the keyboard (see section 7); `upload_run_basic` expands only `?` and has no 80-character limit. <!-- A:BAS-063 -->
- `CLR` deletes every variable and array; it cannot drop only unused ones.

### 10.9 Summary

Fast BASIC = minimal parsing, fixed data, short names, reused strings, few allocations.  
Define vars early, pre-DIM arrays, keep loops shallow, and avoid heap churn.  

---

## 11. Writing Games Efficiently in BASIC

C64 BASIC games rely on careful screen, input, and timing control. Interpreter speed limits frame rate; optimise for responsiveness, not raw throughput.

### 11.1 Core Strategy

- BASIC handles logic; graphics/sound via `POKE` to hardware.
- Use fixed variables and arrays; avoid runtime string creation.
- Keep main loop short and predictable.

### 11.2 Screen Handling

- Screen RAM $0400 (1024 dec); Colour RAM $D800 (55296 dec). <!-- A:BAS-025 -->
- `PRINT` is slow; use direct writes:

  ```basic
  POKE1024+X+40*Y,CHR
  POKE55296+X+40*Y,CL
  ```

- Redraw only modified cells; update deltas, not full screen.
- For static backgrounds, draw once, then update moving parts.
- Clear the screen with `PRINT CHR$(147)` once; loop over a memory range only for a sub-area that must be cleared without moving the cursor.

### 11.3 Delta Updates

- Track old/new positions; erase previous cell, draw new one.
- Use flags or small arrays for active objects only.
- Skip unchanged elements; BASIC loops are costly.

### 11.4 Timing (Delays)

- **Do not delay by default**—BASIC is slower than 50 Hz refresh.
- Add timing only for pacing (slow motion, animation rhythm, cross-platform consistency, or sync with music).  
- Implement fixed-step gating, not busy-waits:

  ```basic
  T=TI:D=T-T0:IF D<0 THEN D=D+5184001
  IF D>=N THEN T0=T:GOSUB 1000
  ```

  → limits maximum update rate without freezing input. `TI` is read once per pass. The `D<0` correction handles the midnight rollover: the KERNAL clock counts $000000 to $4F1A00 (5,184,000) and then returns to 0, a period of 5,184,001 jiffies, so after the rollover `TI-T0` is negative and, without the correction, would stay below `N` until the clock catches up with `T0`.
- Avoid `FOR T=1 TO N:NEXT` and tight wait loops; they waste CPU.
- If the game already runs slower than `N`, no wait occurs.

### 11.5 Movement & Input

- Move by arithmetic deltas (`X=X+DX`); keep signed `DX/DY`.
- Keyboard: `GET A$` returns at once, with an empty string when no key was pressed; avoid `INPUT`. Key codes: `c64://basic/pitfalls`, "Read a key without waiting".

  ```basic
  GETK$:IFK$<>""THEN...
  ```

- Joystick port 2 @ $DC00 (56320); a bit reads 0 while the direction or fire button is active: <!-- A:BAS-024 -->

  | Bit | Function | Mask |
  |------|-----------|------|
  | 0 | Up | 1 |
  | 1 | Down | 2 |
  | 2 | Left | 4 |
  | 3 | Right | 8 |
  | 4 | Fire | 16 |
  Example:  
  `J=PEEK(56320):IF(JAND1)=0THENPY=PY-1`

### 11.6 Sprites & Graphics

- VIC sprite enable $D015; positions $D000–$D00F; colours $D027–$D02E. <!-- A:BAS-025 -->
- Pre-load sprite data; update only X/Y each frame via `POKE`.
- VIC renders asynchronously—BASIC handles motion logic only.

### 11.7 Sound

- SID base $D400. <!-- A:BAS-025 -->  
- Store freq/envelope tables in DATA or arrays; `POKE` directly each frame.

### 11.8 Memory & Performance

- Use integer arrays for coordinates/counters to save memory (2 bytes per element instead of 5); arithmetic on integers is not faster.  
- Variable lookup is a linear search of the variable table, so variables created first are found fastest.
- Avoid `PRINT` during play; write HUD directly to screen RAM.  
- For scrolling, shift indices or viewport pointers instead of copying memory.  
- Reuse data structures; avoid new strings inside loop.

### 11.9 Example Loop Skeleton

```basic
10 T0=TI:GETK$
20 GOSUB1000:REM LOGIC
30 GOSUB2000:REM DRAW
40 T=TI-T0:IF T<0 THEN T=T+5184001
41 IF T<2 THEN 40:REM WAITS FOR THE 2ND JIFFY TICK AFTER LINE 10
50 GOTO10
```

→ Line 40 reads `TI` once per pass and adds 5,184,001 when the clock has rolled over since line 10 (a plain `TI-T0<2` would never end across the rollover, because `TI` stays below `T0` for the next 24 hours). The wait ends at the second jiffy tick after `T0` was read. The loop leaves line 41 right after a tick, so if the statements between line 41 and the read of `T0` in line 10 take less than one jiffy (16.7 ms), the next `T0` is read just after that tick and a pass lasts 2 jiffies (33.3 ms, at most 30 passes per second); only the first pass starts at an arbitrary phase. If those statements take longer than one jiffy, the next `T0` is read after the following tick and the pass lasts 3 jiffies, so the period depends on the elapsed time and the cost of the logic and drawing. The KERNAL jiffy clock runs at about 60 Hz on PAL and NTSC machines alike (it is not the 50 Hz PAL frame rate). The skeleton therefore runs at no more than 30 passes per second on both standards, and slower when the body is long. <!-- A:BAS-071 -->
For exact pacing wait for a `TI` edge (`10 T=TI` then `20 IF T=TI THEN 20`), which takes up to one jiffy. The gate in section 11.4 (`D>=N`) runs N-1 to N jiffies after `T0` was set at an arbitrary time; when `T0` is set in the same statement that detects the gate, the period is close to N jiffies. <!-- A:BAS-071 -->
For gating without blocking, use the gate from section 11.4 with `N=2`. Use the blocking form only when motion needs slowing.

### 11.10 Summary

Efficient BASIC games minimise interpreter overhead.  
Use `POKE/PEEK` for graphics and input, delta redraw for movement, fixed-step gating only when required, and pre-allocated variables for state.  
Result: smooth, responsive gameplay within BASIC’s limits.

### 11.11 Bundled Examples

`data/basic/examples/audio/*.bas` use register values for the PAL clock (985248 Hz; NTSC plays about 4 % higher, and the notes are timed by `FOR` loops that run about 4 % faster on NTSC, so the tempo rises too; the loops are for demonstration only): frequency = value * 985248 / 2^24, low byte at `$D400` (54272) and high byte at `$D401` (54273). <!-- A:BAS-065 -->
`TAB(n)` moves the cursor only to the right: it prints n minus the current column spaces and nothing when n is not larger than the column. `data/basic/examples/video/wave.bas` therefore uses one `TAB` per row and 23 rows. The carriage return after `PRINT CHR$(147)` leaves the cursor on row 1, so the 23 stars are printed on rows 1 to 23, the cursor ends on row 24 and the screen does not scroll (measured in VICE 3.11). <!-- A:BAS-066 -->
