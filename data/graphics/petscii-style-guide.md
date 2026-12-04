# PETSCII Style Guide

Colour presets and character codes for C64 PETSCII art. Target: LLM optimization.

## C64 Colour Palette (0-15) <!-- A:PET-001 -->

The luminance (0 darkest, 8 brightest, white = 8) is the luma of the built-in VICE 3.10 palette (measured values of Tobias, `vicii_colors_6569r5` and `vicii_colors_8565r2` in `src/viciisc/vicii-color.c`) that x64sc uses by default for the models 6567, 6569, 6572, 8562 and 8565. The original 6569R1 and 6567R56A palette has only five levels. VICE palette files such as `pepto-pal` or `colodore` give other values and apply only when the external palette is enabled; real chips differ between revisions, so treat the values as a model, not a measurement of your machine.

| Index | Name | Luminance (0-8) | Common Use |
|-------|------|-----------------------|------------|
| 0 | Black | 0.0 | Background, shadows |
| 1 | White | 8.0 | Text, highlights |
| 2 | Red | 2.4 | Accents |
| 3 | Cyan | 5.1 | Water, sky |
| 4 | Purple (pink in VIC-AUG) | 2.9 | Decorative |
| 5 | Green | 4.0 | Nature |
| 6 | Blue | 1.9 | Sky, UI |
| 7 | Yellow | 6.1 | Highlights |
| 8 | Orange | 2.9 | Warm tones |
| 9 | Brown | 1.9 | Earth |
| 10 | Light Red | 4.0 | Soft accents |
| 11 | Dark Grey | 2.4 | Depth |
| 12 | Grey | 3.7 | Neutral |
| 13 | Light Green | 6.1 | Nature highlights |
| 14 | Light Blue | 3.7 | UI |
| 15 | Light Grey | 5.1 | Borders |

## Recommended Colour Presets <!-- A:PET-002 -->

These presets are recommendations of this guide (border, background and foreground colour indexes), not hardware facts. Presets marked marginal have a luminance difference from 3 up to 4; the other presets are readable.

| Preset | Border | Background | Foreground | Use Case |
|--------|--------|------------|------------|----------|
| High Contrast | 0 | 0 | 1 | Text, menus, maximum readability |
| Green Terminal | 0 | 0 | 5 | Retro terminal aesthetic |
| Ocean | 6 | 6 | 3 | Water scenes (marginal contrast, 3.2) |
| Sunset | 2 | 8 | 7 | Warm scenes (marginal contrast, 3.2) |
| Nature | 5 | 0 | 13 | Outdoor, forest |
| Professional UI | 6 | 0 | 14 | Applications, tools (marginal contrast, 3.7) |

## Contrast Guidelines

The classes below use the difference of the luminances in the palette table (0-8). The thresholds are a recommendation of this guide: a difference of 4 or more is readable, from 3 up to 4 is marginal, below 3 is hard to read. <!-- A:PET-003 -->

**Readable combinations** (luminance difference 4 or more): <!-- A:PET-004 -->

- 0/1 (Black/White), 0/7 (Black/Yellow), 0/13 (Black/Lt.Green), 0/3 (Black/Cyan)
- 6/1 (Blue/White), 6/7 (Blue/Yellow), 11/1 (Dk.Grey/White), 12/1 (Grey/White)

**Marginal** (luminance difference from 3 up to 4):

- 0/12 (Black/Grey), 3/6 (Cyan/Blue)

**Unreadable** (luminance difference below 3):

- 12/15 (Grey/Lt.Grey), 11/12 (Dk.Grey/Grey), 2/4 (Red/Purple)
- 6/11 (Blue/Dk.Grey), 9/11 (Brown/Dk.Grey), 6/14 (Blue/Lt.Blue)

Border matching: Set border=background for seamless look.

## PETSCII vs Screen Codes

**PETSCII codes** ($00-$FF): Used in BASIC strings, CHR$(), keyboard input, PRINT statements <!-- A:PET-005 -->
**Screen codes** ($00-$FF): Values directly written to screen memory ($0400-$07E7 by default) <!-- A:PET-006 -->

Screen code ≠ PETSCII code. The KERNAL converts a PETSCII code that it prints to a screen code as follows (reverse video, set with `CHR$(18)`, adds $80 to the screen code; codes $00-$1F and $80-$9F are control codes and print nothing outside quote and insert mode): <!-- A:PET-007 -->

