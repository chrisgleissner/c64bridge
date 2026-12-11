# Epson FX-80 (ESC/P) — Text Controls

**Protocol:** ASCII with ESC sequences (`ESC` = `CHR$(27)`). <!-- A:PRN-078 -->
The emulation receives the bytes of `PRINT#` unchanged. BASIC string literals are PETSCII, so only upper-case letters typed in the upper-case/graphics set (`$41-$5A`), digits and punctuation agree with ASCII; convert mixed-case text to ASCII in the program, and send line ends as `CHR$(10)`. How the Epson character tables treat PETSCII codes `$C1-$DA` is not verified.

## Controls (concise)

| Feature | ESC/P sequence | Notes |
|:--|:--|:--|
| Reset | `ESC @` | Clear modes between jobs | <!-- A:PRN-079 -->
| Pitch | `ESC M` (12 cpi), `ESC P` (10 cpi) | | <!-- A:PRN-080 -->
| Width | `SO` (`CHR$(14)`) on / `DC4` (`CHR$(20)`) off, or `ESC W n` | `SO` and `ESC W 1` stay on until `DC4`, `ESC W 0`, `ESC !` with bit 5 clear or `ESC @`; a CR or LF does not end them | <!-- A:PRN-113 -->
| Condensed | `SI` (`CHR$(15)`) on / `DC2` (`CHR$(18)`) off | | <!-- A:PRN-082 -->
| Bold | `ESC E` on / `ESC F` off | | <!-- A:PRN-083 -->
| Italic | `ESC 4` on / `ESC 5` off | | <!-- A:PRN-084 -->
| Underline | `ESC - n` | `n=1` on, `0` off | <!-- A:PRN-085 -->
| Quality | `ESC x n` | `n=1` NLQ, `0` Draft; not on the FX-80, accepted by the Ultimate emulation | <!-- A:PRN-086 -->
| Line spacing | `ESC 0/1/2`, `ESC 3 n`, `ESC A n` | `n` in 1/216" or 1/72" | <!-- A:PRN-087 -->
| Tabs/margins | `ESC D` (HT), `ESC B` (VT), `ESC l` (left), `ESC Q` (right) | | <!-- A:PRN-088 -->
| Paper | `LF=10`, `CR=13`, `FF=12`, `ESC J n` (fwd n/216"), `ESC j n` (rev n/216") | CR does not advance the paper; `PRINT#` ends a line with CR only, so add `CHR$(10)` or use `OPEN129,4` (see `printer-spec.md`) | <!-- A:PRN-089 A:PRN-111 -->

### Example

```basic
10 OPEN1,4,1
20 PRINT#1,CHR$(27);"@";CHR$(27);"x";CHR$(1);CHR$(27);"M"
30 PRINT#1,CHR$(27);"-";CHR$(1);"UNDER";CHR$(27);"-";CHR$(0)
40 PRINT#1,CHR$(12):CLOSE1
```

**Cross‑ref:** Bitmap (`printer-epson-bitmap.md`); overview & routing (`printer-spec.md`).
