# Printing with Commodore MPS and Epson FX

**Scope:** C64 → Printer via serial device **4**. Two protocols: <!-- A:PRN-001 -->

- **Commodore MPS** (PETSCII + MPS-801 style control codes as implemented by the Ultimate printer emulation) <!-- A:PRN-002 -->
- **Epson FX (ESC/P)** (ASCII + ESC sequences; widely compatible) <!-- A:PRN-003 -->

**Scope of the facts:** the control codes and limits below are those implemented by the Ultimate printer emulation (checked in the public 1541ultimate source, which builds the U2, U64 and U64E2 firmware; the C64U firmware is not public and these facts are not verified on a C64U) and are intended to follow the MPS-801 and Epson FX-80 conventions; that is not verified against the manuals. Behaviour of real printers, including the MPS-803, is not verified.  
**Prerequisites (Ultimate firmware settings):** the IEC printer is disabled by default (`IEC printer` = Disabled), so device 4 does not answer until it is enabled. <!-- A:PRN-107 -->  
`Bus ID` is 4 (default) or 5; the examples use 4. <!-- A:PRN-108 -->  
`Emulation` is a device setting (Commodore MPS by default, Epson FX-80/JX-80, IBM Graphics Printer, IBM Proprinter). It decides how the bytes are interpreted and is not auto-detected from the data sent, so Epson sequences sent to an emulation set to Commodore MPS are interpreted as MPS codes. The data stream can switch the interpreter explicitly with `ESC ~ 5 n` (n = 0 Epson FX-80, 1 Commodore, 2 IBM Proprinter, 3 IBM Graphics Printer; the characters `0` to `3` are accepted too), so an earlier job may have changed the active emulation. <!-- A:PRN-109 -->  
`Output type` must be PNG B&W (default) or PNG COLOR for the emulation to interpret the codes (the choices are RAW, ASCII, PNG B&W, PNG COLOR); the page is written to the file named by `Output file` (default `printer`). <!-- A:PRN-117 -->  
**Defaults & Routing:** the factory setting of `Emulation` is **Commodore MPS**, so if the user does not name a printer, write MPS output and tell the user that the emulation setting must match. <!-- A:PRN-004 -->  
See `printer-prompts.md` for routing logic and prompt templates.

---

## Quick Start — Text Output Examples

### Commodore BASIC

```basic
10 OPEN1,4,0 : REM Commodore MPS, PETSCII upper/graphics (sa=0)
20 PRINT#1,"HELLO"
30 REM PRINT# ALREADY ENDS THE LINE WITH CR
40 PRINT#1,CHR$(12)
50 CLOSE1
```

### Epson FX BASIC

```basic
10 OPEN1,4 : REM Epson FX (ESC/P), ASCII; the printer emulation must be set to Epson FX-80/JX-80
20 PRINT#1,CHR$(27);"E";"BOLD ON";CHR$(27);"F";CHR$(10)
30 PRINT#1,"HELLO";CHR$(10)
40 PRINT#1,CHR$(12)
50 CLOSE1
```

In the Epson emulation CR only returns the head to the left margin and does not advance the paper, and `PRINT#` to a logical file number below 128 sends only CR. Lines 20 and 30 therefore end with `CHR$(10)` (LF). Without it both texts print on the same line. `OPEN129,4` makes `PRINT#` send CR and LF, so the explicit `CHR$(10)` is not needed. <!-- A:PRN-110 -->

---

## ✳️ Writing Assembly Code to Talk to the Printer

The C64 KERNAL provides complete device-independent I/O through standardized entry points.

### (A) Commodore BASIC Equivalent in Assembly

```asm
; Print "HELLO" to printer device #4 via KERNAL

    lda #1       ; Logical file number
    ldx #4       ; Device number (printer)
    ldy #0       ; Secondary address (0 = upper case/graphics)
    jsr $ffba    ; SETLFS: A = file, X = device, Y = secondary address

    lda #0       ; no file name
    jsr $ffbd    ; SETNAM: A = length, X/Y = name address low/high

    jsr $ffc0    ; OPEN
    ldx #1
    jsr $ffc9    ; CHKOUT: X = logical file number

    ldx #0
next:
    lda msg,x
    jsr $ffd2    ; CHROUT (send character)
    inx
    cpx #5
    bne next

    jsr $ffcc    ; CLRCHN (restore I/O)
    lda #1
    jsr $ffc3    ; CLOSE
    rts

msg: .text "HELLO"
```

### (B) Epson FX Version in Assembly

Same code as above, but `msg` should contain **ASCII** (not PETSCII) characters.  
For example, to print bold text before HELLO (set the `cpx` count to the new length, 9):

```asm
msg: .byte 27,"E",'H','E','L','L','O',27,"F"
```

### Relevant KERNAL API Calls

