// Disk image creation (files/{path}:create_*) and drive control (drives/{drive}:*) over REST on every Ultimate product
// (doc/c64u/c64-rest-api.md, doc/vice/vice-bm-vs-c64u-rest.md). Images are created in /Temp/_kc-scratch and removed. The
// state of drive A (enabled, mode, ROM, image) is read first and put back.
import { SCRATCH_DIR, ftpGet, makeScratch, removeScratch } from "../ftp.mjs";
import { HOSTS } from "../device.mjs";
import { enc, errorsOf, json } from "../rest-api-lib.mjs";

const NAME = "KCDISK";
const FILES = ["kcf.d64", "kcf.d71", "kcf.d81", "kcf.dnp", "kc sp.d64", "kcm.d64"];
const DNP_TRACKS = 3;

/** Expected image size per type: D64 35 tracks, D71 two sides of 35 tracks, D81 80 x 40 blocks, DNP tracks x 256 x 256. */
export const IMAGE_BYTES = { d64: 174848, d71: 349696, d81: 819200, dnp: DNP_TRACKS * 256 * 256 };
/** Offset of the disk name in the header block of each image type (D64/D71 18/0 + $90, D81 40/0 + 4); DNP is searched. */
export const NAME_OFFSET = { d64: 357 * 256 + 0x90, d71: 357 * 256 + 0x90, d81: 1560 * 256 + 4 };

/** Whether `image` holds `name` (PETSCII upper case equals ASCII for letters) where the type keeps its title. */
export function titleOk(type, image, name) {
  if (!image) return false;
  const at = NAME_OFFSET[type];
  if (at === undefined) return image.subarray(0, 4096).includes(Buffer.from(name));
  return image.subarray(at, at + name.length).toString("latin1") === name;
}

/** The drive entry named `key` from GET /v1/drives (`a`, `b`, or the first entry that is neither). */
export function driveEntry(list, key) {
  for (const e of list ?? []) { const [k, v] = Object.entries(e)[0]; if (k === key) return v; }
  return undefined;
}

