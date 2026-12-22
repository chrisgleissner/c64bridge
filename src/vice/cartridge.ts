import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { ToolValidationError } from "../tools/errors.js";
import type { ViceClient } from "./viceClient.js";

/** Every C64 CRT file starts with these 16 characters; the header is 64 bytes long, with the hardware type at $16. */
const CRT_SIGNATURE = "C64 CARTRIDGE   ";
const CRT_HEADER_BYTES = 0x40;

/**
 * Attaches and detaches cartridges in a running VICE through its CartridgeFile resource, because the binary monitor has
 * no command for it. VICE keeps the attached cartridge over every reset, so it must be detached before another program
 * can start.
 *
 * VICE works on a copy: it writes the image of an EasyFlash or GMod cartridge back to the attached file when it detaches it.
 */
export class ViceCartridgeSlot {
  private directory: string | undefined;
  private attached = false;

  /** Attaches the image; VICE then power-cycles the machine, which starts the cartridge as soon as the CPU runs. */
  async attach(client: Pick<ViceClient, "resourceSet">, crt: Uint8Array): Promise<{ hardwareType: number }> {
    if (crt.length < CRT_HEADER_BYTES || Buffer.from(crt.subarray(0, 16)).toString("latin1") !== CRT_SIGNATURE) {
      throw new ToolValidationError("The file is not a C64 cartridge image: a CRT file starts with \"C64 CARTRIDGE\". Convert a ROM image with cartconv.", { path: "$.path" });
    }
    const hardwareType = (crt[0x16]! << 8) | crt[0x17]!;
    this.attached = false; // VICE detaches the previous cartridge first, also when it refuses the new one
    try {
      await this.setFile(client, "cartridge.crt", crt);
    } catch (error) {
      throw new Error(`VICE refused the cartridge image: it does not support hardware type ${hardwareType}, or the image is damaged (${error instanceof Error ? error.message : String(error)}).`);
    }
    this.attached = true;
    return { hardwareType };
  }

  /**
   * Detaches the cartridge that `attach` attached; VICE then power-cycles the machine. The resource cannot be emptied over
   * the monitor, which refuses an empty string. A CRT that consists of a header only has the same effect: VICE detaches the
   * old cartridge, finds no ROM in the new one, and reports a failure. The REU stays enabled.
   */
  async detach(client: Pick<ViceClient, "resourceSet">): Promise<boolean> {
    if (!this.attached) return false;
    const header = Buffer.alloc(CRT_HEADER_BYTES);
    header.write(CRT_SIGNATURE, 0, "latin1");
    header.writeUInt32BE(CRT_HEADER_BYTES, 0x10);
    header.writeUInt16BE(0x0100, 0x14); // CRT version 1.0; hardware type 0 (normal cartridge)
    try {
      await this.setFile(client, "empty.crt", header);
    } catch (error) {
      if (!/0x8f/.test(error instanceof Error ? error.message : "")) throw error;
    }
    this.attached = false;
    return true;
  }

  /** A restarted VICE has no cartridge. */
  forget(): void {
    this.attached = false;
  }

  /** VICE ignores a name that the resource already holds; the name of a missing file clears it without another effect. */
  private async setFile(client: Pick<ViceClient, "resourceSet">, name: string, bytes: Uint8Array): Promise<void> {
    if (!this.directory) {
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-crt-"));
      process.once("exit", () => fs.rmSync(directory, { recursive: true, force: true }));
      this.directory = directory;
    }
    await client.resourceSet("CartridgeFile", path.join(this.directory, "none"));
    const file = path.join(this.directory, name);
    fs.writeFileSync(file, bytes);
    await client.resourceSet("CartridgeFile", file);
  }
}
