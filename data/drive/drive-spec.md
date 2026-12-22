# Commodore Disk Drives — 1541, 1571, 1581

**Scope:** Commodore floppy drives used with the C64/C128 via the IEC serial bus.  
Each drive contains an internal 6502 CPU and DOS ROM implementing a self-contained filesystem. <!-- A:DRV-001 -->  
Main reference drive: **1541 (DOS 2.6)**; extensions for **1571 (DOS 3.0)** and **1581 (DOS 10.0)** below. The facts about the 1541 describe the original drive; the Ultimate drive emulation and SD2IEC-style devices are not covered unless a line says so.

---

## Files in a program (BASIC and assembly)

The following applies to all drives. The addresses are the KERNAL jump table entries of the C64.

### Relevant BASIC / KERNAL APIs

| Operation | BASIC Keyword | KERNAL Routine | Addr (hex) | Notes |
|---|---|---|---|---|
| Open channel | `OPEN` | `SETLFS` / `SETNAM` / `OPEN` | $FFBA / $FFBD / $FFC0 | Set device, secondary, file name | <!-- A:DRV-058 -->
| Print data | `PRINT#` | `CHKOUT` / `CHROUT` | $FFC9 / $FFD2 | Write bytes to drive | <!-- A:DRV-059 -->
| Read data | `GET#`, `INPUT#` | `CHKIN` / `CHRIN` | $FFC6 / $FFCF | Read bytes | <!-- A:DRV-060 -->
| Close file | `CLOSE` | `CLOSE` / `CLRCHN` | $FFC3 / $FFCC | Release channel | <!-- A:DRV-061 -->
| Load file | `LOAD` | `LOAD` | $FFD5 | Load PRG from disk | <!-- A:DRV-062 -->
| Save file | `SAVE` | `SAVE` | $FFD8 | Write PRG to disk | <!-- A:DRV-063 -->
| Read status | `PRINT STATUS` | `READST` | $FFB7 | Check error/status flags | <!-- A:DRV-064 -->

---

### Error handling

A KERNAL call reports only a KERNAL error (carry set, A = 5: no such device). What the drive refuses (file not found, file exists, disk full) can leave the carry clear and stands on the error channel, secondary address 15. Read it after each `OPEN` of a file, after `SAVE` and after the `CLOSE` of a written file. <!-- A:DRV-094 -->
Open channel 15 first and close it last: the 1541 closes all its open files when channel 15 is closed. <!-- A:DRV-095 -->
Codes below 20 are not errors; 73 is the power-up message, read once. <!-- A:DRV-096 -->

The assembly blocks run with `upload_run_asm`. A block that names another one needs its routines as well. <!-- A:DRV-097 -->

### Read the drive status (error channel, BASIC)

```basic
10 OPEN 15,8,15
20 INPUT#15,E,E$,T,S
30 PRINT E;E$;T;S
40 CLOSE 15
```

Find out whether a drive is there: `c64://basic/pitfalls`, "Check whether a drive is connected".

### Read the drive status (error channel, assembly)

```asm
; sends the DOS command cmd ("I0" if there is nothing to do); C=1, A=5: no drive
open15: lda #15
        ldx #8
        ldy #15
        jsr $ffba           ; SETLFS 15,8,15
        lda #cmd_end-cmd
        ldx #<cmd
        ldy #>cmd
        jsr $ffbd           ; SETNAM
        jmp $ffc0           ; OPEN
; returns the status code in A, C=1 for an error (20 and above)
status: ldx #15
        jsr $ffc6           ; CHKIN
        jsr $ffcf           ; CHRIN: tens digit
        and #$0f
        asl
        sta code
        asl
        asl
        adc code            ; times 10
        sta code
        jsr $ffcf           ; units digit
        and #$0f
        clc
        adc code
        sta code
rest:   jsr $ffcf           ; text, track and sector up to the CR
        cmp #13
        bne rest
        jsr $ffcc           ; CLRCHN
        lda code
        cmp #20
        rts
close15: lda #15
        jmp $ffc3           ; CLOSE
code:   .byte 0
```

### Save memory to a file (assembly)

`SAVE` does not replace a file: with an existing name the drive answers 63, the carry stays clear and the old content stays. Scratch the old file first. <!-- A:DRV-098 -->

