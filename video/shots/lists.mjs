// Shot `lists` (SCRIPT.md): session start, counts, versions and the idle READY prompt.
// The four opening protocol requests are sent for every shot by lib/mcp-client.mjs.
import fs from "node:fs";
import path from "node:path";

export default {
  name: "lists",
  async run(shot) {
    const status = await shot.request("resources/read", { uri: "c64://platform/status" });
    if (!status.contents?.length) throw new Error("c64://platform/status is empty");
    // The trace elides long responses, so the full tool list is stored beside it for lib/facts.mjs.
    const { tools } = await shot.request("tools/list", {});
    const listed = tools.map(({ name, description, inputSchema }) => ({ name, description, ops: inputSchema?.properties?.op?.enum ?? [] }));
    if (!listed.some((tool) => tool.ops.length > 0)) throw new Error("tools/list names no operations");
    fs.mkdirSync(shot.shotDir, { recursive: true });
    fs.writeFileSync(path.join(shot.shotDir, "tools.json"), `${JSON.stringify(listed, null, 2)}\n`);
    await shot.call(1, "c64_vice", { op: "version" });
    await shot.call(2, "c64_system", { op: "reset", waitForReady: true, readyTimeoutMs: 15000 });
    shot.mark("boot");
    await shot.textStep(300);
  },
};
