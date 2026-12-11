import test from "#test/runner";
import assert from "#test/assert";
import { printerModule } from "../src/tools/printer.js";

const isVice = (process.env.C64_MODE ?? "").toLowerCase() === "vice";
const testC64uOnly = isVice ? test.skip : test;

function createLogger() {
  return {
    debug() {},
    info() {},
    warn() {},
    error() {},
  };
}

testC64uOnly("print_text prints via Commodore workflow", async () => {
  const calls = [];
  const ctx = {
    client: {
      async printTextOnPrinterAndRun(payload) {
        calls.push(payload);
        return { success: true, details: { lines: 3 } };
      },
    },
    logger: createLogger(),
  };

  const result = await printerModule.invoke(
    "print_text",
    { text: "HELLO", target: "commodore", secondaryAddress: 7, formFeed: true },
    ctx,
  );

  assert.equal(result.content[0].type, "text");
  assert.equal(result.metadata.success, true);
  assert.equal(result.metadata.target, "commodore");
  assert.equal(result.metadata.secondaryAddress, 7);
  assert.equal(result.metadata.formFeed, true);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { text: "HELLO", target: "commodore", secondaryAddress: 7, formFeed: true });
});

testC64uOnly("print_text validates required text", async () => {
  const ctx = {
    client: {
      async printTextOnPrinterAndRun() {
        throw new Error("should not run");
      },
    },
    logger: createLogger(),
  };

  const result = await printerModule.invoke("print_text", { text: "" }, ctx);
  assert.equal(result.isError, true);
  assert.equal(result.metadata.error.kind, "validation");
});

testC64uOnly("print_bitmap_commodore delegates to client", async () => {
  const calls = [];
  const ctx = {
    client: {
      async printBitmapOnCommodoreAndRun(payload) {
        calls.push(payload);
        return { success: true, details: { repeats: payload.repeats ?? 1 } };
      },
    },
    logger: createLogger(),
  };

  const result = await printerModule.invoke(
    "print_bitmap_commodore",
    { columns: [0, 255], repeats: 2, useSubRepeat: 3, secondaryAddress: 0, ensureMsb: true },
    ctx,
  );

  assert.equal(result.content[0].type, "text");
  assert.equal(result.metadata.success, true);
  assert.equal(result.metadata.columnCount, 2);
  assert.equal(result.metadata.repeats, 2);
  assert.equal(result.metadata.useSubRepeat, 3);
  assert.equal(result.metadata.secondaryAddress, 0);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], {
    columns: [0, 255],
    repeats: 2,
    useSubRepeat: 3,
    secondaryAddress: 0,
    ensureMsb: true,
    formFeed: false, // the printer settings could not be read in this fake
  });
});

testC64uOnly("print_bitmap_epson requires density for '*' mode", async () => {
  const ctx = {
    client: {
      async printBitmapOnEpsonAndRun() {
        throw new Error("should not run");
      },
    },
    logger: createLogger(),
  };

  const result = await printerModule.invoke(
    "print_bitmap_epson",
    { columns: [1, 2, 3], mode: "*" },
    ctx,
  );

  assert.equal(result.isError, true);
  assert.equal(result.metadata.error.kind, "validation");
});

testC64uOnly("define_printer_chars uploads character bitmap", async () => {
  const calls = [];
  const ctx = {
    client: {
      async defineCustomCharsOnCommodoreAndRun(payload) {
        calls.push(payload);
        return { success: true, details: { uploaded: payload.chars.length } };
      },
    },
    logger: createLogger(),
  };

  const result = await printerModule.invoke(
    "define_printer_chars",
    {
      firstChar: 65,
      secondaryAddress: 7,
      chars: [
        { a: 1, columns: Array.from({ length: 11 }, () => 0x7f) },
        { columns: Array.from({ length: 11 }, (_, i) => i) },
      ],
    },
    ctx,
  );

  assert.equal(result.content[0].type, "text");
  assert.equal(result.metadata.success, true);
  assert.equal(result.metadata.firstChar, 65);
  assert.equal(result.metadata.count, 2);
  assert.equal(result.metadata.secondaryAddress, 7);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].firstChar, 65);
  assert.equal(calls[0].chars.length, 2);
  assert.equal(calls[0].chars[0].a, 1);
  assert.deepEqual(calls[0].chars[0].columns, Array(11).fill(0x7f));
});