export default {
  assertions: ["A:REST-090", "A:REST-123", "A:REST-125", "A:REST-126", "A:VICE-017", "A:VICE-026", "A:VICE-027"],
  targets: ["u64", "c64u", "u2"],
  description: "Disk image creation (D64, D71, D81, DNP; URL-encoded path; existing file) and drive control (reset, mount, remove, on, off, set_mode, load_rom) over REST",
  timeoutMs: 240_000,
  async run(ctx) {
    const host = HOSTS[ctx.target];
    const put = (p, o) => ctx.rest("PUT", p, o);
    const get = (p) => ctx.rest("GET", p);
    const leftover = makeScratch(host, "/Temp");
    ctx.check("scratch folder (precondition)", leftover, "cannot create /Temp/_kc-scratch");
    if (!leftover) return;
    const dir = `/v1/files/Temp/${SCRATCH_DIR}`;
    const drives = async () => json(await get("/v1/drives")).drives ?? [];
    const a0 = driveEntry(await drives(), "a");
    let restoreMode = null;
    try {
      // ---- image creation
      const made = {};
      for (const [type, file, q] of [["d64", "kcf.d64", `diskname=${NAME}`], ["d71", "kcf.d71", `diskname=${NAME}`], ["d81", "kcf.d81", `diskname=${NAME}`], ["dnp", "kcf.dnp", `tracks=${DNP_TRACKS}&diskname=${NAME}`]]) {
        const r = await put(`${dir}/${file}:create_${type}?${q}`);
        const info = await get(`${dir}/${file}:info`);
        const bytes = ftpGet(host, `/Temp/${SCRATCH_DIR}/${file}`);
        made[type] = { status: r.status, written: json(r).bytes_written, size: json(info).files?.size, title: titleOk(type, bytes, NAME), length: bytes?.length };
      }
      ctx.observe("created", made);
      ctx.check("VICE-027 create_d64, create_d71, create_d81 and create_dnp each answer 200 and make a file of the type's size with the given disk name",
        Object.entries(made).every(([t, m]) => m.status === 200 && m.size === IMAGE_BYTES[t] && m.length === IMAGE_BYTES[t] && m.written === IMAGE_BYTES[t] && m.title), JSON.stringify(made), "VICE-027");
      ctx.check("REST-123 create_d81 makes an image of 3200 blocks of 256 bytes (819200 bytes) whose title is the disk name", made.d81.status === 200 && made.d81.size === 3200 * 256 && made.d81.title, JSON.stringify(made.d81), "REST-123");
      // ---- REST-125, REST-126
      const enc1 = await put(`${dir}/${enc("kc sp.d64")}:create_d64`);
      const listed = String(ftpGet(host, `/Temp/${SCRATCH_DIR}/`) ?? "").split(/\r?\n/);
      const twice = await put(`${dir}/kcf.d64:create_d64`);
      const sizeAfter = json(await get(`${dir}/kcf.d64:info`)).files?.size;
      ctx.check("REST-125 a URL-encoded path (a space as %20) is decoded: the file name has the space", enc1.status === 200 && json(enc1).path?.endsWith("kc sp.d64"), `${enc1.status} ${JSON.stringify(json(enc1))}`, "REST-125");
      ctx.check("REST-126 a create_ call on an existing file answers 500 FILE EXISTS and leaves the file unchanged", twice.status === 500 && errorsOf(twice).includes("FILE EXISTS") && sizeAfter === IMAGE_BYTES.d64, `${twice.status} ${JSON.stringify(errorsOf(twice))}; size ${sizeAfter}; listing ${listed.length}`, "REST-126");

      // ---- REST-090: the drive names a, b, softiec
      const names = {};
      for (const d of ["a", "b", "softiec", "c"]) names[d] = await put(`/v1/drives/${d}:reset`);
      ctx.observe("driveReset", Object.fromEntries(Object.entries(names).map(([k, r]) => [k, `${r.status} ${JSON.stringify(errorsOf(r))}`])));
      ctx.check("REST-090 {drive} accepts a, b and softiec (200) and refuses another name (400 Invalid Drive)", ["a", "b", "softiec"].every((d) => names[d].status === 200) && names.c.status === 400 && errorsOf(names.c).includes("Invalid Drive 'c'"),
        Object.entries(names).map(([k, r]) => `${k} ${r.status} ${JSON.stringify(errorsOf(r))}`).join("; "), "REST-090");
      ctx.check("VICE-017 PUT drives/{drive}:reset resets the selected drive (200 for a, b and softiec)", ["a", "b", "softiec"].every((d) => names[d].status === 200), ["a", "b", "softiec"].map((d) => names[d].status).join(","), "VICE-017");

      // ---- VICE-026: mount, remove, off, on, set_mode, load_rom on drive A
      await put(`${dir}/kcm.d64:create_d64`);
      if (a0?.type) await ctx.configSet("Drive A Settings", "Drive Type", await ctx.configGet("Drive A Settings", "Drive Type"));
      const state = async () => driveEntry(await drives(), "a");
      const steps = {};
      steps.mount = await put(`/v1/drives/a:mount?image=${enc(`/Temp/${SCRATCH_DIR}/kcm.d64`)}&mode=readonly`);
      steps.mounted = await state();
      steps.remove = await put("/v1/drives/a:remove");
      steps.removed = await state();
      steps.off = await put("/v1/drives/a:off");
      steps.isOff = await state();
      steps.on = await put("/v1/drives/a:on");
      steps.isOn = await state();
      const other = a0?.type === "1571" ? "1541" : "1571";
      restoreMode = a0?.type;
      steps.mode = await put(`/v1/drives/a:set_mode?mode=${other}`);
      steps.modeSet = await state();
      steps.rom = await put(`/v1/drives/a:load_rom?file=${enc(`/Flash/roms/${a0?.type === "1541" ? "1541.rom" : "1571.rom"}`)}`);
      steps.romLoaded = await state();
      steps.back = await put(`/v1/drives/a:set_mode?mode=${a0?.type}`);
      steps.backState = await state();
      ctx.observe("driveA", { a0, mounted: steps.mounted, removed: steps.removed, isOff: steps.isOff, isOn: steps.isOn, modeSet: steps.modeSet, romLoaded: steps.romLoaded, backState: steps.backState });
      const codes = ["mount", "remove", "off", "on", "mode", "rom", "back"].map((k) => `${k} ${steps[k].status} ${JSON.stringify(errorsOf(steps[k]))}`).join("; ");
      ctx.check("VICE-026 /v1/drives lists the drive; :mount shows the image, :remove clears it, :off and :on switch the drive, :set_mode changes its type, :load_rom answers 200",
        a0 && String(steps.mounted?.image_file).endsWith("kcm.d64") && steps.removed?.image_file === "" && steps.isOff?.enabled === false && steps.isOn?.enabled === true && steps.modeSet?.type === other
        && ["mount", "remove", "off", "on", "mode", "rom", "back"].every((k) => steps[k].status === 200) && steps.backState?.type === a0.type,
        `${codes}; mounted ${steps.mounted?.image_file}; removed '${steps.removed?.image_file}'; off ${steps.isOff?.enabled}; on ${steps.isOn?.enabled}; mode ${steps.modeSet?.type}`, "VICE-026");
    } finally {
      try {
        await put("/v1/drives/a:remove");
        const cur = driveEntry(await drives(), "a");
        if (restoreMode && cur?.type !== restoreMode) await put(`/v1/drives/a:set_mode?mode=${restoreMode}`);
        if (a0 && cur?.enabled !== a0.enabled) await put(`/v1/drives/a:${a0.enabled ? "on" : "off"}`);
      } catch (e) { ctx.check("drive A restored (cleanup)", false, e.message); }
      const final = driveEntry(await drives(), "a");
      ctx.check("drive A restored (cleanup)", !a0 || (final?.enabled === a0.enabled && final?.type === a0.type && final?.rom === a0.rom && final?.image_file === a0.image_file), `${JSON.stringify(a0)} -> ${JSON.stringify(final)}`);
      const left = removeScratch(host, "/Temp", FILES, leftover || []);
      ctx.check("scratch cleanup", left.length === 0, `left: ${left.join(", ")}`);
    }
  },
};
