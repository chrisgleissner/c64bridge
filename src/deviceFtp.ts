// FTP connection to the Ultimate's built-in FTP server (basic-ftp), behind the FtpSession interface.
import { Client, FTPError } from "basic-ftp";
import type { FtpSession, RemoteEntry } from "./deviceUpload.js";

export interface FtpEndpoint {
  readonly host: string;
  readonly port?: number;
  /** Network password of the device. The firmware accepts any user name and compares only the password. */
  readonly password?: string;
}

const TIMEOUT_MS = 30_000;

/** Last line of defence: no CR, LF or other control character may reach an FTP command line. */
function assertPlainName(value: string): void {
  if (/[\u0000-\u001f\u007f]/.test(value)) throw new Error("Refusing an FTP argument with a control character.");
}

/**
 * Connects and logs in. The firmware ignores the user name and checks the password only when a network
 * password is configured, so an unprotected device accepts the anonymous login and a protected one needs
 * the configured network password. basic-ftp tries EPSV first, which the firmware answers with 502, and
 * then uses PASV, the only data mode the firmware offers.
 */
export async function openFtpSession(endpoint: FtpEndpoint, createClient: () => Client = () => new Client(TIMEOUT_MS)): Promise<FtpSession> {
  const client = createClient();
  try {
    await client.access({
      host: endpoint.host,
      port: endpoint.port ?? 21,
      user: "anonymous",
      password: endpoint.password ?? "anonymous",
      secure: false,
    });
  } catch (error) {
    client.close();
    if (error instanceof FTPError && error.code === 530) {
      throw new Error(`The device FTP server rejected the login. Check networkPassword in the c64bridge configuration: ${error.message}`);
    }
    throw error;
  }
  // The firmware answers LIST -a <absolute path> with an error, so every listing changes into the folder first.
  const enter = async (dir: string): Promise<boolean> => {
    try {
      await client.cd(dir);
      return true;
    } catch (error) {
      if (error instanceof FTPError && error.code === 550) return false;
      throw error;
    }
  };
  return {
    async listDir(dir): Promise<RemoteEntry[] | null> {
      if (!(await enter(dir))) return null;
      const entries = await client.list();
      return entries.map((entry) => ({ name: entry.name, isDirectory: entry.isDirectory }));
    },
    async makeDir(dir): Promise<void> {
      assertPlainName(dir);
      // A raw MKD keeps the firmware's reply: basic-ftp's ensureDir ignores an MKD error and fails later on the CWD.
      try {
        await client.send(`MKD ${dir}`);
      } catch (error) {
        throw new Error(`Could not create folder ${dir} on the device: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
    async upload(dir, name, localFile): Promise<void> {
      assertPlainName(dir);
      assertPlainName(name);
      await client.cd(dir);
      await client.uploadFrom(localFile, name);
    },
    async size(dir, name): Promise<number | null> {
      await client.cd(dir);
      try {
        return await client.size(name);
      } catch (error) {
        if (error instanceof FTPError && error.code === 550) return null;
        throw error;
      }
    },
    close(): void {
      client.close();
    },
  };
}