for (const [tool, method, args] of [
  ["print_text", "printTextOnPrinterAndRun", { text: "HI" }],
  ["print_bitmap_commodore", "printBitmapOnCommodoreAndRun", { columns: [1, 2] }],
  ["print_bitmap_epson", "printBitmapOnEpsonAndRun", { columns: [1, 2], mode: "K" }],
  ["define_printer_chars", "defineCustomCharsOnCommodoreAndRun", { firstChar: 65, chars: [{ columns: Array.from({ length: 11 }, () => 0) }] }],
]) {
  testC64uOnly(`${tool} reports a backend failure with its cause`, async () => {
    const ctx = {
      client: { async [method]() { return { success: false, details: { message: "printer offline" } }; } },
      logger: createLogger(),
    };
    const result = await printerModule.invoke(tool, args, ctx);
    assert.equal(result.isError, true, JSON.stringify(result.content));
    assert.match(result.content[0].text, /^C64 backend reported failure while .*: printer offline$/);
  });
}

test("HARD03-037 print_text generates literal <, : and { through CHR$ so no control-code name is expanded", async () => {
  const { buildPrinterBasicProgram } = await import("../src/c64Client.js");
  const program = buildPrinterBasicProgram({ text: "PRESS <RETURN> TO GO :cr: {home}", target: "commodore" });
  assert.ok(!program.includes("{$0D}"), program);
  assert.ok(!/"[^"]*[<{:][^"]*"/u.test(program), program);
  assert.ok(program.includes("CHR$(60)"), program);
  assert.ok(program.includes("CHR$(123)"), program);
});

function printerClient(settings, extra = {}) {
  const calls = { started: 0, reads: 0 };
  const client = {
    async configGet(category) {
      assert.equal(category, "Printer Settings");
      if (settings instanceof Error) throw settings;
      return { "Printer Settings": settings };
    },
    async printTextOnPrinterAndRun() { calls.started += 1; return { success: true, details: {} }; },
    async printBitmapOnCommodoreAndRun() { calls.started += 1; return { success: true }; },
    async printBitmapOnEpsonAndRun() { calls.started += 1; return { success: true }; },
    async defineCustomCharsOnCommodoreAndRun() { calls.started += 1; return { success: true }; },
    // A valid screen, so that a read is counted rather than failing quietly.
    async readScreen() { calls.reads += 1; return "READY.\n"; },
    async readMemory() { calls.reads += 1; return new Uint8Array(1); },
    ...extra,
  };
  return { ctx: { client, logger: createLogger() }, calls };
}

const PRINTER_JOBS = [
  ["print_text", { text: "HELLO" }],
  ["print_bitmap_commodore", { columns: [1] }],
  ["print_bitmap_epson", { columns: [1] }],
  ["define_printer_chars", { firstChar: 66, chars: [{ columns: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] }] }],
];

test("PRINT-275 printer jobs start without reading C64 memory or the screen", async () => {
  for (const [tool, args] of PRINTER_JOBS) {
    const { ctx, calls } = printerClient({ "IEC printer": "Enabled", "Bus ID": 4 });
    const result = await printerModule.invoke(tool, args, ctx);
    assert.equal(result.isError, undefined, `${tool}: ${JSON.stringify(result.content)}`);
    assert.equal(calls.started, 1, tool);
    assert.equal(calls.reads, 0, `${tool} read the C64 while the job could be printing`);
    assert.equal(result.metadata.printerCheck, "enabled", tool);
    assert.match(result.content[0].text, /not observed/, tool);
    assert.match(result.content[0].text, /hang/, tool);
    assert.equal(/completed/.test(result.content[0].text), false, tool);
  }
});

test("PRINT-275 a disabled IEC printer is reported, and the job still runs for a real printer", async () => {
  const { ctx, calls } = printerClient({ "IEC printer": "Disabled", "Bus ID": 4 });
  const result = await printerModule.invoke("print_text", { text: "HI" }, ctx);
  assert.equal(result.isError, undefined);
  assert.equal(calls.started, 1);
  assert.equal(result.metadata.printerCheck, "disabled");
  assert.match(result.content[0].text, /IEC printer is disabled/);
  assert.match(result.content[0].text, /DEVICE NOT PRESENT/);
});

