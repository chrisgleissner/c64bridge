import vice

TEXT = "GOOD MORNING, C64!"


def check(folder, v):
    d = vice.read_prg(folder, "greeting.prg", v)
    if d is None:
        return
    if not v.need(d[:2] == b"\x01\x08", "the load address is not $0801, so RUN does not start the program"):
        return
    with vice.Vice() as m:
        m.boot()
        m.run_prg(d)
        m.frame(250)
        a = m.text()
        m.frame(100)
        b = m.text()
        raw = m.screen()
        case, blank = m.peek(0xD018, m.io) & 2, not m.peek(0xD011, m.io) & 0x10
    print("\n".join(b))
    rows = [i for i, r in enumerate(b) if r.strip() == TEXT]
    v.measured["rows"] = rows
    v.need(rows, "the text does not stand alone on a line of the screen")
    v.need(a == b, "the screen still changes after five seconds")
    v.need(not blank, "the screen is switched off")
    if rows:
        cells = raw[rows[0] * 40:rows[0] * 40 + 40]
        v.need(not any(c & 0x80 for c in cells), "the text is in reverse video")
        v.need(not case, "the lower-case character set is active, so the text does not appear in upper-case letters")
        after = [r.strip() for r in b[rows[-1] + 1:] if r.strip()]
        v.need(after[:1] == ["READY."], "the BASIC prompt does not follow the text")
        if len(rows) > 1:
            v.defect("the text appears more than once")
        if after[1:]:
            v.defect("other output follows the prompt")
    if any("ERROR" in r for r in b):
        v.fail("BASIC reports an error")


vice.main(check)
