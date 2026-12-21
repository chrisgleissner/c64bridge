# Commodore Disk Drives — 1541, 1571, 1581

**Scope:** Commodore floppy drives used with the C64/C128 via the IEC serial bus.  
Each drive contains an internal 6502 CPU and DOS ROM implementing a self-contained filesystem. <!-- A:DRV-001 -->  
Main reference drive: **1541 (DOS 2.6)**; extensions for **1571 (DOS 3.0)** and **1581 (DOS 10.0)** below. The facts about the 1541 describe the original drive; the Ultimate drive emulation and SD2IEC-style devices are not covered unless a line says so.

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

## Programming Interface (BASIC & Assembly)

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

### BASIC Examples

```basic
REM --- PRINT DIRECTORY ---
LOAD"$",8:LIST

REM --- LOAD FILE ---
LOAD"HELLO.PRG",8,1

REM --- SAVE FILE ---
SAVE"HELLO.PRG",8
```

---

### Print Directory (assembly)

```asm
    lda #len    ; SETNAM: A = name length
    ldx #<dir   ;         X = name address low
    ldy #>dir   ;         Y = name address high
    jsr $ffbd   ; SETNAM
    lda #1      ; logical
    ldx #8      ; device
    ldy #0      ; secondary 0: load to the address in X/Y
    jsr $ffba   ; SETLFS
    lda #0      ; 0 = load, 1 = verify
    ldx #<buffer
    ldy #>buffer
    jsr $ffd5   ; LOAD (LOAD"$",8)
    rts
dir: .text "$"
len = *-dir
buffer = $c000
```

SETNAM takes the name length in A and its address in X/Y; SETLFS takes the logical file number in A, the device in X and the secondary address in Y; with secondary address 0, LOAD loads to the address in X/Y, with secondary address 1 to the address in the file header. <!-- A:DRV-065 -->

### Load File (assembly)

```asm
    lda #len    ; SETNAM: A = length, X/Y = name address
    ldx #<name
    ldy #>name
    jsr $ffbd
    lda #0      ; LFN=0
    ldx #8      ; device
    ldy #1      ; SA=1: load to the address in the file header
    jsr $ffba
    lda #0
    jsr $ffd5   ; LOAD (A=0=load)
    rts
name: .text "HELLO.PRG"
len = *-name
```

### Save File (assembly)

```asm
    lda #len    ; SETNAM: A = length, X/Y = name address
    ldx #<name
    ldy #>name
    jsr $ffbd
    lda #0
    ldx #8
    ldy #1
    jsr $ffba
    lda #<start ; SAVE: start address in a zero-page pointer
    sta $fb
    lda #>start
    sta $fc
    lda #$fb    ; A = zero-page offset of that pointer
    ldx #<end   ; X/Y = end address
    ldy #>end
    jsr $ffd8   ; SAVE (the end address in X/Y is exclusive)
    rts
name: .text "HELLO.PRG"
len = *-name
start = $c000
end = $c100
```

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