```asm
; needs open15, status, close15 (error channel)
; C=0: saved. C=1: A = 5 no drive, else the code (26 write protect, 72 disk full)
save:   jsr open15          ; sends "S0:SCORES"
        bcs saved
        lda #1
        ldx #8
        ldy #1
        jsr $ffba           ; SETLFS 1,8,1
        lda #cmd_end-cmd-3  ; the name without "S0:"
        ldx #<(cmd+3)
        ldy #>(cmd+3)
        jsr $ffbd           ; SETNAM
        lda #<data          ; start address in a zero-page pointer
        sta $fb
        lda #>data
        sta $fc
        lda #$fb            ; A = that pointer
        ldx #<data_end      ; X/Y = address after the last byte
        ldy #>data_end
        jsr $ffd8           ; SAVE
        bcs saved
        jsr status
saved:  php
        pha
        jsr close15
        pla
        plp
        rts
cmd:    .text "S0:SCORES"
cmd_end:
data:   .byte 1,2,3
data_end:
```

### Load a file into memory (assembly)

```asm
; C=0: loaded, X/Y = address after the last byte. C=1: A = 4 file not found, 5 no drive
load:   lda #1
        ldx #8
        ldy #0              ; 0: load to X/Y below; 1: to the address in the file header
        jsr $ffba           ; SETLFS
        lda #name_end-name
        ldx #<name
        ldy #>name
        jsr $ffbd           ; SETNAM
        lda #0              ; 0 = load, 1 = verify
        ldx #<buffer
        ldy #>buffer
        jmp $ffd5           ; LOAD
name:   .text "SCORES"
name_end:
buffer = $c000
```

SETNAM takes the name length in A and its address in X/Y; SETLFS takes the logical file number in A, the device in X and the secondary address in Y; with secondary address 0, LOAD loads to the address in X/Y, with secondary address 1 to the address in the file header. <!-- A:DRV-065 -->

### Load the next part of a program and start it (assembly)

For a program in several parts on one disk. The next part must not overlap this code; build the D64 as in `c64://gamedev/toolchain`, section 4. <!-- A:DRV-099 -->

```asm
part1:  lda #1
        ldx $ba             ; the drive that this part was loaded from
        bne drive
        ldx #8
drive:  ldy #1              ; to the address in the file header
        jsr $ffba           ; SETLFS
        lda #name_end-name
        ldx #<name
        ldy #>name
        jsr $ffbd           ; SETNAM
        lda #0
        jsr $ffd5           ; LOAD
        bcs failed          ; A = 4 file not found, 5 no drive
        jmp $4000           ; entry of PART2
failed: rts
name:   .text "PART2"
name_end:
```

### Write and read a sequential file (BASIC)

Append with `"SCORES,S,A"`. `INPUT#2,A$` reads one line of at most 88 characters (`?STRING TOO LONG` above that), keeps the text before the first comma or colon and drops the rest; read other text with `GET#2,A$` (an empty string is `CHR$(0)`). <!-- A:DRV-100 -->

```basic
10 OPEN 15,8,15,"S0:SCORES"
20 OPEN 2,8,2,"SCORES,S,W":GOSUB 100
30 FOR I=1 TO 3:PRINT#2,I*100:NEXT:CLOSE 2:GOSUB 100
40 OPEN 2,8,2,"SCORES,S,R":GOSUB 100
50 INPUT#2,A:S=ST:PRINT A:IF S=0 THEN 50
60 CLOSE 2:CLOSE 15:END
100 INPUT#15,E,E$,T,S:IF E<20 THEN RETURN
110 PRINT E;E$:CLOSE 2:CLOSE 15:END
```

Copy `ST` right after the read: 0 = more data, 64 = that was the last item. <!-- A:DRV-101 -->

### Write and read a sequential file (assembly)

After an error the routine can be called again (for example when the user has inserted a disk): it closes both files on every path. <!-- A:DRV-104 -->

