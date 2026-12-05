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

const printerSettings = (settings) => async (category) => {
  assert.equal(category, "Printer Settings");
  return { "Printer Settings": settings };
};

test("PRINT-275 print_text starts the job without reading the screen while it prints", async () => {
  let started = 0;
  const ctx = {
    client: {
      configGet: printerSettings({ "IEC printer": "Enabled", "Bus ID": 4 }),
      async printTextOnPrinterAndRun() { started += 1; return { success: true, details: {} }; },
      async readScreen() { throw new Error("a screen read while the job prints can hang it"); },
      async readMemory() { throw new Error("a memory read while the job prints can hang it"); },
    },
    logger: createLogger(),
  };
  const result = await printerModule.invoke("print_text", { text: "HELLO" }, ctx);
  assert.equal(result.isError, undefined, JSON.stringify(result.content));
  assert.equal(started, 1);
  assert.equal(result.metadata.printerCheck, "enabled");
  assert.match(result.content[0].text, /not observed/);
  assert.match(result.content[0].text, /hang/);
  assert.equal(/completed/.test(result.content[0].text), false);
});

test("PRINT-275 print_text refuses before running when the IEC printer is disabled", async () => {
  let started = 0;
  const ctx = {
    client: {
      configGet: printerSettings({ "IEC printer": "Disabled", "Bus ID": 4 }),
      async printTextOnPrinterAndRun() { started += 1; return { success: true }; },
    },
    logger: createLogger(),
  };
  const result = await printerModule.invoke("print_text", { text: "HI" }, ctx);
  assert.equal(result.isError, true);
  assert.equal(started, 0);
  assert.match(result.content[0].text, /IEC printer.*disabled/i);
});

test("PRINT-275 print_text refuses before running when the printer is not at bus ID 4", async () => {
  let started = 0;
  const ctx = {
    client: {
      configGet: printerSettings({ "IEC printer": "Enabled", "Bus ID": 5 }),
      async printTextOnPrinterAndRun() { started += 1; return { success: true }; },
    },
    logger: createLogger(),
  };
  const result = await printerModule.invoke("print_text", { text: "HI" }, ctx);
  assert.equal(result.isError, true);
  assert.equal(started, 0);
  assert.match(result.content[0].text, /bus ID 5/);
});

test("PRINT-275 print_text still starts the job when the printer settings cannot be read", async () => {
  const ctx = {
    client: {
      async configGet() { throw new Error("HTTP 500"); },
      async printTextOnPrinterAndRun() { return { success: true }; },
    },
    logger: createLogger(),
  };
  const result = await printerModule.invoke("print_text", { text: "HI" }, ctx);
  assert.equal(result.metadata.success, true);
  assert.equal(result.metadata.printerCheck, "unavailable");
});

test("PRINT-275 bitmap and character jobs check the printer settings before running", async () => {
  for (const [tool, method, args] of [
    ["print_bitmap_commodore", "printBitmapOnCommodoreAndRun", { columns: [1] }],
    ["print_bitmap_epson", "printBitmapOnEpsonAndRun", { columns: [1] }],
    ["define_printer_chars", "defineCustomCharsOnCommodoreAndRun", { firstChar: 66, chars: [{ columns: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] }] }],
  ]) {
    let started = 0;
    const ctx = {
      client: { configGet: printerSettings({ "IEC printer": "Disabled", "Bus ID": 4 }), async [method]() { started += 1; return { success: true }; } },
      logger: createLogger(),
    };
    const result = await printerModule.invoke(tool, args, ctx);
    assert.equal(result.isError, true, tool);
    assert.equal(started, 0, tool);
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
