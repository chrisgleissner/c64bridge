// Ultimate configuration categories, items and values that c64bridge code depends on.
//
// One entry per category and item that code in src/ reads, writes or compares through the device
// configuration (c64_config, config get/set/batch). `values` holds the values the code writes or compares
// with; the device must offer all of them in the item's allowed value set. `valuePattern` is for items whose
// label differs by product ("U64 Turbo Registers" or "C64U Turbo Registers"): at least one allowed value must
// match it. `products` names the products that have the item (checked against GET /v1/configs of each product).
// An entry without `item` states that the category must exist.
//
// test/ultimateConfigDependencies.test.mjs checks this list against the source code and the mock server;
// scripts/hil/knowledge/cases/rest-conformance.mjs checks it against a live device. A new dependency in src/
// needs an entry here. This list holds no device snapshot; it names only what the code needs.

export type UltimateProduct = "u64" | "c64u" | "u2";

export interface ConfigDependency {
  readonly category: string;
  readonly item?: string;
  /** Values the code writes or compares with; the allowed value set of the item must contain each of them. */
  readonly values?: readonly string[];
  /** At least one allowed value of the item must match this expression. */
  readonly valuePattern?: RegExp;
  readonly products: readonly UltimateProduct[];
  /** Where the code uses it: a file in src/ and a text that the file contains. */
  readonly usedIn: ReadonlyArray<{ readonly file: string; readonly text: string }>;
}

const HOST_PRODUCTS: readonly UltimateProduct[] = ["u64", "c64u"];
const ALL_PRODUCTS: readonly UltimateProduct[] = ["u64", "c64u", "u2"];

const SIDSOURCE = "src/sidsourcePlaybackConfig.ts";
const PROFILE = "src/machineProfile.ts";
const SHARED = "src/tools/sidsourceShared.ts";

/** SID decoder addresses the firmware offers: Unmapped, $D400-$D7E0 and $DE00-$DFE0 in steps of $20. */
export const SID_ADDRESS_VALUES: readonly string[] = [
  "Unmapped",
  ...Array.from({ length: 0x20 }, (_, i) => 0xd400 + i * 0x20),
  ...Array.from({ length: 0x10 }, (_, i) => 0xde00 + i * 0x20),
].map((value) => typeof value === "string" ? value : `$${value.toString(16).toUpperCase()}`);

/** Pan labels of the Audio Mixer, as the SIDSOURCE `pan` field and the device use them. */
export const MIXER_PAN_VALUES: readonly string[] = ["Left 5", "Left 4", "Left 3", "Left 2", "Left 1", "Center", "Right 1", "Right 2", "Right 3", "Right 4", "Right 5"];

const REU_SIZE_LABELS = ["128 KB", "256 KB", "512 KB", "1 MB", "2 MB", "4 MB", "8 MB", "16 MB"];

const dependency = (category: string, item: string | undefined, products: readonly UltimateProduct[], usedIn: ConfigDependency["usedIn"], extra: Pick<ConfigDependency, "values" | "valuePattern"> = {}): ConfigDependency =>
  ({ category, ...(item !== undefined ? { item } : {}), products, usedIn, ...extra });

const pair = (make: (n: 1 | 2) => ConfigDependency): ConfigDependency[] => [make(1), make(2)];

