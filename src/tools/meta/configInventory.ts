import { ToolValidationError } from "../errors.js";
import { isSensitiveConfigItem, redactConfigValue, REDACTED_PLACEHOLDER } from "../../redact.js";

export interface ConfigInventoryEntry {
  readonly category: string;
  readonly item?: string;
}

export interface ConfigSnapshotData {
  readonly inventory: readonly ConfigInventoryEntry[];
  readonly categories: Record<string, unknown>;
  /** Categories (or items) whose read failed; their snapshot entry is `{ _error }` and is never restored. */
  readonly failed: ReadonlyArray<{ readonly category: string; readonly item?: string; readonly error: string }>;
}

interface ConfigListResult {
  readonly categories?: unknown;
}

interface ConfigReadableClient {
  configsList(): Promise<unknown>;
  configGet(category: string, item?: string): Promise<unknown>;
}

export function normalizeConfigInventory(details: unknown): readonly ConfigInventoryEntry[] {
  const categories = (details as ConfigListResult | null | undefined)?.categories;
  if (!Array.isArray(categories)) {
    return [];
  }

  const inventory: ConfigInventoryEntry[] = [];
  const seen = new Set<string>();

  for (const categoryEntry of categories) {
    if (typeof categoryEntry === "string") {
      const category = categoryEntry.trim();
      if (!category) {
        continue;
      }
      const key = `${category}::`;
      if (!seen.has(key)) {
        seen.add(key);
        inventory.push({ category });
      }
      continue;
    }

    if (!categoryEntry || typeof categoryEntry !== "object") {
      continue;
    }

    const category = typeof (categoryEntry as { name?: unknown }).name === "string"
      ? ((categoryEntry as { name: string }).name).trim()
      : "";
    if (!category) {
      continue;
    }

    const items = Array.isArray((categoryEntry as { items?: unknown }).items)
      ? (categoryEntry as { items: unknown[] }).items
      : [];

    if (items.length === 0) {
      const key = `${category}::`;
      if (!seen.has(key)) {
        seen.add(key);
        inventory.push({ category });
      }
      continue;
    }

    for (const itemEntry of items) {
      if (typeof itemEntry !== "string") {
        continue;
      }
      const item = itemEntry.trim();
      if (!item) {
        continue;
      }
      const key = `${category}::${item}`;
      if (!seen.has(key)) {
        seen.add(key);
        inventory.push({ category, item });
      }
    }
  }

  return inventory;
}

export interface CaptureConfigSnapshotOptions {
  /** Keep credential values (network password, Wi-Fi keys, ...) in plain text. Default: replace them with `***`. */
  readonly includeSecretValues?: boolean;
  /** Read only these categories. Default: every category the device lists. */
  readonly categories?: readonly string[];
}

export async function captureConfigSnapshot(
  client: ConfigReadableClient,
  options: CaptureConfigSnapshotOptions = {},
): Promise<ConfigSnapshotData> {
  const wanted = options.categories ? new Set(options.categories) : undefined;
  const inventory = normalizeConfigInventory(await client.configsList()).filter((entry) =>
    (!wanted || wanted.has(entry.category))
    && !isUnsafeConfigKey(entry.category)
    && !(entry.item !== undefined && isUnsafeConfigKey(entry.item)));
  const categories: Record<string, unknown> = {};
  const failed: Array<{ category: string; item?: string; error: string }> = [];

  const absent = new Set<(typeof inventory)[number]>();

  for (const entry of inventory) {
    try {
      const reply = await client.configGet(entry.category, entry.item);
      assertReplyHoldsCategory(reply, entry.category);
      const normalized = normalizeSnapshotValue(reply, entry);
      const value = options.includeSecretValues
        ? normalized
        : redactConfigValue(normalized, entry.category, entry.item);
      setSnapshotValue(categories, entry, value);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // VICE 3.10 lacks resources of 3.11 (monitor error 0x1, object does not exist): not part of its configuration.
      if (/\bBM error 0x1\b/.test(message)) {
        absent.add(entry);
        continue;
      }
      failed.push({ category: entry.category, ...(entry.item ? { item: entry.item } : {}), error: message });
      setSnapshotValue(categories, entry, { _error: message });
    }
  }

  return { inventory: inventory.filter((entry) => !absent.has(entry)), categories, failed };
}

