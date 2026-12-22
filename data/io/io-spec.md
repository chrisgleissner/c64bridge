# Commodore 64 I/O Specification

**Scope:** Single source of truth for C64 I/O architecture and programmer interfaces.  

**Companion docs:** 

- `data/io/cia-spec.md` (CIA registers/semantics)
- `data/drive/drive-spec.md` (disk drive details)
- `data/printer/printer-spec.md` (printer details)

---

## 1. I/O Topology (What connects where)

- **CIA1 (@ $DC00)** → Keyboard matrix, Joystick Port 1 (PRB) and Port 2 (PRA) (sharing the matrix lines), paddle port select and paddle fire buttons, Datasette read (FLAG), IRQ output. <!-- A:IO-001 -->
- **CIA2 (@ $DD00)** → Serial IEC bus (ATN/CLOCK/DATA), User Port (PB0–PB7; RS‑232 lines), VIC bank select (PRA[1:0]), NMI output. <!-- A:IO-002 -->
- **6510 CPU Port ($0000/$0001)** → Memory map control; **Datasette motor, sense, write** lines. Datasette **read** goes to **CIA1 FLAG**. <!-- A:IO-003 -->
- **Expansion Port** → Direct 6510 bus (A/D/R/W/Φ2/IRQ/NMI/RESET); cartridges/REUs map registers/ROM, **bypassing CIAs**. (Not verified here.) <!-- A:IO-004 -->
- **SID** → Paddles (analog) POTX/POTY; audio; not covered here. <!-- A:IO-005 -->
- **VIC-II** → Lightpen latch (the light pen line is shared with the Port 1 fire line); video; not covered here. <!-- A:IO-006 -->

(For CIA registers and bit meanings, see `cia-spec.md`.)

---

## 2. Device Addressing & KERNAL I/O

- **Device numbers:** Keyboard=0, Tape=1, RS‑232=2, Screen=3; device numbers 4–30 are on the IEC bus. By convention printers use **4–7** (usually 4) and storage devices **8–30** (usually the first disk is **8**). Secondary addresses distinguish channels on the same device. (The convention is not verified here.) <!-- A:IO-007 -->  
  The Ultimate printer emulation accepts bus ID 4 or 5 (1541ultimate source; not verified on a C64U). <!-- A:PRN-108 -->
- **Bus role:** C64 is IEC **master**; commands: **LISTEN**, **TALK**, **UNLISTEN**, **UNTALK**, **OPEN/CLOSE channel**, with **ATN** controlling command vs data phases. <!-- A:IO-008 -->
- **Key KERNAL entry points:** `OPEN`, `CLOSE`, `CHKIN`, `CHKOUT`, `CLRCHN`, `CHRIN`, `CHROUT`, `LOAD`, `SAVE` (see pagetable KERNAL reference for exact call vectors/regs).

---

## 3. Serial IEC Bus (Disk, Printers)

**Physical lines (on CIA2 PRA):**  

- **b3 ATN OUT**, **b4 CLOCK OUT**, **b5 DATA OUT** (active‑low drivers via 7406), **b6 CLOCK IN**, **b7 DATA IN**. Use open‑collector semantics (0V=true/active). <!-- A:IO-009 -->
- Bytes shift **LSB first**, valid on **CLK rising** (edge not verified here). <!-- A:IO-010 -->

**Protocol sketch:**  

1) Master asserts **ATN**, sends device **TALK/LISTEN** + (optional) **secondary address**. <!-- A:IO-011 -->  
2) Data phase with **ATN released**; the talker sends the bytes, the listener acknowledges. **EOI** marks the last byte (not verified here). <!-- A:IO-012 -->  
3) Master sends **UNLISTEN/UNTALK** to end. <!-- A:IO-013 -->

> Use KERNAL calls where possible; custom fastloaders may bit‑bang CIA2 lines for speed.

---

## 4. Datasette (Tape) I/O

- **CPU Port ($0001):** **bit5 MOTOR** (0=on; Mapping the C64 states the opposite), **bit4 SENSE** (0=key pressed), **bit3 WRITE** (tape out). Direction via $0000. <!-- A:IO-014 -->
- **Read:** Cassette **READ → CIA1 /FLAG** (negative‑edge sensitive). **ICR bit4** is set on an edge; enable the IRQ via the ICR mask. <!-- A:IO-015 -->
- **Implication:** Software can **toggle** write/motor; the READ line has no level‑readable input, only the FLAG edge (not verified here), so loaders measure inter‑edge timing (often with CIA timers). <!-- A:IO-016 -->

---

## 5. Keyboard (Matrix Scan) — Detailed

