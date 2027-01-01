// Fewer curves for the same outline: every run between two corners is fitted again with cubic curves (Schneider's method)
// within a tolerance, and the result is rounded to a small grid. Shapes below `tiny` are left out.
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]], add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k], dot = (a, b) => a[0] * b[0] + a[1] * b[1], len = (a) => Math.hypot(a[0], a[1]), unit = (a) => {
  const l = len(a) || 1;
  return [a[0] / l, a[1] / l];
};
const at = (b, t) => {
  const u = 1 - t;
  return [0, 1].map((i) => u * u * u * b[0][i] + 3 * u * u * t * b[1][i] + 3 * u * t * t * b[2][i] + t * t * t * b[3][i]);
};
function fit(p, t1, t2, tol, out, depth = 0) {
  const n = p.length;
  if (n < 2)
    return;
  const a = p[0], z = p[n - 1];
  if (n === 2 || p.every((q) => {
    const L = len(sub(z, a));
    return Math.abs((z[0] - a[0]) * (q[1] - a[1]) - (z[1] - a[1]) * (q[0] - a[0])) / L < tol * 0.6 && dot(sub(q, a), sub(z, a)) >= -0.000001 && dot(sub(q, z), sub(a, z)) >= -0.000001;
  })) {
    out.push(["L", ...z]);
    return;
  }
  let u = [0];
  for (let i = 1;i < n; i++)
    u.push(u[i - 1] + len(sub(p[i], p[i - 1])));
  const T = u[n - 1];
  u = u.map((v) => v / T);
  let bez, worst, wi;
  for (let it = 0;it < 5; it++) {
    let c00 = 0, c01 = 0, c11 = 0, x0 = 0, x1 = 0;
    for (let i = 0;i < n; i++) {
      const t = u[i], v = 1 - t, b1 = 3 * v * v * t, b2 = 3 * v * t * t, b0 = v * v * v + b1, b3 = t * t * t + b2, A = [t1[0] * b1, t1[1] * b1], B = [t2[0] * b2, t2[1] * b2];
      c00 += dot(A, A);
      c01 += dot(A, B);
      c11 += dot(B, B);
      const r = sub(p[i], [a[0] * b0 + z[0] * b3, a[1] * b0 + z[1] * b3]);
      x0 += dot(A, r);
      x1 += dot(B, r);
    }
    const det = c00 * c11 - c01 * c01;
    let l = det ? (x0 * c11 - x1 * c01) / det : 0, r = det ? (c00 * x1 - c01 * x0) / det : 0;
    const L = len(sub(z, a));
    if (!(l > 0.001 * L && r > 0.001 * L && l < 3 * T && r < 3 * T))
      l = r = L / 3;
    bez = [a, add(a, t1, l), add(z, t2, r), z];
    worst = 0;
    wi = n >> 1;
    for (let i = 1;i < n - 1; i++) {
      const d = len(sub(at(bez, u[i]), p[i]));
      if (d > worst) {
        worst = d;
        wi = i;
      }
    }
    if (worst <= tol)
      break;
    u = u.map((t, i) => {
      if (!i || i === n - 1)
        return t;
      const q = at(bez, t), d1 = [0, 1].map((k) => 3 * ((1 - t) ** 2 * (bez[1][k] - bez[0][k]) + 2 * (1 - t) * t * (bez[2][k] - bez[1][k]) + t * t * (bez[3][k] - bez[2][k]))), d2 = [0, 1].map((k) => 6 * ((1 - t) * (bez[2][k] - 2 * bez[1][k] + bez[0][k]) + t * (bez[3][k] - 2 * bez[2][k] + bez[1][k]))), e = sub(q, p[i]), den = dot(d1, d1) + dot(e, d2);
      return den ? Math.min(1, Math.max(0, t - dot(e, d1) / den)) : t;
    });
  }
  // The packer keeps every point on the grid, so a run whose control points would leave it is divided.
  const outside = n > 4 && [bez[1], bez[2]].some((c) => [0, 1].some((k) => c[k] < -tol || c[k] > extent[k] + tol));
  if (outside) wi = n >> 1;
  if (worst <= tol && !outside) {
    out.push(["C", ...bez[1], ...bez[2], ...z]);
    return;
  }
  const m = unit(sub(p[Math.max(0, wi - 1)], p[Math.min(n - 1, wi + 1)]));
  fit(p.slice(0, wi + 1), t1, m, tol, out, depth + 1);
  fit(p.slice(wi), [-m[0], -m[1]], t2, tol, out, depth + 1);
}
/** The size of the picture that is fitted. */
let extent = [255, 255];

