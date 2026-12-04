// Layout and encoding of GET /v1/machine:menu_screen (doc/c64u/c64-rest-api.md REST-076 layout, REST-127 ASCII
// characters; the 1541U API_DOC says "1000 screen codes", which the 2026-12-03 runs contradicted). The case opens the Ultimate menu with the REST menu button,
// reads machine:menu_screen, decodes it as ASCII and as screen codes, closes the menu with the button and checks that
// machine:menu_screen answers 404 again. Upper-case letters are $41-$5A in ASCII and in the lower-case screen-code
// set, so only lower-case letters tell the encodings apart: a mixed-case word such as "Back" or "Help" in the ASCII
// decoding ($61-$7A) means ASCII; in screen codes those letters would be $01-$1A. The control range $00-$1F also
// holds the menu's frame graphics, so its byte count alone proves nothing.
export default {
  assertions: ["A:REST-076", "A:REST-127", "A:REST-134", "A:REST-135"],
  // u2: the U2's own menu, opened with the U2's REST menu button and shown on the C64U's screen.
  targets: ["u64", "c64u", "u2"],
  description: "machine:menu_screen with the menu open: 2000 bytes, ASCII characters (not screen codes), and 404 after closing",
  timeoutMs: 60000,
  async run(ctx) {
    const readMenu = () => ctx.rest("GET", "/v1/machine:menu_screen");
    const pressMenu = () => ctx.rest("PUT", "/v1/machine:menu_button");
    const before = await readMenu();
    ctx.check("menu closed at start", before.status === 404, `HTTP ${before.status}`, "REST-076");
    if (before.status !== 404) return;
    // Poll machine:menu_screen instead of a fixed wait: until `want` (200 after opening, 404 after closing) or 5 s. With
    // the menu open, also until two reads 100 ms apart return the same bytes, so the screen is read after it was drawn.
    const waits = {};
    const waitMenu = async (label, want) => {
      const t = Date.now();
      let response, prev, reads = 0, matched = false;
      try {
        for (;;) {
          response = await readMenu();
          reads++;
          matched = response.status === want && (want !== 200 || (prev?.status === 200 && Buffer.compare(prev.bytes, response.bytes) === 0));
          if (matched || Date.now() - t >= 5000) return { response, matched };
          prev = response;
          await ctx.sleep(100);
        }
      } finally {
        waits[label] = { status: response?.status, ms: Date.now() - t, reads, matched };
      }
    };
    const button = {};
    let opening;
    try {
      button.open = (await pressMenu()).status;
      opening = await waitMenu("open", 200);
    } finally {
      let after = opening?.response;
      try {
        // A lost response can hide a successful toggle. Confirm HTTP 200 before each close press.
        if (after?.status !== 200 && after?.status !== 404) after = await readMenu();
        for (const label of ["close", "secondClose"]) {
          if (after.status !== 200) break;
          try { button[label] = (await pressMenu()).status; }
          catch (error) { ctx.observe(`${label}ButtonError`, String(error)); }
          try { ({ response: after } = await waitMenu(label, 404)); }
          catch (error) {
            ctx.observe(`${label}PollError`, String(error));
            after = await readMenu();
          }
          if (label === "secondClose") ctx.check("menu closed after one press", false, `needed a second press; now HTTP ${after.status}`);
        }
      } catch (error) {
        after = undefined;
        ctx.observe("menuCleanupError", String(error));
      }
      ctx.observe("menuButton", button);
      ctx.observe("menuScreenWaits", waits);
      ctx.observe("menuScreenAfterClose", { status: after?.status, text: after?.text?.slice(0, 80) });
      ctx.check("404 after closing", after?.status === 404, after ? `HTTP ${after.status}` : "menu state could not be confirmed", "REST-076");
    }
    const { response: open, matched } = opening;
    ctx.check("stable menu frame", matched, `HTTP ${open.status} after ${waits.open.reads} reads`);
    if (!matched) return;
    const b = Buffer.from(open.bytes ?? []);
    ctx.artifact("menu_screen.bin", b);
    const sc = (c) => {
      const v = c & 0x7f;
      if (v === 0) return "@"; if (v <= 26) return String.fromCharCode(96 + v); if (v < 32) return "?";
      if (v < 64) return String.fromCharCode(v); if (v <= 90) return String.fromCharCode(v); return "#";
    };
    // Layout (REST-076): 1000 character bytes (40 x 25), then 1000 colour bytes.
    const chars = b.subarray(0, 1000), colours = b.subarray(1000);
    const ascii = [...chars].map((c) => (c >= 32 && c < 127 ? String.fromCharCode(c) : ".")).join("");
    const screen = [...chars].map(sc).join("");
    const cols = 40;
    // IP addresses on the menu are replaced, so the ledger carries no network details.
    const lines = (t) => Array.from({ length: Math.ceil(t.length / cols) }, (_, i) => t.slice(i * cols, (i + 1) * cols)).filter((l) => /[A-Za-z]{3}/.test(l)).slice(0, 8).map((l) => l.replace(/\d+\.\d+\.\d+\.\d+/g, "<ip>"));
    const count = (lo, hi) => [...chars].filter((c) => c >= lo && c <= hi).length;
    const stats = {
      length: b.length, contentType: open.contentType, charsAsciiLower: count(0x61, 0x7a), charsControlRange: count(0x00, 0x1f), charsHighBit: count(0x80, 0xff),
      colourBytesDistinct: [...new Set(colours)].sort((x, y) => x - y),
      // Rows (0-24) whose colour bytes have a non-zero background nibble (bits 4-7), and reverse letters (bit 7 set,
      // bits 0-6 a letter) with their row.
      rowsWithBackground: [...new Set([...colours].map((c, i) => (c >> 4 ? Math.floor(i / cols) : -1)).filter((r) => r >= 0))],
      reverseLetterRows: [...new Set([...chars].map((c, i) => (c >= 0x80 && /[A-Za-z]/.test(String.fromCharCode(c & 0x7f)) ? Math.floor(i / cols) : -1)).filter((r) => r >= 0))],
    };
    ctx.observe("menuScreen", { status: open.status, ...stats, asciiLines: lines(ascii), screenCodeLines: lines(screen) });
    const mixedAscii = ascii.match(/\b[A-Z][a-z]{2,}\b/g) ?? [];
    const mixedScreen = screen.match(/\b[A-Z][a-z]{2,}\b/g) ?? [];
    const encoding = mixedAscii.length > mixedScreen.length ? "ASCII" : mixedScreen.length > mixedAscii.length ? "screen codes" : "undecided";
    ctx.observe("mixedCaseWords", { ascii: [...new Set(mixedAscii)].slice(0, 10), screenCodes: [...new Set(mixedScreen)].slice(0, 10) });
    ctx.observe("encoding", encoding);
    ctx.expect("menuScreen", "REST-076: 2000 bytes while the menu is shown, 404 when no menu is shown; REST-127: the character bytes are ASCII");
    ctx.check("200 with the menu open", open.status === 200, `HTTP ${open.status}`, "REST-076");
    ctx.check("2000 bytes", b.length === 2000, `${b.length} bytes`, "REST-076");
    ctx.check("ASCII characters (REST-127)", encoding === "ASCII", `decoded as ${encoding}`);
    // REST-127 layout clauses: frame graphics in $00-$1F; exactly one line (the selected entry, a text line) has a
    // non-zero background nibble; on the C64U bit 7 marks reverse text (the title).
    ctx.check("frame graphics in $00-$1F (REST-127)", stats.charsControlRange >= 40, `${stats.charsControlRange} bytes in $00-$1F`);
    const sel = stats.rowsWithBackground;
    const selText = sel.length === 1 ? ascii.slice(sel[0] * cols, sel[0] * cols + cols) : "";
    if (ctx.target === "u2") {
      ctx.notApplicable("REST-134", "the U2 menu has no background colours (REST-135)");
      // REST-135: no background anywhere; among the list rows (between the title row 0 and the status row 24) exactly one
      // text line has a white foreground (1): the selected entry.
      const fgRows = (fg) => [...new Set([...colours].map((c, i) => ((c & 15) === fg ? Math.floor(i / cols) : -1)).filter((r) => r > 0 && r < 24))];
      const white = fgRows(1);
      const whiteText = white.length === 1 ? ascii.slice(white[0] * cols, white[0] * cols + cols) : "";
      ctx.check("U2: no line with a background colour (REST-135)", sel.length === 0, `rows with a background: ${JSON.stringify(sel)}`);
      ctx.check("U2: one list line with a white foreground, a text line (REST-135)", white.length === 1 && /[A-Za-z]{3}/.test(whiteText), `rows ${JSON.stringify(white)}: ${whiteText.replace(/\d+\.\d+\.\d+\.\d+/g, "<ip>")}`);
    } else {
      ctx.notApplicable("REST-135", "stated for the Ultimate II+L");
      ctx.check("one line with a non-zero background, a text line (REST-134)", sel.length === 1 && /[A-Za-z]{3}/.test(selText), `rows ${JSON.stringify(sel)}: ${selText.replace(/\d+\.\d+\.\d+\.\d+/g, "<ip>")}`);
    }
    if (ctx.target === "c64u") ctx.check("C64U: reverse letters have bit 7 set (REST-127)", stats.reverseLetterRows.length > 0, `rows ${JSON.stringify(stats.reverseLetterRows)}, ${stats.charsHighBit} bytes $80-$FF`);
  },
};
