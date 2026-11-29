// Shot `hello` (SCRIPT.md): a BASIC program is uploaded, run, read back from the screen and captured.
import path from "node:path";
import { writeFramePng } from "../lib/step.mjs";

const LINES = ["HELLO FROM YOUR AGENT", "I CAN SEE THIS SCREEN"];

export default {
  name: "hello",
  async run(shot) {
    await shot.call(1, "c64_system", { op: "reset", waitForReady: true, readyTimeoutMs: 15000 });
    shot.mark("before");
    await shot.textStep(150);
    await shot.call(2, "c64_program", { op: "upload_run_basic", program: LINES.map((line, i) => `${(i + 1) * 10} PRINT "${line}"`).join("\n"), verify: true });
    shot.mark("after");
    await shot.textStep(250);
    const screen = await shot.call(3, "c64_memory", { op: "read_screen" });
    for (const line of LINES) {
      if (!screen.text.includes(line)) throw new Error(`the screen does not show ${line}:\n${screen.text}`);
    }
    const capture = await shot.call(4, "c64_graphics", { op: "capture_frame", count: 1, includePixels: true });
    writeFramePng(path.join(shot.workDir, "dissect.png"), capture.data.frames[0], shot.writer.palette);
  },
};
