/*
 * c64_config batch_update on an Ultimate: POST /v1/configs applies every valid item, also when it refuses another one and
 * answers 400 (apply_store in 1541ultimate software/api/route_configs.cc). So the batch is checked against the choices
 * and ranges that the device reports before it is sent, and an error names what was applied.
 */
type Batch = Record<string, Record<string, string>>;
type Rejected = { item: string; reason: string };

interface ConfigReader {
  configGet(category: string, item?: string): Promise<unknown>;
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

/** The firmware compares category and item names without regard to case. */
const entry = (from: unknown, name: string): unknown =>
  Object.entries(record(from) ?? {}).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];

const status = (error: unknown): number | undefined => (error as { response?: { status?: number } } | undefined)?.response?.status;

function refusal(description: Record<string, unknown>, value: string): string | undefined {
  const { values, min, max } = description;
  if (Array.isArray(values) && !values.some((choice) => String(choice).toLowerCase() === value.toLowerCase())) {
    return `"${value}" is not one of ${values.map((choice) => JSON.stringify(choice)).join(", ")}`;
  }
  if (typeof min === "number" && typeof max === "number" && /^[+-]?\d+$/.test(value) && !/^[+-]?0\d/.test(value)
    && (Number(value) < min || Number(value) > max)) return `${value} is outside ${min} to ${max}`;
  return undefined;
}

/** The items that the device would refuse. What cannot be read is left to the firmware. */
export async function refusedBatchItems(client: ConfigReader, batch: Batch): Promise<Rejected[]> {
  const refused: Rejected[] = [];
  for (const [category, items] of Object.entries(batch)) {
    for (const [item, value] of Object.entries(items)) {
      let described: unknown;
      try {
        described = entry(await client.configGet(category, item), category);
      } catch (error) {
        if (status(error) !== 404) return refused;
        refused.push({ item: category, reason: "the device has no such category" });
        break;
      }
      if (!record(described)) continue;
      const description = record(entry(described, item)); // absent for an unknown item, which the firmware answers with {}
      const reason = description ? refusal(description, value) : "the category has no such item";
      if (reason) refused.push({ item: `${category}/${item}`, reason });
    }
  }
  return refused;
}

/** Which items of a refused batch the device holds now; undefined when it cannot be read. */
async function readBack(client: ConfigReader, batch: Batch): Promise<{ applied: string[]; rejected: string[] } | undefined> {
  const applied: string[] = [];
  const rejected: string[] = [];
  try {
    for (const [category, items] of Object.entries(batch)) {
      const current = await client.configGet(category).then((reply) => entry(reply, category), (error: unknown) => {
        if (status(error) === 404) return undefined;
        throw error;
      });
      for (const [item, value] of Object.entries(items)) {
        const now = entry(current, item);
        (now !== undefined && String(now).toLowerCase() === value.toLowerCase() ? applied : rejected).push(`${category}/${item}`);
      }
    }
  } catch {
    return undefined;
  }
  return { applied, rejected };
}

/** What a failed batch left behind, for the error; undefined when the failure does not mean that a part was applied. */
export async function partialBatch(client: ConfigReader, batch: Batch, details: unknown): Promise<{ items: { applied: string[]; rejected: string[] } | undefined; sentence: string } | undefined> {
  const failure = record(details);
  let outcome: { applied: string[]; rejected: string[] } | undefined;
  if (Array.isArray(failure?.results)) { // VICE reports every item
    const names = (success: boolean) => (failure.results as Array<{ item: string; success: boolean }>).filter((result) => result.success === success).map(({ item }) => item);
    outcome = { applied: names(true), rejected: names(false) };
  } else if (failure?.status === 400) {
    outcome = await readBack(client, batch);
    if (!outcome) return { items: undefined, sentence: "The valid items of the batch were applied" };
  }
  if (!outcome) return undefined;
  const sentence = outcome.applied.length === 0
    ? "No item of the batch was applied"
    : `The valid items of the batch were applied: ${outcome.applied.join(", ")}. Not applied: ${outcome.rejected.join(", ")}`;
  return { items: outcome, sentence };
}
