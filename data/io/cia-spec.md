# Commodore 64 CIA Specification

> Purpose: Single source of truth for CIA hardware on the C64 (LLM/MCP).  
> Companion specs: `io-spec.md` (system I/O topology, IEC/tape/ports), `data/printer/printer-spec.md` (printers).  
> Notes: Do **not** duplicate I/O details here—refer to `io-spec.md`. This file defines *exact CIA semantics*. Where sources disagree, this spec follows the MOS 6526 data sheet and the VICE 3.10 CIA emulation. Mapping the C64 gives the opposite paddle select assignment at `$DC00` (VICE and its own `$D419` entry agree with this table) and inverts the meaning of CRA bit 5 and, in its register summary for `$DC0F`, of CRB bit 7; Programmer's Reference Guide and Mapping the C64 are otherwise used as listed in the provenance.

## Overview

- **Chips:** 2× MOS **6526** (6526A and 8521 in later machines); the C64 programs described here do not depend on the differences, which concern interrupt and timer timing (not verified here). <!-- A:CIA-001 -->
- **Address blocks:** **CIA1** `$DC00–$DC0F` (mirrored every 16 bytes to `$DCFF`), **CIA2** `$DD00–$DD0F` (mirrored to `$DDFF`). <!-- A:CIA-002 -->
- **Core units:** Ports **PA/PB (8+8)**, **Timers A/B (16‑bit)**, **TOD clock+alarm (BCD)**, **Serial shift (SDR)**, **ICR**. <!-- A:CIA-003 -->
- **System wiring:** CIA1 → **/IRQ**; CIA2 → **/NMI**. <!-- A:CIA-004 -->
- **RESTORE key:** pressing RESTORE causes an NMI (stock C64 hardware). <!-- A:GDEV-670 --> To ignore it with the KERNAL off, point the NMI vector at `$FFFA/$FFFB` at an `RTI`. <!-- A:GDEV-527 --> With the KERNAL on, point `$0318/$0319` at an `RTI`: the KERNAL NMI entry `$FE43` is `SEI` followed by `JMP ($0318)`, so the `RTI` returns from the NMI. <!-- A:KRN-031 -->
- **FLAG inputs:** **CIA1** FLAG is the cassette READ line, **CIA2** FLAG is user port pin B. <!-- A:CIA-005 -->
- **KERNAL initialisation (IOINIT, `$FDA3`):** CIA1 `DDRA=$FF` (PA out), `DDRB=$00` (PB in); CIA2 `DDRA=$3F` (bits 6–7 in), `DDRB=$00`; `$DD00` is set to `$07` (VIC bank 0); both CRA and CRB are written with `$08` (timers stopped, one-shot) and all interrupt masks are cleared with `$7F`; CIA1 Timer A is then started as the 1/60 s interrupt timer. <!-- A:CIA-006 -->
- **Cross‑refs:** IEC bus, user port pins, datasette lines, VIC bank select, joystick/paddles/key scan → see `io-spec.md`.

## CIA #1 Registers (`$DC00–$DC0F`) — Keyboard/Joysticks/Paddles/Lightpen/IRQ

