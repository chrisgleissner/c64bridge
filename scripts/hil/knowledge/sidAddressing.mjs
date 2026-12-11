// Model of the SID address decoders (public firmware source: software/u64/u64_config.cc, get_sid_addresses, fix_splits,
// auto_mirror) and the configuration labels, used by the multisid cases to predict what a measurement must show.
// Addresses are kept in units of 16 bytes, as the firmware does ($D400 is 0x40).
const hex = (n, w = 4) => n.toString(16).toUpperCase().padStart(w, '0');

/** The 49 labels of an address item: Unmapped, $D400-$D7E0 and $DE00-$DFE0 in steps of $20. */
export function addressLabels() {
  const out = ['Unmapped'];
  for (let a = 0xd400; a <= 0xd7e0; a += 0x20) out.push(`$${hex(a)}`);
  for (let a = 0xde00; a <= 0xdfe0; a += 0x20) out.push(`$${hex(a)}`);
  return out;
}

/** Address bits (A5-A9) that a split label removes, as address masks. */
export const EXT_SPLIT = { Off: 0, A5: 0x20, A6: 0x40, A7: 0x80, A8: 0x100, A9: 0x200 };
export const ULTISID_SPLIT = {
  Off: 0, '1/2 (A5)': 0x20, '1/2 (A6)': 0x40, '1/2 (A7)': 0x80, '1/2 (A8)': 0x100,
  '1/4 (A5,A6)': 0x60, '1/4 (A5,A8)': 0x120, '1/4 (A7,A8)': 0x180,
};

const parseAddress = (label) => (/^\$[0-9a-f]{4}$/i.test(label) ? parseInt(label.slice(1), 16) : null);

/**
 * Decoders from the settings of store `SID Addressing`: [{ name, base, mask, split }] in units of 16 bytes, after the
 * split bits have been removed from base and mask, and after Auto Address Mirroring has made agreeing bits "don't care".
 * Decoder order: Socket 1, Socket 2, UltiSID 1, UltiSID 2 (the firmware's order). An `Unmapped` decoder is left out.
 */
export function decoders(settings) {
  const ext = EXT_SPLIT[settings['Ext DualSID Range Split']], ulti = ULTISID_SPLIT[settings['UltiSID Range Split']];
  if (ext === undefined || ulti === undefined) throw new Error(`unknown split in ${JSON.stringify(settings)}`);
  const list = [
    ['Socket 1', settings['SID Socket 1 Address'], ext], ['Socket 2', settings['SID Socket 2 Address'], ext],
    ['UltiSID 1', settings['UltiSID 1 Address'], ulti], ['UltiSID 2', settings['UltiSID 2 Address'], ulti],
  ].flatMap(([name, label, split]) => {
    const a = parseAddress(label);
    return a === null ? [] : [{ name, base: ((a >> 4) & 0xff) & ~(split >> 4), mask: 0xfe & ~(split >> 4), split: split >> 4 }];
  });
  if (settings['Auto Address Mirroring'] === 'Enabled') {
    for (let bit = 1; bit <= 5; bit++) {            // A5 to A9 are bits 1 to 5 of the 16-byte unit
      const inRange = list.filter((d) => d.base >= 0x40 && d.base < 0x80);
      if (!inRange.length) continue;
      const key = (d) => (((d.base >> bit) & 1) << 1) | ((d.mask >> bit) & 1);
      if (inRange.every((d) => key(d) === key(inRange[0]))) for (const d of inRange) { d.mask &= ~(1 << bit); d.base &= ~(1 << bit); }
    }
  }
  return list;
}

/** The decoders that answer address `a`, as { name, part } where part is the value of the split bits in the address. */
export function hits(list, a) {
  const unit = (a >> 4) & 0xff;
  return list.filter((d) => (unit & d.mask) === (d.base & d.mask)).map((d) => ({ name: d.name, part: unit & d.split }));
}

/**
 * The windows at which an ENV3 read shows each decoder part: for each decoder, the base address with every combination of
 * its split bits. Returns [{ name, part, address }] (address in bytes), before mirroring (use settings with mirroring Disabled).
 */
export function windows(settings) {
  const off = { ...settings, 'Auto Address Mirroring': 'Disabled' };
  const out = [];
  for (const d of decoders(off)) {
    const bits = [0, 1, 2, 3, 4, 5].filter((b) => d.split & (1 << b));
    for (let n = 0; n < 1 << bits.length; n++) {
      const part = bits.reduce((p, b, i) => p | ((n >> i) & 1 ? 1 << b : 0), 0);
      out.push({ name: d.name, part, address: 0xd000 + (((d.base | part) & 0xff) << 4) });
    }
  }
  return out;
}

/** Listed addresses (unique, in order) that a write at `a` reaches: windows whose decoder part is hit by `a`. */
export function reached(settings, listed, a) {
  const hit = hits(decoders(settings), a);
  const all = windows(settings);
  return listed.map((w) => all.filter((x) => x.address === w).some((x) => hit.some((h) => h.name === x.name && h.part === x.part)));
}

/**
 * Intended windows (the owners of a map) that another decoder part than the owner also answers: [{ address, owner, hits }].
 * `owners` are windows() of the intended map (the settings with Ext DualSID Range Split Off); `settings` are the settings in force.
 */
export function collisions(settings, owners) {
  const list = decoders({ ...settings, 'Auto Address Mirroring': 'Disabled' });
  return owners.flatMap((o) => {
    const h = hits(list, o.address);
    const own = h.length === 1 && h[0].name === o.name && h[0].part === o.part;
    return own ? [] : [{ address: o.address, owner: o.name, hits: h.map((x) => `${x.name}/${x.part}`) }];
  });
}