```asm
; needs open15, status, close15 (error channel); C=1: error as in A
log:    jsr open15          ; sends "S0:LOG"
        bcs log_end
        lda #wname_end-wname
        ldx #<wname
        ldy #>wname
        jsr open2
        bcs log_end
        ldx #2
        jsr $ffc9           ; CHKOUT: CHROUT now writes to the file
        ldx #0
write:  lda text,x
        jsr $ffd2
        inx
        cpx #text_end-text
        bne write
        jsr close2
        jsr status          ; a full disk shows here
        bcs log_end
        lda #rname_end-rname
        ldx #<rname
        ldy #>rname
        jsr open2
        bcs log_end
        ldx #2
        jsr $ffc6           ; CHKIN: CHRIN now reads from the file
read:   jsr $ffcf
        pha
        jsr $ffb7           ; READST: 0 = more data, $40 = this was the last byte
        sta st
        pla
        jsr $ffd2           ; use the byte: here, print it
        lda st
        beq read
        jsr close2
        clc
log_end: php
        pha
        jsr close2          ; OPEN succeeds in the C64 also when the drive refuses the file
        jsr close15
        pla
        plp
        rts
open2:  jsr $ffbd           ; SETNAM
        lda #2
        ldx #8
        ldy #2              ; 2 to 14 for data files
        jsr $ffba           ; SETLFS
        jsr $ffc0           ; OPEN
        bcs opened
        jmp status
opened: rts
close2: jsr $ffcc           ; CLRCHN before CLOSE
        lda #2
        jmp $ffc3
cmd:    .text "S0:LOG"
cmd_end:
wname:  .text "LOG,S,W"
wname_end:
rname:  .text "LOG,S,R"
rname_end:
text:   .text "LINE ONE"
        .byte 13
        .text "LINE TWO"
        .byte 13
text_end:
st:     .byte 0
```

### List the directory (BASIC)

Typed by hand, `LOAD"$",8` and `LIST` are two separate commands, and the directory replaces the program in memory. <!-- A:DRV-102 -->
A program reads it as a file:

```basic
10 OPEN 1,8,0,"$0"
20 GET#1,A$,A$
30 GET#1,A$,A$:IF ST THEN 70
40 GET#1,L$,H$:PRINT ASC(L$+CHR$(0))+256*ASC(H$+CHR$(0));
50 GET#1,A$:IF A$<>"" THEN PRINT A$;:GOTO 50
60 PRINT:GOTO 30
70 CLOSE 1
```

### List the directory (assembly)

```asm
; C=1, A=5: no drive. Needs the BASIC ROM for $BDCD
list:   lda #1
        ldx #8
        ldy #0
        jsr $ffba           ; SETLFS 1,8,0
        lda #1
        ldx #<dir
        ldy #>dir
        jsr $ffbd           ; SETNAM
        jsr $ffc0           ; OPEN
        bcs list_end
        ldx #1
        jsr $ffc6           ; CHKIN
        jsr $ffcf           ; skip the load address
        jsr $ffcf
line:   jsr $ffcf           ; skip the line link
        jsr $ffcf
        jsr $ffb7           ; READST: not 0 at the end
        bne last
        jsr $ffcf
        sta blocks
        jsr $ffcf
        ldx blocks
        jsr $bdcd           ; print A*256+X in decimal
        lda #32
char:   jsr $ffd2
        jsr $ffcf
        cmp #0              ; end of the line
        bne char
        lda #13
        jsr $ffd2
        jmp line
last:   jsr $ffcc           ; CLRCHN
        lda #1
        jsr $ffc3           ; CLOSE
        clc
list_end: rts
dir:    .text "$"
blocks: .byte 0
```

### Write and read records of a relative file (BASIC)

```basic
10 OPEN 15,8,15
20 OPEN 2,8,3,"BOOK,L,"+CHR$(40)
30 R=20:GOSUB 100:PRINT E;E$
40 PRINT#2,"EVA,555-1234"
50 R=20:GOSUB 100:INPUT#2,N$,T$:PRINT N$;" ";T$
60 R=2:GOSUB 100:GET#2,A$:IF A$=CHR$(255) THEN PRINT "RECORD 2 IS FREE"
70 CLOSE 2:CLOSE 15:END
100 PRINT#15,"P"+CHR$(3)+CHR$(R)+CHR$(0)+CHR$(1)
110 INPUT#15,E,E$,T,S:RETURN
```