| Address | Decimal | Name | Function / Bits (compact) |
|:-------:|:-------:|:-----|:---------------------------|
| `$DC00` | 56320 | **PRA** | Keyboard **column select** (write), **joy2** read, paddle select/fire. **b7..b0** column select (0 selects the column); **b7/b6** paddle port select for the SID (write `%01xxxxxx` = value 64 selects Port 1, `%10xxxxxx` = value 128 selects Port 2; VICE 3.10 model, Mapping the C64 gives the opposite for `$DC00`, not measured on hardware); **b4** joy2 fire (0=pressed); **b3..b0** joy2 right, left, down, up (0=pressed); **b3..b2** paddle fires of Port 2. | <!-- A:CIA-007 -->
| `$DC01` | 56321 | **PRB** | Keyboard **row read**, **joy1** read, timer outputs. **b7..b0** rows (0=pressed); **b7** Timer B out (when enabled); **b6** Timer A out (when enabled); **b4** joy1 fire (0=pressed); **b3..b0** joy1 right, left, down, up (0=pressed); **b3..b2** paddle fires of Port 1. | <!-- A:CIA-008 -->
| `$DC02` | 56322 | **DDRA** | Port A direction (0=in, 1=out). KERNAL value `$FF`. | <!-- A:CIA-009 -->
| `$DC03` | 56323 | **DDRB** | Port B direction (0=in, 1=out). KERNAL value `$00`. | <!-- A:CIA-010 -->
| `$DC04` | 56324 | **TALO** | Timer A **low**. **R:** counter; **W:** latch low. | <!-- A:CIA-011 -->
| `$DC05` | 56325 | **TAHI** | Timer A **high**. **R:** counter; **W:** latch high; while the timer is stopped (CRA b0=0) the write also loads the latch into the counter, while it runs only the latch changes. | <!-- A:CIA-012 -->
| `$DC06` | 56326 | **TBLO** | Timer B **low**. **R/W** as above. | <!-- A:CIA-013 -->
| `$DC07` | 56327 | **TBHI** | Timer B **high**. **R/W** as above. | <!-- A:CIA-014 -->
| `$DC08` | 56328 | **TOD10TH** | TOD tenths BCD (0–9). **CRB7=0:** writes set **time**; **=1:** set **alarm**. | <!-- A:CIA-015 -->
| `$DC09` | 56329 | **TODSEC** | TOD seconds BCD. | <!-- A:CIA-016 -->
| `$DC0A` | 56330 | **TODMIN** | TOD minutes BCD. | <!-- A:CIA-017 -->
| `$DC0B` | 56331 | **TODHR** | TOD hours BCD; **b7 AM/PM** (1=PM). **Write** (time writes only, CRB7=0) stops the clock until tenths (`$DC08`) is written; **read** latches the registers until tenths is read. | <!-- A:CIA-018 -->
| `$DC0C` | 56332 | **SDR** | Serial shift data. **CRA6:** 0=input (SP→SDR on CNT↑); 1=output (SDR→SP, CNT strobes). | <!-- A:CIA-019 -->
| `$DC0D` | 56333 | **ICR** | **R:** b0 TA UF, b1 TB UF, b2 TOD=ALARM, b3 serial byte, b4 FLAG; **b7**=latched IRQ indication: set when a source whose mask bit is set raises its flag, kept until ICR is read (not a live AND of status and mask). **W:** b7=1 sets mask bits 0–4 that are written as 1; b7=0 clears them. **A read clears** the status bits and the latched IRQ. Measured on the C64U: Timer A flag, bit 7, read-clear and the `$81/$01` mask writes; Timer B, TOD alarm, serial and FLAG bits are specified by the 6526 data sheet and not measured on the C64U. | <!-- A:CIA-020 -->
| `$DC0E` | 56334 | **CRA** | **Timer A ctrl**/**serial/TOD**: **b0** start; **b1** PB6 enable; **b2** PB6 mode (1 toggle / 0 pulse); **b3** one‑shot; **b4** force load (strobe); **b5** count source (1=CNT / 0=Φ2); **b6** SDR dir (1 out); **b7** TOD input frequency (1=50 Hz / 0=60 Hz). | <!-- A:CIA-021 -->
| `$DC0F` | 56335 | **CRB** | **Timer B ctrl/TOD select**: **b0** start; **b1** PB7 enable; **b2** PB7 mode; **b3** one‑shot; **b4** force load (strobe); **b6..b5** mode: `00`=Φ2, `01`=CNT, `10`=TA underflow, `11`=TA underflow while CNT is high; **b7** TOD write target (1=ALARM/0=TIME). | <!-- A:CIA-022 -->

**Notes (CIA1):** Keyboard matrix via column write (PRA) + row read (PRB), active‑low. Joystick‑keyboard contention on **Port 1** (PRB) exists; avoid or gate scanning accordingly. Paddle port select uses **PRA b7/b6**; paddle *positions* are read via SID POTX/POTY; paddle buttons via CIA (bits 2–3). The light pen shares the control port 1 line with joystick 1 fire (PRB b4 at `$DC01`) and latches the VIC light pen registers via `/LP`. <!-- A:CIA-023 -->

## CIA #2 Registers (`$DD00–$DD0F`) — IEC/User Port/RS‑232/VIC Bank/NMI

| Address | Decimal | Name | Function / Bits (compact) |
|:-------:|:-------:|:-----|:---------------------------|
| `$DD00` | 56576 | **PRA** | **IEC** + **VIC bank** + RS‑232 TXD. **b7** DATA IN, **b6** CLOCK IN, **b5** DATA OUT, **b4** CLOCK OUT, **b3** ATN OUT (bus lines active‑low via drivers); **b2** RS‑232 TXD (user port M); **b1..b0** VIC 16 KiB bank: `00=$C000–FFFF`, `01=$8000–BFFF`, `10=$4000–7FFF`, `11=$0000–3FFF` (KERNAL value `11`). | <!-- A:CIA-024 -->
| `$DD01` | 56577 | **PRB** | **User Port/RS‑232** lines (TTL). **b7** DSR (L), **b6** CTS (K), **b5** User‑J, **b4** DCD (H), **b3** RI (F), **b2** DTR (E), **b1** RTS (D), **b0** RXD (C). **Also:** PB7/PB6 timer outputs when enabled. | <!-- A:CIA-025 -->
| `$DD02` | 56578 | **DDRA** | Port A direction. KERNAL value `$3F` (b6–b7 in). | <!-- A:CIA-026 -->
| `$DD03` | 56579 | **DDRB** | Port B direction. KERNAL value `$00`; RS‑232 may set b1–b2 out when opened. | <!-- A:CIA-027 -->
| `$DD04` | 56580 | **TALO** | Timer A low (R counter / W latch low). | <!-- A:CIA-028 -->
| `$DD05` | 56581 | **TAHI** | Timer A high (R counter / W latch high). | <!-- A:CIA-029 -->
| `$DD06` | 56582 | **TBLO** | Timer B low. | <!-- A:CIA-030 -->
| `$DD07` | 56583 | **TBHI** | Timer B high. | <!-- A:CIA-031 -->
| `$DD08` | 56584 | **TOD10TH** | TOD tenths BCD. (OS typically unused here.) | <!-- A:CIA-032 -->
| `$DD09` | 56585 | **TODSEC** | TOD seconds BCD. | <!-- A:CIA-033 -->
| `$DD0A` | 56586 | **TODMIN** | TOD minutes BCD. | <!-- A:CIA-034 -->
| `$DD0B` | 56587 | **TODHR** | TOD hours BCD + AM/PM (b7). | <!-- A:CIA-035 -->
| `$DD0C` | 56588 | **SDR** | Serial shift data (rarely used by OS; available via user port SP2/CNT2). | <!-- A:CIA-036 -->
| `$DD0D` | 56589 | **ICR** | As CIA1, but flags drive **/NMI**. **b4**=FLAG (user‑port pin B). | <!-- A:CIA-037 -->
| `$DD0E` | 56590 | **CRA** | As CIA1 `$DC0E`. | <!-- A:CIA-038 -->
| `$DD0F` | 56591 | **CRB** | As CIA1 `$DC0F`. | <!-- A:CIA-039 -->