| PETSCII | Screen code |
|---------|-------------|
| $20-$3F | same ($20-$3F) | <!-- A:PET-008 -->
| $40-$5F | PETSCII - $40 ($00-$1F) | <!-- A:PET-009 -->
| $60-$7F | PETSCII - $20 ($40-$5F) | <!-- A:PET-010 -->
| $A0-$BF | PETSCII - $40 ($60-$7F) | <!-- A:PET-011 -->
| $C0-$DF | PETSCII - $80 ($40-$5F) | <!-- A:PET-012 -->
| $E0-$FE | PETSCII - $80 ($60-$7E) | <!-- A:PET-013 -->
| $FF | $5E | <!-- A:PET-014 -->

The file `c64://graphics/character-set` lists every screen code with its PETSCII code and glyph. <!-- A:PET-015 -->

**Usage**:

- BASIC/printing: Use PETSCII codes with CHR$() or PRINT
- Direct screen memory: Use screen codes with POKE to $0400+offset
- Tools: `c64_graphics` with `op: "render_petscii_art"` returns the PETSCII codes of the art (`petsciiCodes`) and the BASIC program that draws it (`program`) <!-- A:PET-016 -->

## Essential PETSCII Symbols

The glyphs are those of the character ROM; the characters shown are the closest Unicode characters.

| PETSCII | Char | Name | Use |
|---------|------|------|-----|
| 32 | (space) | Space | Empty cell | <!-- A:PET-017 -->
| 160 | (shifted space) | Shifted space | Prints as a blank; for a full block print `CHR$(18)+" "` (reverse space) or poke screen code 160 | <!-- A:PET-018 -->
| 65-90 | A-Z / a-z | Letters | Uppercase in the upper case/graphics set; lowercase in the lower/upper case set | <!-- A:PET-019 -->
| 193-218 | graphics / A-Z | Shifted letters | Graphics in the upper case/graphics set; uppercase in the lower/upper case set | <!-- A:PET-020 -->
| 48-57 | 0-9 | Digits | Numbers | <!-- A:PET-021 -->
| 115 | ♥ | Heart | Decoration, life | <!-- A:PET-022 -->
| 122 | ♦ | Diamond | Suit, decoration | <!-- A:PET-023 -->
| 120 | ♣ | Club | Suit, decoration | <!-- A:PET-024 -->
| 97 | ♠ | Spade | Suit, decoration | <!-- A:PET-025 -->
| 94 | ↑ | Up arrow | Direction, pointer | <!-- A:PET-026 -->
| 95 | ← | Left arrow | Direction | <!-- A:PET-027 -->
| 96 | ─ | Horizontal line | Borders, dividers | <!-- A:PET-028 -->
| 125 | │ | Vertical line | Borders | <!-- A:PET-029 -->
| 117 | ╭ | Arc top-left | Rounded corners | <!-- A:PET-030 -->
| 105 | ╮ | Arc top-right | Rounded corners | <!-- A:PET-031 -->
| 106 | ╰ | Arc bottom-left | Rounded corners | <!-- A:PET-032 -->
| 107 | ╯ | Arc bottom-right | Rounded corners | <!-- A:PET-033 -->
| 123 | ┼ | Cross | Grid intersection | <!-- A:PET-034 -->
| 161-191 | Various | Block graphics (block elements and line pieces) | Dithering, gradients | <!-- A:PET-035 -->

## Tool Integration

```javascript
await callTool("c64_graphics", {
  op: "render_petscii_art",
  prompt: "heart",
  borderColor: 0,
  backgroundColor: 6,
  foregroundColor: 1
})
```

Without a bitmap the tool draws three shapes only, chosen by a keyword in the prompt (`heart` or `love`; `face`, `smile`, `smiley` or `happy`; `star` or `sparkle`); a prompt with quoted text, a `text` argument, or any other prompt renders text instead. Returns: `petsciiCodes[]`, `rowHex` (the rendered bitmap as hex rows), `program`, `width`, `height`, `charColumns`, `charRows` (C64 Bridge behaviour). <!-- A:PET-036 -->

## Related Resources

- `c64://graphics/character-set` - Full PETSCII/screen code mappings
- `c64://graphics/vic/spec` - VIC-II registers, colour RAM
- `c64://basic/spec` - BASIC screen commands