**Hardware:** 8×8 matrix via **CIA1**: write **PRA ($DC00)** to select **column**, read **PRB ($DC01)** to sense **rows** (active‑low). Configure **DDRA=$FF**, **DDRB=$00**. Typical scan masks: `$FE,$FD,$FB,$F7,$EF,$DF,$BF,$7F`. <!-- A:IO-017 -->
The KERNAL decodes the key found at matrix position column×8+row with four 64‑entry tables (normal, SHIFT, Commodore, CTRL). <!-- A:IO-018 -->
**Algorithm (debounce omitted):**  

```text
init:  DDRA=$FF, DDRB=$00
for col in 0..7:
  PRA = ~(1<<col)            ; one column low, others high
  rows = ~PRB                ; read active rows (a 1 bit = pressed)
  record (col, rows)         ; map to keys
```

**Notes:**  

- Joystick **Port 1** shares the PRB bits: a direction pulls a row bit low in every column, so the KERNAL scan sees a key. With a stick in Port 1, Right is read as the “2” key, Fire as SPACE and Down as the ← key (Mapping the C64 p. 174 names “2”). Prefer **Port 2** for games. <!-- A:IO-019 -->
- **Shift/Ctrl/Commodore** are matrix keys; handle modifiers in lookup. <!-- A:IO-020 -->
- The KERNAL scan routine is SCNKEY (`$FF9F`); custom code may be faster/leaner. <!-- A:IO-021 -->

---

## 6. Joysticks, Lightpen, Paddles

- **Joysticks:** Digital switches, active‑low: bit 0 up, 1 down, 2 left, 3 right, 4 fire. **Port 1 → CIA1 PRB[0..4]** (`$DC01`), **Port 2 → CIA1 PRA[0..4]** (`$DC00`) (see `cia-spec.md` mapping). Joystick‑keyboard contention exists on Port 1. <!-- A:IO-022 -->
- **Lightpen:** Routed via VIC /LP; shares the Port 1 fire line (PRB bit 4). Use the VIC registers `$D013`/`$D014` for the position latch. <!-- A:IO-023 -->
- **Paddles:** Analog via **SID POTX/POTY**; the control port is selected with **CIA1 PRA bits 7/6** (`%01` Port 1, `%10` Port 2); the buttons are on bits 2 and 3 of PRB (Port 1) and PRA (Port 2). <!-- A:IO-024 -->

---

## 7. User Port (Rear Edge Connector)

- **Logical:** **CIA2 PRB (PB0–PB7)** as general‑purpose digital I/O; configure with **DDRB**; read/write via **PRB**. KERNAL also provides RS‑232 routines mapping PB pins. <!-- A:IO-025 -->
- **RS‑232:** TTL‑level via User Port; needs level shifting (e.g., MAX232). High‑speed bit‑bangers (e.g., UP9600) leverage CIA timing/interrupts. <!-- A:IO-026 -->

---

## 8. Expansion Port (Cartridges/REU/Fastloaders)

- **Direct 6510 bus exposure:** A[15:0], D[7:0], R/W, Φ2, /IRQ, /NMI, /RESET, chip selects. Devices can map ROM/RAM/I/O and trap vectors. **No CIA mediation.** (Not verified here.) <!-- A:IO-027 -->

---

## 9. VIC Bank Select (Memory Windows)

- **CIA2 PRA[1:0]:** **00=$C000–FFFF**, **01=$8000–BFFF**, **10=$4000–7FFF**, **11=$0000–3FFF (KERNAL default)**. Controls VIC’s addressable 16 KiB bank. (Use with VIC memory pointers). <!-- A:IO-028 -->

---

## 10. Recommended Access Patterns (Summary)

- **Prefer KERNAL** for disk/printer where compatibility matters; switch to custom IEC only for speed‑critical paths.
- **Keyboard:** CIA1 column‑by‑column scan; handle Port‑1 joystick aliasing.
- **Tape:** Control motor/write via $0001; measure **FLAG** edges via CIA1 ICR.
- **User Port:** Set DDRB and use PRB; add RS‑232 level shifting if interfacing to standard serial.
- **Expansion Port:** Memory‑mapped by cartridge; coordinate with bank switching and KERNAL vectors.

---

## 11. External References

- **CIA details:** `cia-spec.md` (this repo).  
- **Printers:** `data/printer/printer-spec.md` (this repo).  
- **KERNAL API (official lookup):** pagetable.com C64 KERNAL reference.
- **IEC protocol (electrical & byte‑level):** Derogee “IEC dissected”; pagetable Standard Serial overview; Wikipedia Commodore bus.
- **Keyboard matrix & scan masks:** C64 OS deep‑dive.
- **Datasette lines:** C64‑Wiki Cassette Port; Luigi Di Fraia on FLAG edge; 6510 port overview.
- **User Port/RS‑232:** C64‑Wiki Serial Port; pagetable UP9600.