**Notes (CIA2):** Provides **IEC** master control (ATN/CLOCK/DATA), **User Port** digital I/O and RS‑232 signals, and **VIC bank** selection via `PRA[1:0]`. `/PC2` (handshake) pulses low for one cycle after a **PRB** access—available on user port for external strobing (not verified here). <!-- A:CIA-040 -->

## Timers (A/B) — Operation

- **16‑bit down‑counters** with separate **latches**. The latch is loaded into the counter by **CRA/CRB b4** (force load) and on every underflow; a high‑byte write while the timer is stopped also loads it; while the timer runs, a high‑byte write changes only the latch (MOS 6526 datasheet, Interval Timers). <!-- A:CIA-041 -->
- **Clock sources:** Φ2 (system cycles) or **CNT** pulses; **Timer B** can count **Timer A underflows**, with mode `11` counting them only while CNT is high. <!-- A:CIA-042 -->
- **Underflow:** Sets the ICR bit (and asserts IRQ/NMI if that source is enabled). Optional **PB6/PB7** **pulse** (b2=0) or **toggle** (b2=1). **b3=1** one‑shot (the timer stops after the underflow, CR b0 reads 0); else auto‑reload. <!-- A:CIA-043 -->
- **Readback:** Reads return the current counter. The low and the high byte are two separate reads and the counter keeps running between them; read the high byte, the low byte and the high byte again, and repeat when the two high bytes differ. <!-- A:CIA-044 -->
- **KERNAL use:** CIA1 Timer A is the 1/60 s interrupt timer (latch `$4295` NTSC, `$4025` PAL); tape I/O repurposes the CIA1 timers, the serial (IEC) routines use CIA1 Timer B for EOI and timeouts; CIA2 timers are used by RS‑232. <!-- A:CIA-045 -->

## Time‑of‑Day (TOD) Clock — BCD + Alarm

