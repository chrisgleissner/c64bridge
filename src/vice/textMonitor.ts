/**
 * The text monitor of VICE beside the Binary Monitor, for the two commands that only it has: a disk image is put into the
 * drive and taken out without a reset. VICE 3.10 answers both connections while the CPU is stopped (uimon_in in
 * monitor/mon_util.c), so a command is sent while the Binary Monitor holds the CPU.
 */
import net from "node:net";

const PROMPT = /\([CD\d]+:\$[0-9a-f]+\)\s*$/i;
const ANSWER_MS = 10_000;

export class TextMonitor {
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
    if (/error|failed|cannot|invalid/i.test(answer)) throw new Error(`VICE could not change the disk: ${answer.trim()}`);
  }

  close(): void { this.socket.destroy(); }

  private async command(line: string): Promise<string> {
    let answer = "";
    const read = (data: Buffer) => { answer += data.toString("latin1"); };
    this.socket.on("data", read);
    try {
      this.socket.write(`${line}\n`);
      const last = Date.now() + ANSWER_MS;
      while (!PROMPT.test(answer)) {
        if (this.socket.destroyed) throw new Error("The text monitor of VICE closed the connection.");
        if (Date.now() > last) throw new Error(`The text monitor of VICE did not answer "${line.slice(0, 40)}".`);
        await this.nudge();
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
      return answer.replace(PROMPT, "");
    } finally {
      this.socket.off("data", read);
    }
  }
}
