// The body of an SVG icon as flat painted outlines: transforms, <use>, circles, arcs and gradients are resolved, a gradient
// becomes its mean colour. Used by build.mjs only; the input is data and nothing of it is executed.
const NUM = /[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi;
const ARGS = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
const mul = (a, b) => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
function matrix(t) {
  let m = [1, 0, 0, 1, 0, 0];
  for (const [, n, a] of (t ?? "").matchAll(/(\w+)\s*\(([^)]*)\)/g)) {
    const v = (a.match(NUM) ?? []).map(Number);
    const r = (v[0] ?? 0) * Math.PI / 180;
    const k = n === "matrix" ? v : n === "translate" ? [1, 0, 0, 1, v[0], v[1] ?? 0] : n === "scale" ? [v[0], 0, 0, v[1] ?? v[0], 0, 0] : n === "rotate" ? (() => {
      const c = Math.cos(r), s = Math.sin(r), [, x = 0, y = 0] = v;
      return [c, s, -s, c, x - c * x + s * y, y - s * x - c * y];
    })() : n === "skewX" ? [1, 0, Math.tan(r), 1, 0, 0] : n === "skewY" ? [1, Math.tan(r), 0, 1, 0, 0] : [1, 0, 0, 1, 0, 0];
    m = mul(m, k);
  }
  return m;
}
export function parsePath(d) {
  const out = [];
  let i = 0, cmd = "", x = 0, y = 0, sx = 0, sy = 0, pc = null, pq = null;
  const s = d;
  const sep = () => {
    while (i < s.length && /[\s,]/.test(s[i]))
      i++;
  };
  const num = () => {
    sep();
    const m = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/i.exec(s.slice(i, i + 32));
    if (!m)
      throw Error("num " + s.slice(i, i + 10));
    i += m[0].length;
    return +m[0];
  };
  const flag = () => {
    sep();
    return +s[i++];
  };
  while (true) {
    sep();
    if (i >= s.length)
      break;
    if (/[a-z]/i.test(s[i]))
      cmd = s[i++];
    else if (cmd === "M")
      cmd = "L";
    else if (cmd === "m")
      cmd = "l";
    const U = cmd.toUpperCase(), r = cmd !== U;
    const bx = r ? x : 0, by = r ? y : 0;
    let c = null, q = null;
    if (U === "Z") {
      out.push(["Z"]);
      x = sx;
      y = sy;
    } else if (U === "M") {
      x = bx + num();
      y = by + num();
      sx = x;
      sy = y;
      out.push(["M", x, y]);
    } else if (U === "L") {
      x = bx + num();
      y = by + num();
      out.push(["L", x, y]);
    } else if (U === "H") {
      x = bx + num();
      out.push(["L", x, y]);
    } else if (U === "V") {
      y = by + num();
      out.push(["L", x, y]);
    } else if (U === "C" || U === "S") {
      let x1, y1;
      if (U === "C") {
        x1 = bx + num();
        y1 = by + num();
      } else {
        x1 = pc ? 2 * x - pc[0] : x;
        y1 = pc ? 2 * y - pc[1] : y;
      }
      const x2 = bx + num(), y2 = by + num();
      x = bx + num();
      y = by + num();
      out.push(["C", x1, y1, x2, y2, x, y]);
      c = [x2, y2];
    } else if (U === "Q" || U === "T") {
      let x1, y1;
      if (U === "Q") {
        x1 = bx + num();
        y1 = by + num();
      } else {
        x1 = pq ? 2 * x - pq[0] : x;
        y1 = pq ? 2 * y - pq[1] : y;
      }
      const ox = x, oy = y;
      x = bx + num();
      y = by + num();
      out.push(["C", ox + 2 / 3 * (x1 - ox), oy + 2 / 3 * (y1 - oy), x + 2 / 3 * (x1 - x), y + 2 / 3 * (y1 - y), x, y]);
      q = [x1, y1];
    } else if (U === "A") {
      let rx = Math.abs(num()), ry = Math.abs(num());
      const ph = num() * Math.PI / 180, la = flag(), sw = flag();
      const X = bx + num(), Y = by + num();
      out.push(...arc(x, y, rx, ry, ph, la, sw, X, Y));
      x = X;
      y = Y;
    }
    pc = c;
    pq = q;
  }
  return out;
}
function arc(x0, y0, rx, ry, ph, la, sw, x, y) {
  if (!rx || !ry)
    return [["L", x, y]];
  if (x0 === x && y0 === y)
    return [];
  const c = Math.cos(ph), s = Math.sin(ph), dx = (x0 - x) / 2, dy = (y0 - y) / 2, a = c * dx + s * dy, b = -s * dx + c * dy;
  const l = a * a / rx / rx + b * b / ry / ry;
  if (l > 1) {
    rx *= Math.sqrt(l);
    ry *= Math.sqrt(l);
  }
  const k = (la === sw ? -1 : 1) * Math.sqrt(Math.max(0, (rx * rx * ry * ry - rx * rx * b * b - ry * ry * a * a) / (rx * rx * b * b + ry * ry * a * a)));
  const cx = k * rx * b / ry, cy = -k * ry * a / rx, ox = c * cx - s * cy + (x0 + x) / 2, oy = s * cx + c * cy + (y0 + y) / 2;
  const t0 = Math.atan2((b - cy) / ry, (a - cx) / rx);
  let dt = Math.atan2((-b - cy) / ry, (-a - cx) / rx) - t0;
  if (sw && dt < 0)
    dt += 2 * Math.PI;
  if (!sw && dt > 0)
    dt -= 2 * Math.PI;
  const n = Math.ceil(Math.abs(dt) / (Math.PI / 2) - 0.000000001), h = dt / n, q = 4 / 3 * Math.tan(h / 4), out = [];
  const P = (u, v) => [ox + c * rx * u - s * ry * v, oy + s * rx * u + c * ry * v];
  for (let i = 0;i < n; i++) {
    const t = t0 + i * h, e = t + h;
    out.push(["C", ...P(Math.cos(t) - q * Math.sin(t), Math.sin(t) + q * Math.cos(t)), ...P(Math.cos(e) + q * Math.sin(e), Math.sin(e) - q * Math.cos(e)), ...P(Math.cos(e), Math.sin(e))]);
  }
  const z = out[out.length - 1];
  z[5] = x;
  z[6] = y;
  return out;
}
const NAMES = { white: "#ffffff", black: "#000000", red: "#ff0000" };
function rgb(t) {
  t = (t ?? "").trim().toLowerCase();
  t = NAMES[t] ?? t;
  let m = /^#([0-9a-f]{3})$/.exec(t);
  if (m)
    return [...m[1]].map((c) => parseInt(c + c, 16));
  m = /^#([0-9a-f]{6})/.exec(t);
  if (m)
    return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
  return;
}
function tree(body) {
  const root = { n: "g", a: {}, c: [] }, st = [root], ids = {};
  for (const m of body.matchAll(/<(\/)?([\w:]+)((?:\s+[\w:-]+="[^"]*")*)\s*(\/)?>/g)) {
    if (m[1]) {
      st.pop();
      continue;
    }
    const a = {};
    for (const x of m[3].matchAll(/([\w:-]+)="([^"]*)"/g))
      a[x[1]] = x[2];
    for (const s of (a.style ?? "").split(";")) {
      const [k, v] = s.split(":");
      if (v)
        a[k.trim()] = v.trim();
    }
    const e = { n: m[2], a, c: [] };
    if (a.id)
      ids[a.id] = e;
    st[st.length - 1].c.push(e);
    if (!m[4])
      st.push(e);
  }
  return { root, ids };
}
export function flatten(body) {
  const { root, ids } = tree(body);
  const out = [];
  const paint = (v, ids) => {
    if (!v || v === "none")
      return v === "none" ? null : [0, 0, 0];
    if (v === "currentColor")
      return "ink";
    const u = /url\(#([^)]+)\)/.exec(v);
    if (u) {
      let g = ids[u[1]], hops = 0;
      while (g && !g.c.some((s) => s.n === "stop") && hops++ < 5)
        g = ids[(g.a.href ?? g.a["xlink:href"] ?? "").slice(1)];
      if (!g)
        return null;
      const st = g.c.filter((s) => s.n === "stop").map((s) => ({ o: parseFloat(s.a.offset ?? "0") * (/%/.test(s.a.offset ?? "") ? 0.01 : 1), c: rgb(s.a["stop-color"]) ?? [0, 0, 0], p: +(s.a["stop-opacity"] ?? 1) }));
      let w = 0, a = 0, c = [0, 0, 0];
      st.forEach((s, i) => {
        const lo = i ? (st[i - 1].o + s.o) / 2 : 0, hi = i < st.length - 1 ? (s.o + st[i + 1].o) / 2 : 1, k = Math.max(0.001, hi - lo);
        w += k;
        a += k * s.p;
        for (let j = 0;j < 3; j++)
          c[j] += k * s.p * s.c[j];
      });
      if (a / w < 0.5)
        return null;
      return c.map((v) => v / a);
    }
    return rgb(v) ?? [0, 0, 0];
  };
  const walk = (e, m, inh) => {
    if (["defs", "clipPath", "linearGradient", "radialGradient", "filter", "mask", "symbol"].includes(e.n) && !inh.sym)
      return;
    const a = { ...inh.a };
    for (const k of ["fill", "stroke", "stroke-width", "fill-rule", "clip-rule"])
      if (e.a[k] !== undefined)
        a[k] = e.a[k];
    const op = inh.op * +(e.a.opacity ?? 1);
    if (op < 0.45)
      return;
    const part = e.a["data-part"] ?? inh.part;
    const t = mul(m, matrix(e.a.transform));
    const shape = (d) => {
      const fo = op * +(e.a["fill-opacity"] ?? 1);
      const f = fo < 0.45 ? null : paint(a.fill, ids);
      const map = (c) => {
        const r = [c[0]];
        for (let i = 1;i < c.length; i += 2)
          r.push(t[0] * c[i] + t[2] * c[i + 1] + t[4], t[1] * c[i] + t[3] * c[i + 1] + t[5]);
        return r;
      };
      const D = d.map(map);
      if (f)
        out.push({ fill: f, evenodd: a["fill-rule"] === "evenodd", d: D, ...(part ? { part } : {}) });
      const s = a.stroke && a.stroke !== "none" ? paint(a.stroke, ids) : null;
      if (s)
        out.push({ fill: s, stroke: +(a["stroke-width"] ?? 1) * Math.sqrt(Math.abs(t[0] * t[3] - t[1] * t[2])), d: D });
    };
    const n = (k) => +(e.a[k] ?? 0);
    if (e.n === "path")
      shape(parsePath(e.a.d ?? ""));
    else if (e.n === "circle" || e.n === "ellipse") {
      const rx = e.n === "circle" ? n("r") : n("rx"), ry = e.n === "circle" ? n("r") : n("ry"), x = n("cx"), y = n("cy");
      shape([["M", x + rx, y], ...arc(x + rx, y, rx, ry, 0, 0, 1, x - rx, y), ...arc(x - rx, y, rx, ry, 0, 0, 1, x + rx, y), ["Z"]]);
    } else if (e.n === "rect") {
      const x = n("x"), y = n("y"), w = n("width"), h = n("height");
      shape([["M", x, y], ["L", x + w, y], ["L", x + w, y + h], ["L", x, y + h], ["Z"]]);
    } else if (e.n === "use") {
      const r = ids[(e.a.href ?? e.a["xlink:href"] ?? "").slice(1)];
      if (r)
        walk(r, mul(t, [1, 0, 0, 1, n("x"), n("y")]), { a, op, sym: true });
    } else
      for (const c of e.c)
        walk(c, t, { a, op, part });
  };
  walk(root, [1, 0, 0, 1, 0, 0], { a: {}, op: 1 });
  return out;
}
export function grid(shapes, size = 255) {
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (const s of shapes) {
    let px = 0, py = 0;
    const see = (x, y) => {
      const w = (s.stroke ?? 0) / 2;
      x0 = Math.min(x0, x - w);
      x1 = Math.max(x1, x + w);
      y0 = Math.min(y0, y - w);
      y1 = Math.max(y1, y + w);
    };
    for (const c of s.d) {
      if (c[0] === "C") {
        for (let t = 0.125;t <= 1; t += 0.125) {
          const u = 1 - t;
          see(u * u * u * px + 3 * u * u * t * c[1] + 3 * u * t * t * c[3] + t * t * t * c[5], u * u * u * py + 3 * u * u * t * c[2] + 3 * u * t * t * c[4] + t * t * t * c[6]);
        }
      } else if (c[0] !== "Z")
        see(c[1], c[2]);
      if (c[0] !== "Z") {
        px = c[c.length - 2];
        py = c[c.length - 1];
      }
    }
  }
  const k = size / Math.max(x1 - x0, y1 - y0);
  const q = (v, o) => Math.max(-127, Math.min(383, Math.round((v - o) * k)));
  return { w: Math.round((x1 - x0) * k), h: Math.round((y1 - y0) * k), x0, y0, k, shapes: shapes.map((s) => ({ ...s, stroke: s.stroke && Math.max(1, Math.round(s.stroke * k)), d: s.d.map((c) => {
    const r = [c[0]];
    for (let i = 1;i < c.length; i += 2)
      r.push(q(c[i], x0), q(c[i + 1], y0));
    return r;
  }) })) };
}
