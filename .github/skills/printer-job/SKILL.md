---
name: printer-job
description: Use when the user wants to print text or bitmaps, or define custom characters, on a Commodore (MPS) or Epson printer from a C64U or U2.
---

## Intent

Use this skill for printer text output, bitmap output, and custom character definition.

## Inputs

- Printer family: Commodore or Epson.
- Backend: `c64_printer` is available on `c64u` and `u2` only, not on `vice`. <!-- A:TOOL-093 -->
- Desired output type: text, bitmap row, or custom character definition.
- Any device or secondary-address requirements.

## Execution

1. Use `c64_printer` with `op: "print_text"` for text workflows.
2. Use `c64_printer` with `op: "print_bitmap"` for bitmap row workflows.
3. Use `c64_printer` with `op: "define_chars"` for custom character definitions.
4. Surface any generated BASIC or payload details the user must keep or reuse.

## Validation

- The operations check the Ultimate's printer settings first (IEC printer enabled, bus ID 4) and then start the job without watching it.
- Do not read C64 memory or the screen while the job prints: a REST read can make the KERNAL miss the printer's end-of-data acknowledgement, and the program then waits for ever. Read the screen once after the job had time to finish; a short text takes a few seconds. <!-- A:ULT-187 -->

1. Confirm which printer family and operation ran.
2. Summarize any generated program text or printer control assumptions.

## Safety

- Confirm printer family before issuing printer-specific control sequences.