- **Regs:** `$xx08–$xx0B` (10th, sec, min, hr). **Hours b7**=AM/PM. <!-- A:CIA-046 -->
- **Write target:** **CRB7=0** write **time**; **CRB7=1** write **alarm**. <!-- A:CIA-047 -->
- **Halt rule:** Writing **TODHR** in time mode (CRB7=0) stops the clock until **TOD10TH** is written (per Mapping the C64; VICE 3.10 source `ciacore.c:886-895` implements it for time writes only, an alarm write does not halt; not measured on VICE or the C64U). <!-- A:CIA-048b -->
- **Read latch:** Reading **TODHR** freezes the register contents (the clock keeps running) until **TOD10TH** is read. <!-- A:CIA-048 -->
- **Tick source:** **CRA7** selects 60 Hz/50 Hz for the TOD input. **Alarm match** sets ICR bit2 (IRQ/NMI by CIA). <!-- A:CIA-049 -->

## Serial Shift (SDR) — SP/CNT

- **Direction:** **CRA6** (0=in, 1=out). <!-- A:CIA-050 -->
- **Input:** On **CNT↑**, bit from **SP** shifts into SDR; byte complete → **ICR b3**. <!-- A:CIA-051 -->
- **Output:** With Timer A running in continuous mode, SDR shifts MSB→LSB out **SP** with **CNT** strobes; byte complete → **ICR b3**. <!-- A:CIA-052 -->
- **System:** The OS uses port‑bit IEC rather than the SDR; the SDR remains available on user port **SP1/CNT1** (CIA1) and **SP2/CNT2** (CIA2). <!-- A:CIA-053 -->

## Interrupts (ICR) — Mask/Status

- **Status read (clears):** b0 TA UF, b1 TB UF, b2 TOD alarm, b3 serial, b4 FLAG; **bit 7** is the latched IRQ indication: it is set when a status bit becomes set while its mask bit is set. Clearing a mask bit leaves an already latched IRQ pending (VICE 3.10 source, not run on the C64U); only reading ICR acknowledges it. A status bit that is set while its mask bit is clear gives b7=0 (C64U: `$01`; with the mask set `$81`). Measured on the C64U: the Timer A bit, bit 7 and the read-clear; the other bits are not measured on the C64U. <!-- A:CIA-054 -->
- **Mask write:** **b7=1** sets the mask bits written as 1; **b7=0** clears them; bits written as 0 are unchanged. <!-- A:CIA-055 -->
- **Wiring:** CIA1 ICR → **/IRQ**; CIA2 ICR → **/NMI** (not maskable by SEI). <!-- A:CIA-056 -->

## Pinout (logical summary)

`PA0–PA7`, `PB0–PB7` (parallel I/O); `/PC` (handshake pulse after PB access; only CIA2 connected externally); `SP` (serial data), `CNT` (count/serial clock); `FLAG` (neg‑edge IRQ/NMI input); `/IRQ` (CIA1), `/NMI` (CIA2); `RS0–RS3` (reg select); `DB0–DB7`; `R/W`; `/CS`; `/RES`; `Φ2`; `Vcc`; `Vss` (not verified here). <!-- A:CIA-057 -->  
User‑port mapping for CIA2 PRB and PRA b2 is defined in `io-spec.md` (pin letters C..N).  

## Behavior Notes / Gotchas (LLM hints)

- **Keyboard scan vs Joystick 1:** Shared on **PRB**; keyscan can misread joystick state and vice‑versa. Gate scan or prefer **Port 2** for games. <!-- A:CIA-058 -->
- **Paddles:** Buttons via CIA **bits 2–3**; *positions* via **SID** POTX/POTY; select the port with **PRA b7/b6** (the KERNAL keyboard scan writes PRA every interrupt, so stop it first). <!-- A:CIA-059 -->
- **Mirroring:** Any `$xx00–$xx0F` alias in the `$xx10–$xxFF` window reaches the same registers; use base addresses for clarity. <!-- A:CIA-060 -->
- **VIC bank:** Use **CIA2 PRA[1:0]**; update VIC `$D018` pointers accordingly (see `io-spec.md`). <!-- A:CIA-061 -->
- **Datasette:** READ→CIA1 **FLAG** (ICR b4); MOTOR/WRITE/SENSE via CPU `$0001` (see `io-spec.md`). <!-- A:CIA-062 -->

## Cross‑References

- **System I/O (IEC, tape, user/expansion ports, keyboard algorithm):** `io-spec.md`  
- **Printers:** `data/printer/printer-spec.md`  
- **KERNAL vector/entry points:** `../kernal/rom-routines.md`

---

**Provenance:**

- [C64 Programmer’s Reference Guide](https://www.zimmers.net/cbmpics/cbm/c64/c64prg.txt)
- [Mapping the C64](https://www.zimmers.net/anonftp/pub/cbm/c64/manuals/mapping-c64_txt)