| Routine | Addr | Purpose |
|:--|:--|:--|
| **SETLFS** | `$FFBA` | Define Logical File, Device, Secondary Address | <!-- A:PRN-005 -->
| **SETNAM** | `$FFBD` | Define Filename/Command String | <!-- A:PRN-006 -->
| **OPEN** | `$FFC0` | Open logical file on device | <!-- A:PRN-007 -->
| **CHKOUT** | `$FFC9` | Select output channel | <!-- A:PRN-008 -->
| **CHROUT** | `$FFD2` | Send single character to output | <!-- A:PRN-009 -->
| **CLRCHN** | `$FFCC` | Restore default I/O devices | <!-- A:PRN-010 -->
| **CLOSE** | `$FFC3` | Close logical file | <!-- A:PRN-011 -->
| **READST** | `$FFB7` | Read status flags (I/O errors, device busy) | <!-- A:PRN-012 -->

---

## 🧩 Printer Command Cheat Sheet — Commodore & Epson (BASIC + Assembly)

| Operation | Commodore BASIC | Commodore Assembly (hex) | Epson FX BASIC | Epson FX Assembly (hex) |
|:--|:--|:--|:--|:--|
| **Reset / Init** | — | — | `ESC @` | `1B 40` | <!-- A:PRN-013 -->
| **Carriage Return** | `CHR$(13)` | `0D` | `CHR$(13)` | `0D` | <!-- A:PRN-014 -->
| **Line Feed** | `CHR$(10)` | `0A` | `CHR$(10)` | `0A` | <!-- A:PRN-015 -->
| **Form Feed / Page Eject** | `CHR$(12)` | `0C` | `CHR$(12)` | `0C` | <!-- A:PRN-016 -->
| **Horizontal Tab** | `CHR$(9)` | `09` | `CHR$(9)` | `09` | <!-- A:PRN-017 -->
| **Standard Width** | `CHR$(15)` | `0F` | `DC4` / `ESC W 0` | `14` / `1B 57 00` | <!-- A:PRN-018 -->
| **Double Width** | `CHR$(14)` | `0E` | `SO` / `ESC W 1` | `0E` / `1B 57 01` | <!-- A:PRN-019 -->
| **Elite (12 cpi)** | — | — | `ESC M` | `1B 4D` | <!-- A:PRN-020 -->
| **Condensed (17.16 cpi) ON / OFF** | — | — | `SI` / `DC2` | `0F` / `12` | <!-- A:PRN-021 -->
| **Pica (10 cpi)** | — | — | `ESC P` | `1B 50` | <!-- A:PRN-022 -->
| **Bold ON / OFF** | — | — | `ESC E` / `ESC F` | `1B 45` / `1B 46` | <!-- A:PRN-023 -->
| **Italic ON / OFF** | — | — | `ESC 4` / `ESC 5` | `1B 34` / `1B 35` | <!-- A:PRN-024 -->
| **Underline ON / OFF** | — | — | `ESC - 1` / `ESC - 0` | `1B 2D 01` / `1B 2D 00` | <!-- A:PRN-025 -->
| **Reverse Video ON / OFF** | `CHR$(18)` / `CHR$(146)` | `12` / `92` | — | — | <!-- A:PRN-026 -->
| **Set Line Spacing (n×1/72")** | — | — | `ESC A n` | `1B 41 nn` | <!-- A:PRN-027 -->
| **Set Left Margin** | — | — | `ESC l n` | `1B 6C nn` | <!-- A:PRN-028 -->
| **Set Right Margin** | — | — | `ESC Q n` | `1B 51 nn` | <!-- A:PRN-029 -->
| **Horizontal Position (col)** | `CHR$(16);"nn"` (2 digits) | `10 3x 3y` | — (FX-80 has no absolute position) | — | <!-- A:PRN-030 -->
| **Horizontal Position (dots)** | `CHR$(27);CHR$(16);CHR$(HP);CHR$(LP)` | `1B 10 HP LP` | — | — | <!-- A:PRN-031 -->
| **Enter Bit Image Mode** | `CHR$(8)` | `08` | `ESC K/L/Y/Z/*/^ n m ...` | `1B 4B/4C/59/5A/2A/5E nn mm ...` | <!-- A:PRN-032 -->
| **Repeat Next Data Byte (MPS only)** | `CHR$(26);CHR$(n);CHR$(byte)` | `1A nn dd` | — | — | <!-- A:PRN-033 -->
| **Exit Bit Image Mode** | `CHR$(15)` | `0F` | ends after `n + 256·m` columns (`ESC ^`: bytes, two per column) | — | <!-- A:PRN-034 -->
| **Graphics Data Format** | 7 bits/byte (**bit7=1**) | — | 8 bits/byte (MSB=top) | — | <!-- A:PRN-035 -->
| **Vertical Line Spacing (graphics rows)** | CR (bit image lines are 7 dots apart) | `0D` | `ESC A 8` | `1B 41 08` | <!-- A:PRN-036 -->
| **Switch Charset** | `sa=0` or `7` | — | `ESC R n` (international set) | `1B 52 nn` | <!-- A:PRN-037 -->
| **Reset / End Job** | `FF`, `CLOSE ch` | `0C` | `ESC @` + `FF` + `CLOSE ch` | `1B 40 0C` | <!-- A:PRN-038 -->

---

**Notes**

- Always `OPEN ch,4[,sa]` → `PRINT#` → `CLOSE ch`. <!-- A:PRN-039 -->  
- Add `CHR$(12)` (Form Feed) before closing: FF writes the page, `CLOSE` does not. <!-- A:PRN-040 -->  
- For MPS bitmap output, add **128** to each plain data byte (bit7=1); in the Ultimate printer emulation the byte of the repeat command `CHR$(26)` is masked with `$7F` (not verified on a real MPS-801). <!-- A:PRN-041 -->  
- For Epson, compute `(n + 256·m)` bytes per graphics line. <!-- A:PRN-042 -->  
- `$033C–$03FB` (cassette buffer) can store small print buffers. <!-- A:PRN-043 -->

**Cross‑refs:**  
[`printer-commodore.md`](printer-commodore.md) · [`printer-commodore-bitmap.md`](printer-commodore-bitmap.md) · [`printer-epson.md`](printer-epson.md) · [`printer-epson-bitmap.md`](printer-epson-bitmap.md) · [`printer-prompts.md`](printer-prompts.md)

---

## Protocol Differences (critical)

- **Character set:** MPS expects **PETSCII**; Epson expects **ASCII** with ESC/P sequences. <!-- A:PRN-044 -->  
- **Mode switching:** MPS uses single-byte PETSCII controls; Epson uses multi-byte ESC (27) commands. <!-- A:PRN-045 -->  
- **Graphics:** MPS Bit Image = 7-dot columns (bit7=1); Epson = 8-dot columns `(n,m)` pairs. <!-- A:PRN-046 -->  
- **Line endings:** MPS: one CR (13) or LF (10) ends the line and advances (`PRINT#` sends CR itself); CR+LF gives an empty line on the Ultimate emulation. <!-- A:PRN-047 -->  
- **Line endings (Epson):** In the Epson emulation, CR (13) only returns the head to the left margin; LF (10) advances one line and also returns the head to the left margin; the emulation does not add an LF after a CR (only the IBM Proprinter emulation can add an LF after CR, enabled with `ESC 5 1`; the automatic LF of the real FX-80 DIP switches is not emulated). FF (12) for page eject. <!-- A:PRN-111 -->

---

## Commodore MPS Essentials (Text)

- **Open:** `OPEN ch,4[,sa]` (`sa=0` upper/graphics, `7` lower/upper). <!-- A:PRN-048 -->  
- **Print:** `PRINT#ch,…` or `CMD ch`. <!-- A:PRN-049 -->  
- **Close:** `CLOSE ch` (writes no page; FF does). <!-- A:PRN-050 -->  
- **Bit Image:** Enter `CHR$(8)`; repeat `CHR$(26);count;byte`; exit `CHR$(15)`. <!-- A:PRN-051 -->

---

## Epson FX Essentials (Text)

- **Pitch:** `ESC M` (12 cpi), `ESC P` (10 cpi). **Bold:** `ESC E`/`ESC F`. <!-- A:PRN-052 -->  
- **Underline:** `ESC - n`. **Spacing:** `ESC A n`. **Reset:** `ESC @`. <!-- A:PRN-053 -->

---

## Graphics Summary

- **MPS:** 7 dots/byte; bit7=1; 60 dpi horizontal, 72 dpi vertical (Ultimate emulation: a bit image line of 7 dots advances 7/72"; real MPS-801 not verified); 480 columns per line (dots beyond pixel 1920 are discarded). <!-- A:PRN-054 -->  
- **Epson:** 8 dots/byte; multiple densities via `ESC K/L/Y/Z/*/^`; use `ESC A 8` for 8-dot rows. <!-- A:PRN-055 -->

---

## Emulation Notes

- **Ultimate printer emulation** (an MPS-1230): the printer setting selects Commodore MPS (default), Epson FX-80, IBM Graphics Printer or IBM Proprinter; it does not detect the protocol. <!-- A:PRN-056 -->  
  Commodore mode parses and ignores downloadable characters (`ESC =`); `ESC Y` uses the same spacing as `ESC L`. <!-- A:PRN-102 A:PRN-115 -->  
  Send FF (12) to finish a page; the emulation has a 256-byte buffer. <!-- A:PRN-116 -->  
  The menu entry "Flush Printer/Eject Page" is not verified here.