Line 20 creates the file with records of 40 bytes, the RETURN of `PRINT#` included, or opens the one that exists. <!-- A:DRV-105 -->
`P` takes the secondary address of the `OPEN`, the record number from 1 as low and high byte, and the first byte in the record from 1. <!-- A:DRV-106 -->
Status 50 (RECORD NOT PRESENT) is normal for a record behind the end of the file: `PRINT#` creates it and all records before it. A new file begins with one block of 254 bytes, here 6 records. An unused record begins with `CHR$(255)`. <!-- A:DRV-107 -->
A text longer than the record is cut and gives status 51. <!-- A:DRV-108 -->

### Load a data or machine-code file from a BASIC program

```basic
10 IF A=0 THEN A=1:LOAD"DATA",8,1
20 PRINT "LOADED"
```

`,8,1` loads to the address in the file. After a `LOAD` in a program BASIC starts that program again from its first line and keeps the variables, so `A` prevents a second load. <!-- A:DRV-103 -->

---

## 1541 — Disk Format and DOS 2.6

**Medium:** 5¼″ single-sided DD, 35 tracks (17–21 sectors per track). <!-- A:DRV-002 -->  
**Capacity:** 174 848 B (683 × 256 B); 664 blocks free on a new disk (169 984 B). <!-- A:DRV-003 -->  
**Directory:** Track 18 Sectors 1–18; BAM = Track 18 Sector 0. <!-- A:DRV-004 -->  
**Max files:** 144 (18 directory sectors × 8 entries; no subdirs). **DOS:** v2.6. <!-- A:DRV-005 -->

### File Types

| Type | Description | Max Size | Notes |
|:--|:--|:--|:--|
| **PRG** | Program (LOAD/SAVE) | up to 664 blocks on a disk; the C64 memory limits what can be loaded | Loadable code | <!-- A:DRV-006 -->
| **SEQ** | Sequential file | 168 656 B (664 blocks × 254 B) | Text/data | <!-- A:DRV-007 -->
| **USR** | User file | same as SEQ | App-defined | <!-- A:DRV-008 -->
| **REL** | Relative file | 167 132 B ((664 − 6 side sectors) × 254 B) / 65 535 records | Random access | <!-- A:DRV-009 -->
| **DEL** | Deleted entry | — | Hidden or invalid (not verified) | <!-- A:DRV-010 -->

Flags: `<` = locked (read-only); `*` = not closed (use VALIDATE); the flags are not verified here. <!-- A:DRV-011 -->

### Track Layout (256‑B sectors)

| Tracks | Sectors/Track | Total Sectors |
|:--|:--|:--|
| 1–17 | 21 | 357 | <!-- A:DRV-089 -->
| 18–24 | 19 (track 18 holds the directory and BAM) | 133 | <!-- A:DRV-090 -->
| 25–30 | 18 | 108 | <!-- A:DRV-091 -->
| 31–35 | 17 | 85 | <!-- A:DRV-092 -->
| **Total** |  | **683** | <!-- A:DRV-093 -->

DOS 2.6 formats and uses tracks 1–35 only; tracks beyond 35 are not part of the standard 1541 format (not verified). <!-- A:DRV-012 -->

### BAM (Track 18 Sector 0)

| Bytes | Purpose |
|:--|:--|
| $00–$01 | First directory T/S (18/1) | <!-- A:DRV-013 -->
| $02 | DOS version type `$41` ("A") | <!-- A:DRV-014 -->
| $04–$8F | 4 bytes per track (free count + 3-byte bitmap) | <!-- A:DRV-015 -->
| $90–$9F | Disk name (16 B PETSCII, `$A0`-padded) | <!-- A:DRV-016 -->
| $A2–$A3 | Disk ID | <!-- A:DRV-017 -->
| $A5–$A6 | DOS type "2A" | <!-- A:DRV-018 -->

### Directory Entries (32 B each)

| Offset | Field | Size | Notes |
|:--|:--|:--|:--|
| $00–$01 | Next directory T/S | 2 | only in the first entry of a sector | <!-- A:DRV-019 -->
| $02 | File type | 1 | bit 7=closed, bit 6=locked, bits 0-3=file type (0 DEL, 1 SEQ, 2 PRG, 3 USR, 4 REL) | <!-- A:DRV-020 -->
| $03–$04 | Start T/S | 2 | first block | <!-- A:DRV-021 -->
| $05–$14 | File name | 16 | PETSCII, `$A0`-padded | <!-- A:DRV-022 -->
| $1E–$1F | Blocks used | 2 | file size in blocks, low/high | <!-- A:DRV-023 -->