export const ULTIMATE_CONFIG_DEPENDENCIES: readonly ConfigDependency[] = [
  // Turbo, video standard: machine profile, SIDSOURCE turbo setup, audio capture clock.
  dependency("U64 Specific Settings", "System Mode", HOST_PRODUCTS, [{ file: "src/c64Client.ts", text: "C64U_SYSTEM_MODE_ITEM" }, { file: PROFILE, text: "\"System Mode\"" }],
    { values: ["PAL", "NTSC", "PAL-60", "PAL-60/L"] }),
  dependency("U64 Specific Settings", "Turbo Control", HOST_PRODUCTS, [{ file: PROFILE, text: "\"Turbo Control\"" }, { file: SIDSOURCE, text: "\"Turbo Control\"" }],
    { values: ["Off", "Manual"], valuePattern: /Turbo Registers/ }),
  dependency("U64 Specific Settings", "CPU Speed", HOST_PRODUCTS, [{ file: PROFILE, text: "\"CPU Speed\"" }, { file: SIDSOURCE, text: "\"CPU Speed\"" }],
    { valuePattern: /^\s*\d+$/ }),
  // Command Interface, REU, U2 host bus.
  dependency("C64 and Cartridge Settings", "Command Interface", ALL_PRODUCTS, [{ file: PROFILE, text: "\"Command Interface\"" }], { values: ["Enabled", "Disabled"] }),
  dependency("C64 and Cartridge Settings", "RAM Expansion Unit", ALL_PRODUCTS, [{ file: PROFILE, text: "\"RAM Expansion Unit\"" }], { values: ["Enabled"] }),
  dependency("C64 and Cartridge Settings", "REU Size", ALL_PRODUCTS, [{ file: PROFILE, text: "\"REU Size\"" }], { values: REU_SIZE_LABELS }),
  // Named in the error text for a U2 behind a host (the code does not change it).
  dependency("C64 and Cartridge Settings", "Cartridge Preference", HOST_PRODUCTS, [{ file: "src/device.ts", text: "\"Cartridge Preference\"" }], { values: ["Auto", "External"] }),
  // SID mapping (SIDSOURCE playback, machine profile). The Ultimate II+L has none of these categories.
  dependency("SID Addressing", "Auto Address Mirroring", HOST_PRODUCTS, [{ file: SIDSOURCE, text: "\"Auto Address Mirroring\"" }], { values: ["Disabled"] }),
  dependency("SID Addressing", "UltiSID Range Split", HOST_PRODUCTS, [{ file: SIDSOURCE, text: "\"UltiSID Range Split\"" }], { values: ["Off", "1/4 (A7,A8)"] }),
  dependency("SID Addressing", "Ext DualSID Range Split", HOST_PRODUCTS, [{ file: SIDSOURCE, text: "\"Ext DualSID Range Split\"" }], { values: ["Off", "A5", "A6", "A7", "A8", "A9"] }),
  ...pair((n) => dependency("SID Addressing", `UltiSID ${n} Address`, HOST_PRODUCTS, [{ file: SIDSOURCE, text: `"UltiSID ${n} Address"` }, { file: SHARED, text: "UltiSID ${n} Address" }], { values: SID_ADDRESS_VALUES })),
  ...pair((n) => dependency("SID Addressing", `SID Socket ${n} Address`, HOST_PRODUCTS, [{ file: SIDSOURCE, text: `"SID Socket ${n} Address"` }, { file: SHARED, text: "SID Socket ${n} Address" }], { values: SID_ADDRESS_VALUES })),
  ...pair((n) => dependency("SID Sockets Configuration", `SID Socket ${n}`, HOST_PRODUCTS, [{ file: SIDSOURCE, text: "`SID Socket ${index - 1}`" }, { file: SHARED, text: "`SID Socket ${n}`" }], { values: ["Enabled", "Disabled"] })),
  ...pair((n) => dependency("SID Sockets Configuration", `SID Detected Socket ${n}`, HOST_PRODUCTS, [{ file: SIDSOURCE, text: "`SID Detected Socket ${index}`" }, { file: SHARED, text: "`SID Detected Socket ${n}`" }], { values: ["None", "6581", "8580"] })),
  ...pair((n) => dependency("Audio Mixer", `Vol Socket ${n}`, HOST_PRODUCTS, [{ file: SIDSOURCE, text: "`Vol Socket ${index}`" }], { values: ["OFF", " 0 dB"] })),
  ...pair((n) => dependency("Audio Mixer", `Pan UltiSID ${n}`, HOST_PRODUCTS, [{ file: SIDSOURCE, text: "`Pan ${DECODERS" }], { values: MIXER_PAN_VALUES })),
  ...pair((n) => dependency("Audio Mixer", `Pan Socket ${n}`, HOST_PRODUCTS, [{ file: SIDSOURCE, text: "`Pan ${DECODERS" }], { values: MIXER_PAN_VALUES })),
  // Read into the SIDSOURCE snapshot; the filter curve is named in the setup warning.
  dependency("UltiSID Configuration", undefined, HOST_PRODUCTS, [{ file: SIDSOURCE, text: "\"UltiSID Configuration\"" }]),
  // Video stream target and printer check.
  dependency("Data Streams", "Stream VIC to", HOST_PRODUCTS, [{ file: "src/c64Client.ts", text: "\"Stream VIC to\"" }]),
  dependency("Printer Settings", "IEC printer", ALL_PRODUCTS, [{ file: "src/tools/printer.ts", text: "\"IEC printer\"" }], { values: ["Enabled", "Disabled"] }),
  dependency("Printer Settings", "Bus ID", ALL_PRODUCTS, [{ file: "src/tools/printer.ts", text: "\"Bus ID\"" }]),
];

