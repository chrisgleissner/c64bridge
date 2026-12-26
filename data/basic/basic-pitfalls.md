# BASIC Pitfalls Quickref

Common mistakes and gotchas when writing Commodore BASIC v2 programs.

## Quotation Handling

**Problem:** An opening quote without a closing quote extends the string to the end of the line. At the end of a line this is accepted (`PRINT "HELLO` prints `HELLO`), but any `:` and further statements after the quote become part of the string. <!-- A:BAS-030 -->

```basic
10 PRINT "HELLO:PRINT 2
```

This line prints `HELLO:PRINT 2`; the second `PRINT` is never run.

**Solution:** Close string literals with a matching double quote.

```basic
10 PRINT "HELLO WORLD"
```

**Escaping quotes:** BASIC v2 has no escape sequence. Use `CHR$(34)` for embedded quotes. <!-- A:BAS-031 -->

```basic
10 PRINT "HE SAID " + CHR$(34) + "HELLO" + CHR$(34)
```

## Line Length Limits

**Problem:** The screen editor takes one logical line of at most 80 characters (2 physical screen lines). Characters typed beyond the 80th start a new logical line, so the part before the 80th character is not stored, and only the overflow is entered as a line and gives an error such as `?SYNTAX ERROR`. <!-- A:BAS-032 -->
The limit applies to typed input only. A program sent to `upload_run_basic` is tokenized on the host and stored directly, so the 80-character limit is not enforced there; the tool also does not expand keyword abbreviations (only `?`). <!-- A:BAS-063 -->
A stored line can hold at most 250 bytes of text after tokenizing. The ROM looks for the end of a line with an 8-bit index, so a longer line (typically a generated `DATA` line) makes `LOAD` or the program hang. `upload_run_basic` rejects it and names the line; split it. <!-- A:BAS-063b -->

**Solution:** Break long statements across multiple numbered lines.

```basic
10 A=1:B=2:C=3
20 D=A+B+C
```

**Multi-statement lines:** Use `:` to separate statements, but watch total character count.

## Line Numbers

**Problem:** Line numbers must be 0-63999; a larger number gives `?SYNTAX ERROR`. BASIC V2 has no renumber command; leave gaps between line numbers. <!-- A:BAS-003 -->

**Best practice:** Use increments of 10 (e.g., 10, 20, 30) to leave room for insertions.

```basic
10 REM MAIN LOOP
20 FOR I=1 TO 10
30 PRINT I
40 NEXT I
```

## Tokenization Issues

**Problem:** BASIC tokenizes keywords in program lines, which affects string matching.

**DATA is not affected:** the tokenizer leaves the rest of a `DATA` statement untokenized, so keywords in `DATA` read back as text. Quoted strings and text after `REM` are also left untokenized. <!-- A:BAS-034 -->

```basic
10 DATA PRINT,GOTO,END
20 READ A$,B$,C$
30 PRINT A$  :REM DISPLAYS "PRINT"
```

## Variable Names

**Problem:** Only the first two characters are significant. `SPEED` and `SPECIAL` both resolve to `SP`. <!-- A:BAS-010 -->
A name that contains a keyword is tokenized at the keyword, wherever it appears. `TOTAL` (contains `TO`) and `SCORE` (contains `OR`) give `?SYNTAX ERROR`. <!-- A:BAS-011 -->
Some names do not fail but change meaning. A name that starts with any statement keyword runs that statement on the rest of the text, so `PRINTER=1` is `PRINT ER=1` and prints 0, and `SYSTEM=1` is `SYS TEM=1`, which is `SYS 0` (`PRINTER=1` checked in VICE; `SYSTEM=1` derived from the ROM and not run, because it would jump to address 0). `STOPWATCH=1` gives `?SYNTAX ERROR`, because `STOP` returns when text follows, as `END` does. Further cases: `LETTER=1` is `LET TER=1`, `REMAINING=5` becomes a comment, `DATAX=1` becomes a `DATA` statement, each only at the start of a statement. `ENDING=1` and `NEWS=1` give `?SYNTAX ERROR`, because `END` and `NEW` do nothing when more text follows them on the statement. `RUNNER=1` clears all variables and then gives `?UNDEF'D STATEMENT ERROR`, because `RUN` followed by text is a `GOTO` to a line number that does not exist. A keyword in the middle of a name (`AEND=1`, `XREM=1`) gives `?SYNTAX ERROR`. Avoid keyword substrings in names entirely. <!-- A:BAS-011 -->
Every floating-point name whose first two characters are `TI` or `ST` collides with `TI` or `ST` (`TI%`-style integer names and `ST`-prefixed string names such as `STATE$` are ordinary variables; `TIMER$` is an alias of `TI$`): `TIMER=5` and `TIME=5` give `?SYNTAX ERROR`, `STATE=3` and `STATUS=1` give `?SYNTAX ERROR`, and reading `STATE` returns the status byte `ST` (0 unless an I/O error occurred), reading `TIMER` returns the jiffy clock. Use other first letters, for example `CT` or `TM`. <!-- A:BAS-011 -->