/** An answer that carries firmware errors instead of the category is a failed read, whatever its HTTP status. */
function assertReplyHoldsCategory(reply: unknown, category: string): void {
  if (reply === null || typeof reply !== "object") return;
  const { errors } = reply as { errors?: unknown };
  if (Array.isArray(errors) && errors.length > 0 && !Object.prototype.hasOwnProperty.call(reply, category)) {
    throw new Error(errors.map(String).join("; "));
  }
}

/**
 * Number of configuration items a snapshot holds. The firmware lists category names only, so a
 * category entry without an item stands for every item that GET /v1/configs/<category> returned,
 * stored under the category name inside the response.
 */
export function countSnapshotItems(data: ConfigSnapshotData): number {
  let count = 0;
  for (const entry of data.inventory) {
    if (entry.item !== undefined) {
      count += 1;
      continue;
    }
    const value = data.categories[entry.category];
    const items = value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)[entry.category]
      : undefined;
    if (items && typeof items === "object" && !Array.isArray(items)) count += Object.keys(items).length;
  }
  return count;
}

/**
 * Drops redacted credential placeholders from a snapshot payload before it is
 * written back, so restoring a default snapshot never sets a password to `***`.
 */
export function stripRedactedSecrets(categories: Record<string, object>): Record<string, object> {
  const strip = (category: string, value: unknown): unknown => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
    const kept: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (entry === REDACTED_PLACEHOLDER && isSensitiveConfigItem(category, key)) continue;
      // Per-item snapshot entries keep the firmware wrapper: { category: { item: value } }.
      kept[key] = strip(entry !== null && typeof entry === "object" && !Array.isArray(entry) ? key : category, entry);
    }
    return kept;
  };
  return Object.fromEntries(
    Object.entries(categories).map(([category, items]) => [category, strip(category, items) as object]),
  );
}

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function isUnsafeConfigKey(key: string): boolean {
  return UNSAFE_KEYS.has(key);
}

/**
 * Rejects category or item names that would resolve to Object.prototype members
 * when used as keys of a plain object. Checked at every depth of the payload.
 */
export function assertSafeConfigKeys(value: unknown, path = "$.categories"): void {
  if (value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    value.forEach((entry, index) => assertSafeConfigKeys(entry, `${path}[${index}]`));
    return;
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (isUnsafeConfigKey(key)) {
      throw new ToolValidationError(`Configuration category or item name "${key}" is not allowed`, { path: `${path}.${key}` });
    }
    assertSafeConfigKeys(entry, `${path}.${key}`);
  }
}

export function validateSnapshotCategories(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Snapshot categories payload must be an object");
  }
  return value as Record<string, unknown>;
}

function setSnapshotValue(target: Record<string, unknown>, entry: ConfigInventoryEntry, value: unknown): void {
  if (!entry.item) {
    target[entry.category] = value;
    return;
  }

  const existing = target[entry.category];
  const bucket = existing && typeof existing === "object" && !Array.isArray(existing)
    ? existing as Record<string, unknown>
    : {};
  bucket[entry.item] = value;
  target[entry.category] = bucket;
}

function normalizeSnapshotValue(value: unknown, entry: ConfigInventoryEntry): unknown {
  if (!entry.item) {
    return value;
  }

  if (
    value
    && typeof value === "object"
    && !Array.isArray(value)
    && (Object.keys(value as Record<string, unknown>).length === 1
      || ((value as Record<string, unknown>).category === entry.category
        && (value as Record<string, unknown>).item === entry.item
        && ["int", "string"].includes(String((value as Record<string, unknown>).type))))
    && Object.prototype.hasOwnProperty.call(value, "value")
  ) {
    return (value as { value: unknown }).value;
  }

  return value;
}