### DOS 2.6 Commands (via channel 15)

Format a blank disk, delete (scratch), rename or copy files, check the disk (validate).

| Action | Command | Example |
|:--|:--|:--|
| Format disk | `N0:name,ID` | `OPEN15,8,15,"N0:DISK,01"` (not verified) | <!-- A:DRV-024 -->
| Validate | `V0` | `PRINT#15,"V0"` (not verified) | <!-- A:DRV-025 -->
| Initialize | `I0` | `PRINT#15,"I0"` | <!-- A:DRV-026 -->
| Reset | `UI0` | `PRINT#15,"UI0"` | <!-- A:DRV-027 -->
| Copy file | `C0:new=old` | `PRINT#15,"C0:NEW=OLD"` (not verified) | <!-- A:DRV-028 -->
| Rename | `R0:new=old` | `PRINT#15,"R0:NEW=OLD"` (not verified) | <!-- A:DRV-029 -->
| Delete (scratch) | `S0:mask` | `PRINT#15,"S0:OLDFILE"`; a mask such as `S0:*` scratches every file on the disk, so use it only when that is intended | <!-- A:DRV-030 -->
| Concatenate | `C0:new=a,b` | `PRINT#15,"C0:MERGE=A,B"` (not verified) | <!-- A:DRV-031 -->
| Replace (file overwrite) | `@0:name` | `SAVE"@0:FILE",8`; the replace function has a reported defect on some 1541 DOS versions (not verified here: scratch the old file and save a new one when in doubt) | <!-- A:DRV-032 -->
| Memory write | `M-W addrL addrH size data` | Direct RAM write (not verified) | <!-- A:DRV-033 -->
| Position (REL) | `P` + `CHR$(96+channel)` + recL + recH + pos | Record seek; the channel byte is the secondary address plus 96 (sd2iec uses only its low nibble; the 1541 DOS ROM was not checked) | <!-- A:DRV-034 -->

The drive answers on the command channel (secondary address 15) with a status line `nn,message,tt,ss` ending in CR. The text of the messages comes from the DOS ROM; the status line format and the commands `I0`, `UI0` and `S0` were checked against drive responses in VICE with the 1541 ROM; the commands marked "not verified" were not. <!-- A:DRV-035 -->

### Error messages (DOS 2.6)

| Code | Message |
|:--|:--|
| 00 | ` OK` (the text has a leading space) | <!-- A:DRV-036 -->
| 01 | ` FILES SCRATCHED` (the track field holds the number of files) | <!-- A:DRV-037 -->
| 20, 21, 22, 23, 24, 27 | `READ ERROR` | <!-- A:DRV-038 -->
| 25, 28 | ` WRITE ERROR` | <!-- A:DRV-039 -->
| 26 | ` WRITE PROTECT ON` | <!-- A:DRV-040 -->
| 29 | ` DISK ID MISMATCH` | <!-- A:DRV-041 -->
| 30, 31, 32, 33, 34 | `SYNTAX ERROR` | <!-- A:DRV-042 -->
| 39, 62 | ` FILE NOT FOUND` | <!-- A:DRV-043 -->
| 50 | ` RECORD NOT PRESENT` | <!-- A:DRV-044 -->
| 51 | `OVERFLOW IN RECORD` | <!-- A:DRV-045 -->
| 52 | ` FILE TOO LARGE` | <!-- A:DRV-046 -->
| 60 | ` WRITE FILE OPEN` | <!-- A:DRV-047 -->
| 61 | ` FILE NOT OPEN` | <!-- A:DRV-048 -->
| 63 | ` FILE EXISTS` | <!-- A:DRV-049 -->
| 64 | ` FILE TYPE MISMATCH` | <!-- A:DRV-050 -->
| 65 | `NO BLOCK` | <!-- A:DRV-051 -->
| 66, 67 | `ILLEGAL TRACK OR SECTOR` | <!-- A:DRV-052 -->
| 70 | `NO CHANNEL` | <!-- A:DRV-053 -->
| 71 | `DIR ERROR` | <!-- A:DRV-054 -->
| 72 | ` DISK FULL` | <!-- A:DRV-055 -->
| 73 | `CBM DOS V2.6 1541` (power-up message) | <!-- A:DRV-056 -->
| 74 | `DRIVE NOT READY` | <!-- A:DRV-057 -->