```basic
10 SPEED=10
20 SPECIAL=20
30 PRINT SPEED  :REM PRINTS 20, NOT 10
```

**Solution:** Use unique first-two-character combinations.

```basic
10 SP=10
20 SZ=20
```

## Array Dimensions

**Problem:** An array used without `DIM` gets dimension 10 (indices 0-10, 11 elements). `DIM A(10)` also creates 11 elements (0-10). <!-- A:BAS-012 -->

**Solution:** Explicitly dimension arrays to the exact size needed and remember the 0 index.

```basic
10 DIM A(9)  :REM CREATES 10 ELEMENTS (0-9)
20 FOR I=0 TO 9
30 A(I)=I*2
40 NEXT I
```

## String Concatenation

**Problem:** Two string variables written next to each other are not concatenated. <!-- A:BAS-037 -->

```basic
10 A$="HELLO"
20 B$="WORLD"
30 C$=A$+B$  :REM WORKS
40 D$=A$B$   :REM SYNTAX ERROR
```

**Solution:** Use `+` for concatenation.

## Floating Point Precision

**Problem:** BASIC uses 5-byte floating point with limited precision (about 9 digits). Rounding errors accumulate. <!-- A:BAS-038 -->

```basic
10 A=0
20 FOR I=1 TO 10:A=A+0.1:NEXT I
30 PRINT A=1  :REM PRINTS 0 (FALSE), THOUGH A PRINTS AS 1
```

A single sum such as `0.1+0.1+0.1=0.3` can still compare true: the three additions happen to give exactly the stored value of 0.3. The comparison itself is exact (exponent and all four mantissa bytes), not tolerant. <!-- A:BAS-038 -->

**Solution:** Use integer arithmetic when exact values are required, or compare against a small tolerance.

```basic
10 A=1+1+1
20 B=A/10
30 IF ABS(B-0.3)<0.0001 THEN PRINT "CLOSE ENOUGH"
```

## Device Numbers

**Problem:** A serial-bus device number (4 to 30) with no device behind it gives `?DEVICE NOT PRESENT ERROR` when `OPEN` sends a file name (or a missing-file error from the drive). <!-- A:BAS-039 -->

- Device 0: Keyboard
- Device 1: Cassette
- Device 2: RS-232
- Device 3: Screen
- Device 4-7: Printers
- Device 8-11: Disk drives

`OPEN` with a file name on a serial device that is absent ends the program with `?DEVICE NOT PRESENT ERROR`; BASIC V2 has no `ON ERROR`. <!-- A:BAS-068 -->
`OPEN` without a file name (for example `OPEN 15,8,15`) does not touch the serial bus. <!-- A:BAS-068 -->

### Check whether a drive is connected (BASIC)

Test for the drive before the first `OPEN` with a name: the `CLOSE` after an `OPEN` without a name addresses the drive, and `ST` is then -128 when no device answers and 0 when one does. The program goes on in both cases. <!-- A:BAS-073 -->

```basic
10 OPEN 15,8,15:CLOSE 15
20 IF ST<0 THEN PRINT "NO DRIVE 8":END
```

## Memory Conflicts

**Problem:** The BASIC program, then variables and then arrays grow upward from `$0801`. Strings grow downward from MEMSIZ, which points to `$A000` by default (the highest BASIC RAM byte is `$9FFF`). The two areas can collide. <!-- A:BAS-040 -->

**Symptoms:** `OUT OF MEMORY` errors or system crashes.

**Solution:** Monitor free memory with `FRE(0)` and keep programs compact. `FRE(0)` is a signed 16-bit value, so with more than 32767 bytes free it prints a negative number (for example -26627 for 38909 bytes): add 65536. <!-- A:BAS-019 -->

```basic
10 F=FRE(0):IF F<0 THEN F=F+65536
20 PRINT F  :REM FREE BYTES
```

## GOTO/GOSUB Loops

**Problem:** `GOSUB` without a matching `RETURN` fills the 6510 stack. A program that nests `GOSUB` calls endlessly stops with `?OUT OF MEMORY ERROR` (measured on VICE 3.11 for `10 N=N+1:GOSUB 10` started by `RUN`: N reaches 24, so 23 nested `GOSUB` calls complete and the 24th fails). The depth available depends on other stack use such as active `FOR` loops. <!-- A:BAS-041 -->

**Solution:** Structure programs with main loops and balanced subroutine calls.

```basic
10 FOR I=1 TO 10
20 GOSUB 100
30 NEXT I
40 END
100 PRINT I
110 RETURN
```

