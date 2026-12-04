# Commodore MPS Printing (Text) — PETSCII + MPS Protocol

**Device:** `4`  | **Secondary address (sa):** `0`=upper/graphics (default), `7`=lower/upper. <!-- A:PRN-057 -->  
**Open/Print/Close:** `OPEN ch,4[,sa]` → `PRINT#ch, ...` → `CLOSE ch` (or `CMD ch` to route `PRINT`/`LIST`). <!-- A:PRN-058 -->
The codes are those handled by the Ultimate printer emulation (an MPS-1230); they follow the MPS-801 manual, and the MPS-803 uses the same set. Rows marked *Ultimate* are not in those manuals. A comparison with the manuals (2026-11-20) is not kept as registered evidence; real printers are not verified.

## Controls (concise)

| Feature | Code (send via `PRINT#`) | Notes |
|:--|:--|:--|
| Standard width | `CHR$(15)` | Also exits Bit Image Mode | <!-- A:PRN-059 -->
| Double width | `CHR$(14)` | Affects subsequent text | <!-- A:PRN-060 -->
| Reverse video ON/OFF | `CHR$(18)` / `CHR$(146)` | Invert foreground/background | <!-- A:PRN-061 -->
| Cursor mode local (graphic/business) | `CHR$(145)` / `CHR$(17)` | Real MPS: until the next CR; the Ultimate emulation keeps it after CR | <!-- A:PRN-062 -->
| Carriage return / line feed / form feed | `CHR$(13)` / `CHR$(10)` / `CHR$(12)` | CR and LF each end the line and advance one line (Ultimate), so CR+LF leaves a blank line; form feed: *Ultimate* | <!-- A:PRN-063 -->
| Carriage return without line feed | `CHR$(141)` | Ultimate: returns the head to the left margin and does not advance the paper | <!-- A:PRN-119 -->
| Horizontal tab | `CHR$(9)` | *Ultimate*: next tab stop | <!-- A:PRN-064 -->
| Position by columns | `CHR$(16);"nn"` | two ASCII digits, column 00–79 (e.g. `CHR$(16);"08"`); moves the head only to the right: a column at or left of the current head position is ignored | <!-- A:PRN-065 -->
| Position by dots | `CHR$(27);CHR$(16);CHR$(HP);CHR$(LP)` | Dot address = `HP*256+LP` (0–479); moves the head only to the right, ignored if the column is at or left of the head or 480 or more | <!-- A:PRN-066 -->
| Bit Image Mode (enter/exit) | `CHR$(8)` / `CHR$(15)` | See bitmap doc for data rules | <!-- A:PRN-067 -->

### Quick examples

```basic
10 OPEN1,4,7
20 PRINT#1,CHR$(27);"-";CHR$(1);"UNDERLINED";CHR$(27);"-";CHR$(0): REM UNDERLINE: ULTIMATE (MPS-1230) ONLY
30 PRINT#1,CHR$(16);"20";"COL 20":PRINT#1,CHR$(12):CLOSE1
```

**See also:** `printer-commodore-bitmap.md` for images and repetition (`CHR$(26)`), and `printer-spec.md` for routing & differences.