---

## 1571 — Double‑Sided Drive (DOS 3.0)

**Medium:** 5¼″ double-sided DD, 70 tracks (35 × 2; not verified here). <!-- A:DRV-066 -->  
**Capacity:** 349 696 B (1366 blocks); the capacity and DOS version are not verified here (the doubled 1541 zone layout of DRV-073 is not verified). <!-- A:DRV-067 -->  
Reads/writes 1541 disks (side A only); auto-flips heads; supports burst mode with C128 (not verified here). <!-- A:DRV-068 -->

### Key Differences

- Dual BAMs (one per side, merged view). (Not verified here.) <!-- A:DRV-069 -->
- Same file types as the 1541; the 1571 adds commands. (Not verified here.) <!-- A:DRV-070 -->
- Burst protocol is faster than the 1541 serial protocol; the factor is not verified here. <!-- A:DRV-071 -->
- Optional MFM mode for CP/M. (Not verified here.) <!-- A:DRV-072 -->

**Geometry:** Same sector zones per side as 1541 (not verified). <!-- A:DRV-073 -->  

---

## 1581 — 3½″ Drive (DOS 10.0)

**Medium:** 3½″ DS/DD. Logical format: 80 tracks × 40 sectors × 256 B = 3200 blocks. <!-- A:DRV-074 -->  
**Capacity:** 819 200 B; 3160 blocks free on a new disk (track 40 holds the directory and BAM; not verified here). <!-- A:DRV-075 -->  
Supports partitions; a partition that meets the size rules can be used as a sub-directory (not verified here). Compatible with C64 and C128 via IEC. It is faster than the 1541; the factor is not verified here. <!-- A:DRV-076 -->

### Command Summary

| Action | Command | Example |
|---|---|---|
| Format disk | `N0:NAME,ID` | `OPEN15,8,15,"N0:WORK,01"` (not verified) | <!-- A:DRV-077 -->
| Create partition | `/0:NAME,`+track+sector+blocks lo+blocks hi+`,C` | `PRINT#15,"/0:DATA,"+CHR$(41)+CHR$(0)+CHR$(120)+CHR$(0)+",C"` (not verified here) | <!-- A:DRV-078 -->
| Select partition | `/0:NAME` | `PRINT#15,"/0:DATA"` (not verified here) | <!-- A:DRV-079 -->
| Back to root | `/` | `PRINT#15,"/"` (not verified here) | <!-- A:DRV-080 -->
| Delete file/dir | `S0:NAME` | `PRINT#15,"S0:OLD"` (not verified) | <!-- A:DRV-081 -->
| Validate | `V0` | `PRINT#15,"V0"` (not verified) | <!-- A:DRV-082 -->

### Notes

- Not verified here: the 1581 has no `MD`/`CD` commands. A sub-directory is a partition of at least 120 sectors that starts at sector 0, ends on a multiple of 40 sectors and does not contain track 40; select it with `/0:NAME`, then format it with `N`. The partition description is not verified here either. <!-- A:DRV-083 -->
- Only one level is selected per command; return to the root with `/`. Sub-directory file and BAM information is stored inside the partition. (Not verified here.) <!-- A:DRV-084 -->
- Geometry: logical 80 × 40 × 256 B = 819 200 B (physically 80 tracks × 2 sides × 10 × 512 B). <!-- A:DRV-085 -->

---

## Drive Comparison Summary

| Drive | DOS | Sides | Tracks | Sectors/Track | Capacity (bytes) | Notes |
|:--|:--|:--|:--|:--|:--|:--|
| **1541** | 2.6 | 1 | 35 | 17–21 | 174 848 (664 free blocks) | Standard C64 drive | <!-- A:DRV-086 -->
| **1571** | 3.0 | 2 | 70 | 17–21 per side | 349 696 (not verified here) | Burst mode, dual BAM (not verified here) | <!-- A:DRV-087 -->
| **1581** | 10.0 | 2 (3½″) | 80 | 40 × 256 B (logical) | 819 200 (3160 free blocks) | Partitions, sub-directories (not verified here) | <!-- A:DRV-088 -->

---

**Cross‑Refs:** [`io/cia-spec.md`](../io/cia-spec.md) · [`printer/printer-spec.md`](../printer/printer-spec.md)