## Timing and Speed

**Problem:** BASIC is interpreted and slow compared with machine code. Tight loops with many operations lag.

**Solution:** Optimize hot loops, minimize array access, and consider assembly for performance-critical code.

```basic
10 REM SLOW
20 FOR I=1 TO 1000
30 A=A+1:B=B+1:C=C+1
40 NEXT I

10 REM FASTER
20 FOR I=1 TO 1000
30 A=A+1
40 NEXT I:B=A:C=A
```

## Read a key without waiting (GET)

`GET A$` takes one key from the keyboard buffer and returns at once; `A$` is empty when no key was pressed. It works only in a program, not in direct mode. <!-- A:BAS-075 -->

```basic
10 REM WAIT FOR ANY KEY
20 GET A$:IF A$="" THEN 20
30 REM GAME LOOP: ACT ON A KEY, GO ON WITHOUT ONE
40 GET A$:IF A$="" THEN 90
50 IF A$=CHR$(17) THEN Y=Y+1:REM CURSOR DOWN
60 IF A$=CHR$(145) THEN Y=Y-1:REM CURSOR UP
70 IF A$=CHR$(157) THEN X=X-1:REM CURSOR LEFT
80 IF A$=CHR$(29) THEN X=X+1:REM CURSOR RIGHT
90 IF A$<>CHR$(13) THEN 40:REM RETURN ENDS THE LOOP
```

Empty the buffer before you wait for an answer: `POKE 198,0`. <!-- A:BAS-076 -->
While held, only the cursor, INST/DEL and space keys repeat; `POKE 650,128` makes all keys repeat. <!-- A:MEM-131 -->

## Input Quirks

**Problem:** An `INPUT` that is aborted with `RUN/STOP` or `RUN/STOP-RESTORE` can leave variables unchanged or partially set (not verified).

**Solution:** Validate inputs and handle empty/invalid responses.

```basic
10 INPUT "ENTER NUMBER";A
20 IF A<1 OR A>100 THEN PRINT "INVALID":GOTO 10
```

## Screen Codes vs. PETSCII

**Letters in both cases:** `upload_run_basic` stores `A`-`Z` and `a`-`z` of the source as the same unshifted codes `$41`-`$5A`, so `PRINT "Hello"` shows `HELLO`, or `hello` after `PRINT CHR$(14)`. For a capital in the lower-case character set write its shifted code, `$C1`-`$DA`: `PRINT CHR$(14)"{$c8}ello"` shows `Hello`. <!-- A:BAS-077 -->

**Problem:** `PRINT` uses PETSCII codes, but `POKE` to screen memory requires screen codes (different mappings). <!-- A:BAS-044 -->

**Solution:** Use conversion routines or lookup tables when directly writing to screen RAM ($0400-$07E7).

```basic
10 REM PRINT USES PETSCII
20 PRINT "A"  :REM DISPLAYS 'A'

30 REM POKE TO SCREEN USES SCREEN CODES
40 POKE 1024,1  :REM SCREEN CODE 1 = 'A'
50 POKE 55296,14  :REM SET ITS COLOUR
```

**Colour RAM after a clear:** with KERNAL 901227-03 (the default in VICE and the usual KERNAL), clearing the screen or a line fills colour RAM with the current text colour (`$0286`), not with the background colour. KERNAL 901227-02 uses the background colour (`$D021`). A character that is POKEd into a cleared screen is therefore shown in the current text colour (measured with text colour 2 and background 5: colour RAM 2 after `PRINT CHR$(147)` on a C64 Ultimate 1.2.1, an Ultimate 64 Elite build `ea0ec543` and VICE 3.11, all with KERNAL 901227-03, 2026-12-04). <!-- A:BAS-045 -->

## RESTORE Statement

**Problem:** In BASIC V2, `RESTORE` takes no line number. It resets the `READ` pointer to the start of the program, so the next `READ` uses the first `DATA` statement. To reach later data, `READ` and discard the values before it. <!-- A:BAS-046 -->

```basic
10 DATA 1,2,3
20 DATA 4,5,6
30 READ A:READ B:READ C
40 RESTORE  :REM BACK TO THE FIRST DATA ITEM
50 FOR I=1 TO 3:READ X:NEXT I  :REM SKIP LINE 10
60 READ D:READ E:READ F  :REM 4,5,6
```

## Summary

- **Close quotes** and watch line lengths (80 characters when typed at the keyboard).
- **Use unique variable prefixes** (first 2 chars matter).
- **Dimension arrays explicitly** and remember 0-indexing.
- **DATA contents are not tokenized**; keywords in DATA read back as text.
- **Check device numbers** before OPEN.
- **Balance GOSUB/RETURN** to avoid running out of stack.
- **Validate INPUT** to handle user errors gracefully.
- **Convert between PETSCII and screen codes** when needed.
