// Shot `bugfix` (SCRIPT.md): a typo is reported as a BASIC error, and the corrected program runs.
const program = (keyword) => `10 PRINT "CHECKING"\n20 ${keyword} "ALL SYSTEMS GO"`;

export default {
  name: "bugfix",
  async run(shot) {
    await shot.call(1, "c64_system", { op: "reset", waitForReady: true, readyTimeoutMs: 15000 });
    const failed = await shot.call(2, "c64_program", { op: "upload_run_basic", program: program("PRONT"), verify: true, autoFix: false }, { expectError: true });
    if (!failed.text.includes("?SYNTAX ERROR IN 20")) throw new Error(`call 2 does not report ?SYNTAX ERROR IN 20: ${failed.text}`);
    shot.mark("error");
    await shot.textStep(200);
    await shot.call(3, "c64_program", { op: "upload_run_basic", program: program("PRINT"), verify: true, autoFix: false });
    shot.mark("fixed");
    await shot.textStep(200);
    const screen = await shot.call(4, "c64_memory", { op: "read_screen" });
    if (!screen.text.includes("ALL SYSTEMS GO")) throw new Error(`the screen does not show ALL SYSTEMS GO:\n${screen.text}`);
  },
};