export function simplify(g, size = 255, tol = 1, tiny = 6) {
  extent = [g.w, g.h];
  const k = size / 255, shapes = [];
  for (const s of g.shapes) {
    const subs = [];
    let cur = null, px = 0, py = 0;
    for (const c of s.d) {
      if (c[0] === "M") {
        cur = { p: [[c[1], c[2]]], closed: false };
        subs.push(cur);
      } else if (c[0] === "Z") {
        if (cur)
          cur.closed = true;
        continue;
      } else if (c[0] === "L")
        cur.p.push([c[1], c[2]]);
      else {
        const b = [[px, py], [c[1], c[2]], [c[3], c[4]], [c[5], c[6]]], L = len(sub(b[1], b[0])) + len(sub(b[2], b[1])) + len(sub(b[3], b[2])), n = Math.max(2, Math.min(24, Math.ceil(L / 5)));
        for (let i = 1;i <= n; i++)
          cur.p.push(at(b, i / n));
      }
      px = c[c.length - 2];
      py = c[c.length - 1];
    }
    const d = [];
    for (const { p: raw } of subs) {
      const p = raw.filter((q, i) => !i || len(sub(q, raw[i - 1])) > 0.4);
      if (p.length > 2 && len(sub(p[0], p[p.length - 1])) < 0.8)
        p.pop();
      if (p.length < 3 && !s.stroke)
        continue;
      const xs = p.map((q) => q[0]), ys = p.map((q) => q[1]);
      if (Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) < tiny)
        continue;
      const n = p.length, closed = !s.stroke, corner = (i) => {
        if (!closed && (i === 0 || i === n - 1))
          return true;
        const a = unit(sub(p[i], p[(i + n - 1) % n])), b = unit(sub(p[(i + 1) % n], p[i]));
        return dot(a, b) < 0.82;
      };
      let cs = [];
      for (let i = 0;i < n; i++)
        if (corner(i))
          cs.push(i);
      const smoothLoop = !cs.length;
      if (smoothLoop)
        cs = [0, n >> 1];
      else if (closed && cs.length === 1)
        cs = [cs[0], (cs[0] + (n >> 1)) % n].sort((a, b) => a - b);
      const first = cs[0];
      const out = [];
      const runs = closed ? cs.map((c, i) => [c, i + 1 < cs.length ? cs[i + 1] : cs[0] + n]) : cs.slice(0, -1).map((c, i) => [c, cs[i + 1]]);
      for (const [a, b] of runs) {
        const q = [];
        for (let i = a;i <= b; i++)
          q.push(p[i % n]);
        if (q.length < 2)
          continue;
        const tan = (i) => closed && !corner(i % n) ? unit(sub(p[(i + 1) % n], p[(i + n - 1) % n])) : null;
        const ta = tan(a), tb = tan(b);
        fit(q, ta ?? unit(sub(q[1], q[0])), tb ? [-tb[0], -tb[1]] : unit(sub(q[q.length - 2], q[q.length - 1])), tol, out);
      }
      const r = (v) => Math.round(v * k);
      let X = r(p[first][0]), Y = r(p[first][1]);
      d.push(["M", X, Y]);
      const e = [];
      for (const c of out) {
        const v = [c[0], ...c.slice(1).map(r)];
        const x = v[v.length - 2], y = v[v.length - 1];
        if (x === X && y === Y && c[0] === "L")
          continue;
        e.push(v);
        X = x;
        Y = y;
      }
      if (closed) {
        const z = e[e.length - 1];
        if (z?.[0] === "L")
          e.pop();
      }
      d.push(...e);
      if (closed)
        d.push(["Z"]);
    }
    if (d.length > 1)
      shapes.push({ ...s, stroke: s.stroke && Math.max(1, Math.round(s.stroke * k)), d });
  }
  return { w: Math.round(g.w * k), h: Math.round(g.h * k), shapes };
}
