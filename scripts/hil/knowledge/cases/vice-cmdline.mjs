// VICE command line (README.md "VICE_HEADLESS"): VICE 3.10 has no -headless option, and this build needs a display.
// Runs the installed x64sc (VICE_BINARY, else /usr/local/bin/x64sc) with an option it does not know and without a display.
import { spawnSync } from "node:child_process";

/** Exit status and output of one bounded run of the emulator. */
export function runVice(binary, args, env) {
  const r = spawnSync(binary, args, { env, encoding: "utf8", timeout: 15000 });
  return { status: r.status, signal: r.signal, output: `${r.stdout ?? ""}${r.stderr ?? ""}`, timedOut: r.error?.code === "ETIMEDOUT" };
}

export default {
  assertions: ["A:TOOL-899"],
  targets: ["vice"],
  description: "VICE 3.10 command line: -headless is an unknown option (reported, exit), and this build does not start without a display",
  timeoutMs: 120_000,
  async run(ctx) {
    const binary = process.env.VICE_BINARY ?? "/usr/local/bin/x64sc";
    const version = runVice(binary, ["-version"], process.env);
    const unknown = runVice(binary, ["-headless"], process.env);
    const noDisplay = runVice(binary, ["-default"], Object.fromEntries(Object.entries(process.env).filter(([k]) => !["DISPLAY", "WAYLAND_DISPLAY"].includes(k))));
    ctx.observe("vice", { version: version.output.trim().split("\n")[0], unknown: { status: unknown.status, output: unknown.output.trim().split("\n").slice(0, 2) }, noDisplay: { status: noDisplay.status, output: noDisplay.output.trim().split("\n").slice(-2) } });
    ctx.check("TOOL-899 the installed VICE is 3.10", /VICE 3\.10/.test(version.output), version.output.trim());
    ctx.check("TOOL-899 VICE 3.10 reports an unknown option -headless and exits with a non-zero status", !unknown.timedOut && unknown.status !== 0 && /Unknown option '-headless'/.test(unknown.output), `${unknown.status} ${unknown.output.slice(0, 120)}`, "TOOL-899");
    ctx.check("TOOL-899 this build (without headless UI) cannot open a display when none is set: it exits with a non-zero status", !noDisplay.timedOut && noDisplay.status !== 0 && /cannot open display/i.test(noDisplay.output), `${noDisplay.status} ${noDisplay.output.slice(-120)}`, "TOOL-899");
  },
};