export const CONFIG_DEPENDENCY_CATEGORIES: readonly string[] = [...new Set(ULTIMATE_CONFIG_DEPENDENCIES.map((entry) => entry.category))];

/** Products that have a category according to the list; undefined when the list does not mention it. */
export function categoryProducts(category: string): readonly UltimateProduct[] | undefined {
  const entries = ULTIMATE_CONFIG_DEPENDENCIES.filter((entry) => entry.category.toLowerCase() === category.toLowerCase());
  return entries.length === 0 ? undefined : entries[0]!.products;
}

/** Products a REST backend of this facade type can be: the C64 Ultimate and the Ultimate 64 share one type. */
export function productsOfDeviceType(type: string): readonly UltimateProduct[] {
  return type === "u2" ? ["u2"] : HOST_PRODUCTS;
}

export const PRODUCT_NAMES: Record<UltimateProduct, string> = { u64: "Ultimate 64", c64u: "C64 Ultimate", u2: "Ultimate II+L" };

/** Error text for categories that a device lacks, naming what the list says about the product. */
export function missingCategoriesMessage(missing: readonly string[], deviceType: string, need: string): string {
  const products = productsOfDeviceType(deviceType);
  const known = missing.filter((category) => {
    const has = categoryProducts(category);
    return has !== undefined && !products.some((product) => has.includes(product));
  });
  const names = missing.map((category) => `"${category}"`).join(", ");
  if (known.length === missing.length) {
    return `${need} needs the configuration categories ${names}, which the ${products.map((p) => PRODUCT_NAMES[p]).join(" or ")} does not have. Use a C64 Ultimate or an Ultimate 64 for this.`;
  }
  return `${need} needs the configuration categories ${names}, which this device does not report.`;
}

/** Other names the firmware uses for a category (the code accepts either). */
export const CATEGORY_ALIASES: Readonly<Record<string, readonly string[]>> = { "U64 Specific Settings": ["C64U Specific Settings"] };

/** What a device reports: its category names and, per "<category>/<item>", the item's allowed values (null: the item is absent). */
export interface ObservedConfiguration {
  readonly categories: readonly string[];
  readonly items: Readonly<Record<string, { readonly values?: readonly string[] } | null | undefined>>;
}

/**
 * Differences between the list and what a device of `product` reports: a dependency that the list gives to the
 * product but the device lacks or offers without a value the code uses, and a category that the list denies to
 * the product but the device has. An empty result means the device matches the list.
 */
export function dependencyProblems(product: UltimateProduct, observed: ObservedConfiguration): string[] {
  const problems: string[] = [];
  for (const d of ULTIMATE_CONFIG_DEPENDENCIES) {
    const label = d.item === undefined ? d.category : `${d.category} / ${d.item}`;
    // The device may name the category by an alias; its items are then keyed by that name.
    const actual = [d.category, ...(CATEGORY_ALIASES[d.category] ?? [])].find((name) => observed.categories.includes(name));
    const item = d.item === undefined || actual === undefined ? undefined : observed.items[`${actual}/${d.item}`];
    if (!d.products.includes(product)) {
      const wanted = ULTIMATE_CONFIG_DEPENDENCIES.some((other) => other.category === d.category && other.products.includes(product));
      if (actual !== undefined && !wanted) problems.push(`${d.category} exists, the list says ${product} has none`);
      else if (item) problems.push(`${label} exists, the list says ${product} has none`);
      continue;
    }
    if (actual === undefined) { problems.push(`${d.category} is missing`); continue; }
    if (d.item === undefined) continue;
    if (!item) { problems.push(`${label} is missing`); continue; }
    for (const value of d.values ?? []) {
      if (!item.values?.includes(value)) problems.push(`${label}: allowed values ${JSON.stringify(item.values ?? null)} lack "${value}"`);
    }
    if (d.valuePattern && !item.values?.some((value) => d.valuePattern!.test(value))) problems.push(`${label}: no allowed value matches ${d.valuePattern}`);
  }
  return [...new Set(problems)];
}
