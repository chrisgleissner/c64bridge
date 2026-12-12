import { readFile, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { withTaskStateLock } from "../../src/taskStateLock.ts";

const file = process.argv[2];
await withTaskStateLock(file, async () => {
  const state = JSON.parse(await readFile(file, "utf8"));
  const resume = once(process, "message");
  process.send("entered");
  await resume;
  await writeFile(file, JSON.stringify([...state, "child"]));
});
process.disconnect();