test("PRINT-275 a printer at another bus ID is reported", async () => {
  const { ctx, calls } = printerClient({ "IEC printer": "Enabled", "Bus ID": 5 });
  const result = await printerModule.invoke("print_bitmap_commodore", { columns: [1] }, ctx);
  assert.equal(calls.started, 1);
  assert.equal(result.metadata.printerCheck, "other_bus_id");
  assert.match(result.content[0].text, /bus ID 5/);
});

test("PRINT-275 unreadable or incomplete printer settings are reported as unavailable", async () => {
  for (const settings of [new Error("HTTP 500"), { "IEC printer": "Enabled" }, { "Bus ID": 4 }]) {
    const { ctx, calls } = printerClient(settings);
    const result = await printerModule.invoke("print_text", { text: "HI" }, ctx);
    assert.equal(calls.started, 1);
    assert.equal(result.metadata.printerCheck, "unavailable", JSON.stringify(settings));
  }
});

testC64uOnly("MEDIA-18: bitmap results say the program was started, not that it printed", async () => {
  const ctx = {
    client: { async printBitmapOnCommodoreAndRun() { return { success: true }; } },
    logger: createLogger(),
  };
  const result = await printerModule.invoke("print_bitmap_commodore", { columns: [1] }, ctx);
  assert.ok(!/printed successfully/.test(result.content[0].text));
  assert.match(result.content[0].text, /not checked/);
});

// With PNG output only a form feed writes the page. The Ultimate's printer emulation takes it; a real MPS-801 is not
// verified to (printer-commodore.md marks the form feed as Ultimate), so it is sent by default only when the emulation
// is enabled at device 4.
function printerCtx(settings, calls, method) {
  return {
    client: {
      async configGet() { return settings ? { "Printer Settings": settings } : {}; },
      async [method](payload) { calls.push(payload); return { success: true, details: {} }; },
    },
    logger: createLogger(),
  };
}

testC64uOnly("the form feed defaults on when the Ultimate's IEC printer is enabled at bus ID 4, and off otherwise", async () => {
  for (const [settings, expected] of [[{ "IEC printer": "Enabled", "Bus ID": 4 }, true], [{ "IEC printer": "Disabled", "Bus ID": 4 }, false], [{ "IEC printer": "Enabled", "Bus ID": 5 }, false], [null, false]]) {
    const calls = [];
    const result = await printerModule.invoke("print_text", { text: "HELLO" }, printerCtx(settings, calls, "printTextOnPrinterAndRun"));
    assert.equal(calls[0].formFeed, expected, JSON.stringify(settings));
    assert.equal(result.metadata.formFeed, expected);
  }
  const calls = [];
  await printerModule.invoke("print_text", { text: "HELLO", formFeed: false }, printerCtx({ "IEC printer": "Enabled", "Bus ID": 4 }, calls, "printTextOnPrinterAndRun"));
  assert.equal(calls[0].formFeed, false, "an explicit value wins");
});

testC64uOnly("bitmap and character-definition jobs end the page with a form feed only when the Ultimate's printer is enabled", async () => {
  for (const [op, method, args] of [
    ["print_bitmap_commodore", "printBitmapOnCommodoreAndRun", { columns: [1, 2] }],
    ["print_bitmap_epson", "printBitmapOnEpsonAndRun", { columns: [1, 2] }],
    ["define_printer_chars", "defineCustomCharsOnCommodoreAndRun", { firstChar: 65, chars: [{ columns: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] }] }],
  ]) {
    for (const [settings, expected] of [[{ "IEC printer": "Enabled", "Bus ID": 4 }, true], [{ "IEC printer": "Disabled", "Bus ID": 4 }, false]]) {
      const calls = [];
      await printerModule.invoke(op, args, printerCtx(settings, calls, method));
      assert.equal(calls[0].formFeed, expected, `${op} ${settings["IEC printer"]}`);
    }
  }
});
