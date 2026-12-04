# Commodore MPS — Bitmap Images (Bit Image Mode)

**Enter:** `CHR$(8)`  | **Exit:** `CHR$(15)` (MPS-801 manual; the Ultimate emulation also leaves on any printable character below 128) <!-- A:PRN-068 -->  
**Data model:** 1 byte per **column**, **7 active bits** (LSB=top). **Set bit7=1** (add 128) so plain data bytes print (in the Ultimate printer emulation the repeat command's byte needs no bit 7; a real MPS-801 is not verified). 60 dpi H (480 columns per 8" line), 72 dpi V (a line of 7 dots advances 7/72"; Ultimate emulation, the real MPS-801 value is not verified). At most 480 columns. <!-- A:PRN-069 -->

## Commands

| Action | Bytes to send | Notes |
|:--|:--|:--|
| Enter Bit Image | `CHR$(8)` | Subsequent bytes are columns | <!-- A:PRN-070 -->
| Repeat next data byte | `CHR$(26);CHR$(n);CHR$(byte)` | Repeats `byte` **n** times (Ultimate: `n` = 0 means 256; the Ultimate emulation masks the repeated byte with `$7F`, so its bit 7 is not needed there; not verified on a real MPS-801) | <!-- A:PRN-071 -->
| Position by dots | `CHR$(27);CHR$(16);CHR$(HP);CHR$(LP)` | Absolute dot column 0–479; moves the head only to the right, ignored if the column is at or left of the head or 480 or more | <!-- A:PRN-072 -->
| Exit Bit Image | `CHR$(15)` | Ultimate emulation: also a printable byte below 128 (bytes of 128 and up are data) | <!-- A:PRN-073 -->

## Minimal pattern example

```basic
10 OPEN1,4
20 A$="":FOR I=1 TO 16:READ B:A$=A$+CHR$(B):NEXT
30 PRINT#1,CHR$(8);A$;A$;A$; : REM 48 COLUMNS IN ONE ROW
40 PRINT#1,CHR$(15); : PRINT#1,CHR$(12):CLOSE1
50 DATA 136,148,162,193,162,148,136,136,156,186,255,186,156,136,235,136
```

**Tips** <!-- A:PRN-074 -->

- Pre-add **128** to each plain data byte (bit7=1) before sending; the Ultimate emulation of the repeat command masks the byte it repeats with `$7F` (not verified on a real MPS-801). <!-- A:PRN-075 -->
- For vertical tiling, reprint the same columns with one CR between rows (in bit image mode a line advances 7 dots). <!-- A:PRN-076 -->
- Keep a row within 480 columns. An MPS-801 prints the line as soon as more than 480 dots are used (MPS-801 manual, section 6 Automatic Printing). The Ultimate printer emulation does not wrap a bit image row: each column advances the head 4 pixels, dots past pixel 1920 are discarded, and no line feed is inserted, so a row longer than 480 columns is cut off at the right edge (1541ultimate@700c7f2fa:software/io/printer/mps_printer.cc:945, mps_printer_cbm.cc:133, mps_printer.h:50). <!-- A:PRN-077 -->

**Cross‑ref:** Basic text controls in `printer-commodore.md`; overview in `printer-spec.md`.
