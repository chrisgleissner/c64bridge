# Printing Prompts and Routing (for LLM prompt construction)

## Routing

- Unspecified or unknown printer → **Commodore MPS** (PETSCII). <!-- A:PRN-097 -->
- Mentions “Commodore”, “MPS” → use Commodore docs. <!-- A:PRN-098 -->
- Mentions “Epson”, “FX”, “ESC/P” → use Epson docs. <!-- A:PRN-099 -->
- Routing only chooses the byte format. The printer's `Emulation` setting must match it and `IEC printer` must be enabled (see `printer-spec.md`, Prerequisites). <!-- A:PRN-109 -->

## Prompt templates

**Text (Commodore/Epson)** <!-- A:PRN-100 -->
> Print the following text on my [Commodore|Epson] printer: <text>. Ensure CR/LF and page eject.

**Bitmap (Commodore/Epson)** <!-- A:PRN-101 -->
> Print this bitmap at [density]. Provide columns as bytes and desired repeats/line spacing.

**Custom chars (Epson mode only)** <!-- A:PRN-118 -->
> Define user characters with `ESC &` and print <text>. The Commodore mode of the Ultimate emulation parses and ignores downloadable characters (`ESC =`). <!-- A:PRN-102 -->

## Tooling guidance

- Always `OPEN ch,4,sa` → `PRINT#` → `CLOSE ch` (`c64_printer`: sa 0 MPS, 1 Epson). <!-- A:PRN-103 -->
- Add `FF` (`CHR$(12)`) at job end: with PNG output FF writes the page, CLOSE does not. <!-- A:PRN-104 -->
- Commodore bitmap: enter `CHR$(8)`, **repeat** with `CHR$(26)`, **exit** with `CHR$(15)`; **bit7 must be 1** in data. <!-- A:PRN-105 -->
- Epson bitmap: choose `ESC K/L/Y/Z/*/^`; compute `(n,m)` length; set `ESC A 8` for 8‑dot rows. <!-- A:PRN-106 -->

## Cross‑refs

See `printer-spec.md` (overview), `printer-commodore*.md`, `printer-epson*.md` for details.
