/**
 * The text monitor of VICE beside the Binary Monitor, for what only it can do: a disk image is put into the drive and taken
 * out without a reset, warp mode is switched and a resource is set to an empty value. VICE 3.10 answers both connections while the CPU is stopped (uimon_in in
 * monitor/mon_util.c), so a command is sent while the Binary Monitor holds the CPU.
 */
import net from "node:net";

/** VICE prints a prompt whenever it enters the monitor, so a prompt does not show that a command was executed. */
const PROMPTS = /\([CD\d]+:\$[0-9a-f]+\)\s*/gi;
/** What `print` answers: a tab and the number in decimal. */
const PRINTED = /\t(\d+)\r?\n/g;
const ANSWER_MS = 10_000;
/** VICE leaves the second of two lines that arrive together until more comes, so the mark is sent again. */
const MARK_AGAIN_MS = 200;
/** The buffer of VICE for a line has 260 bytes. */
const LONGEST_LINE = 240;

export class TextMonitor {
  /** The last number that VICE was asked to print. */
  private mark = 0x1000;

  private constructor(private readonly socket: net.Socket, private readonly nudge: () => Promise<unknown>) {}

  /** `nudge` is a harmless command of the Binary Monitor: VICE looks at the text connection after each one. */
  static async connect(port: number, nudge: () => Promise<unknown>): Promise<TextMonitor> {
    const socket = net.connect(port, "127.0.0.1");
    await new Promise<void>((resolve, reject) => { socket.once("connect", resolve); socket.once("error", reject); });
    socket.on("error", () => {}); // the next command reports it
    return new TextMonitor(socket, nudge);
  }

  /** An empty text takes the disk out. */
  async attach(file: string, unit = 8): Promise<void> {
    if (file.includes("\"")) throw new Error("The path of a disk image must not contain a quotation mark.");
    const answer = await this.command(file === "" ? `detach ${unit}` : `attach "${file}" ${unit}`);
    if (/failed|error|cannot|unimplemented/i.test(answer)) throw new Error(`VICE could not change the disk: ${answer.trim()}`);
  }

  /** The Binary Monitor has no command for warp mode. */
  async warpIsOn(): Promise<boolean> {
    return /is on/i.test(await this.command("warp"));
  }

  async setWarp(on: boolean): Promise<void> {
    await this.command(`warp ${on ? "on" : "off"}`);
  }

  /** The Binary Monitor refuses an empty value, and `""` is no string to the text monitor: an escaped NUL ends it at once. */
  async clearResource(name: string): Promise<void> {
    const answer = await this.command(`resset "${name}" "\\x00"`);
    if (/error/i.test(answer)) throw new Error(`VICE could not clear ${name}: ${answer.trim()}`);
  }

  close(): void { this.socket.destroy(); }

  /** Sends a command and then marks to print: the first one that is printed shows that the command is done. */
  private async command(line: string): Promise<string> {
    if (Buffer.byteLength(line) > LONGEST_LINE) throw new Error("The path of a disk image is too long for the text monitor of VICE.");
    let answer = "";
    const read = (data: Buffer) => { answer += data.toString("latin1"); };
    this.socket.on("data", read);
    try {
      const first = this.mark + 1;
      const began = Date.now();
      let marked = 0;
      this.socket.write(`${line}\n`);
      for (;;) {
        const done = [...answer.matchAll(PRINTED)].find(([, number]) => Number(number) >= first);
        if (done) return answer.slice(0, done.index).replace(PROMPTS, "");
        if (this.socket.destroyed) throw new Error("The text monitor of VICE closed the connection.");
        if (Date.now() - began > ANSWER_MS) throw new Error(`The text monitor of VICE did not answer "${line.slice(0, 40)}".`);
        await this.nudge();
        await new Promise((resolve) => setTimeout(resolve, 2));
        if (Date.now() - marked < MARK_AGAIN_MS) continue;
        this.mark += 1;
        marked = Date.now();
        this.socket.write(`print $${this.mark.toString(16)}\n`);
      }
    } finally {
      this.socket.off("data", read);
    }
  }
}
