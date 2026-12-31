// geom.js: builds the solid pieces with the Manifold geometry engine (same engine that made the printed parts).
// The dovetail (tail, ribs, socket) is a line-by-line port of the print-confirmed Python model; only the height is a parameter.
import { K, plan, depthOf } from './plan.js';

export function makeGeo(wasm) {
  const { Manifold } = wasm;
  const live = new Set();
  const T = (m) => (live.add(m), m);
  const hull = (pts) => T(Manifold.hull(pts));
  const box = (a, b) => T(T(Manifold.cube([b[0] - a[0], b[1] - a[1], b[2] - a[2]])).translate(a));
  const union = (list) => (list.length === 1 ? list[0] : T(Manifold.union(list)));
  const sub = (a, b) => T(a.subtract(b));
  const and = (a, b) => T(a.intersect(b));
  const move = (m, v) => T(m.translate(v));
  const free = () => { for (const m of live) m.delete(); live.clear(); };

  // ---- the dovetail, in seam coordinates: d = into the next piece, u = along the seam, z = up ----
  function tail(H, { c = 0, sz = 0, depth = K.TD, d0 = -0.5, top = H, foot = -0.4 } = {}) {
    const L = [[0, 5 + c + foot], [0.4, 5 + c], [2 + sz, 5 + c], [5 + sz, 8 + c], [H + sz, 8 + c + (H - 5) * K.SLOPE]];
    if (top > H) L.push([top, L[4][1] + (top - H - sz) * K.SLOPE]);
    const ring = (z, w) => [d0, depth].flatMap((d) => [-1, 1].map((s) => [d, s * (w - (K.TD - d) * K.TA), z]));
    const parts = [];
    for (let i = 0; i + 1 < L.length; i++) parts.push(hull([...ring(...L[i]), ...ring(...L[i + 1])]));
    const r = union(parts);
    return top <= H ? T(r.trimByPlane([0, 0, -1], -H)) : r;
  }
  function ribs(H) {
    const wt = (z) => 8 + (z - 5) * K.SLOPE;
    const q = Math.hypot(1, K.TA), n = [-K.TA / q, 1 / q], t = [1 / q, K.TA / q];
    const z0 = Math.max(H - 15, 6.5);
    const levels = [[z0, 0], [z0 + 3, K.RIB], [H - 1.5, K.RIB], [H - 0.5, 0]];
    const out = [];
    for (const s of [-1, 1]) {
      const pts = [];
      for (const [z, h] of levels) {
        const b = [2, wt(z) - 2 * K.TA];
        const P = (kt, kn) => [b[0] + t[0] * kt + n[0] * kn, b[1] + t[1] * kt + n[1] * kn];
        for (const p of [P(0.9, -0.3), P(-0.9, -0.3), P(0.9, 0), P(-0.9, 0), P(0.15, h), P(-0.15, h)]) pts.push([p[0], s * p[1], z]);
      }
      out.push(hull(pts));
    }
    return union(out);
  }
  const maleTab = (H, withRibs = true) => (withRibs ? union([tail(H), ribs(H)]) : tail(H));
  function socket(H, c) {
    const s = tail(H, { c, sz: c - 0.05, depth: K.PB, d0: -1, top: H + 1, foot: 0.3 });
    const hw = 5 + c + 0.3 - K.TD * K.TA;
    return union([s, box([-1, -hw, -1], [K.PB, hw, 0.01])]);
  }
  // seam coordinates -> tray coordinates
  const place = (m, axis, s, u) => (axis === 'x' ? move(m, [s, u, 0]) : move(T(m.rotate([0, 0, 90])), [u, s, 0]));

  // ---- tray body ----
  function roundRect(x0, y0, x1, y1, r, z, n = 12) {
    r = Math.max(0.02, Math.min(r, (x1 - x0) / 2 - 0.01, (y1 - y0) / 2 - 0.01));
    const pts = [];
    for (const [cx, cy, a0] of [[x1 - r, y1 - r, 0], [x0 + r, y1 - r, 90], [x0 + r, y0 + r, 180], [x1 - r, y0 + r, 270]])
      for (let k = 0; k <= n; k++) { const a = ((a0 + (90 * k) / n) * Math.PI) / 180; pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a), z]); }
    return pts;
  }
  function outer(d) {
    const cb = 0.6, rt = Math.min(1.5, d.wall / 2), pts = [];
    const levels = [[0, cb], [cb, 0], [d.H - rt, 0]];
    for (let k = 1; k <= 8; k++) { const a = (Math.PI / 2) * (k / 8); levels.push([d.H - rt + rt * Math.sin(a), rt * (1 - Math.cos(a))]); }
    for (const [z, i] of levels) pts.push(...roundRect(i, i, d.W - i, d.D - i, d.cornerR - i, z));
    return hull(pts);
  }
  function pocket(d, it) {
    const depth = depthOf(d, it), zf = d.H - depth, zt = d.H + 1;
    if (it.type === 'round') return move(T(Manifold.cylinder(zt - zf, it.dia / 2, it.dia / 2, 96)), [it.x, it.y, zf]);
    const x0 = it.x, y0 = it.y, x1 = it.x + it.w, y1 = it.y + it.d;
    const v = hull([...roundRect(x0, y0, x1, y1, 2.5, zf), ...roundRect(x0, y0, x1, y1, 2.5, zt)]);
    const R = Math.min(9, it.d / 3, depth / 2);
    if (!d.scoop || R < 1.5) return v;
    const pts = [];
    for (const x of [x0 - 0.01, x1 + 0.01]) {
      for (const yc of [y0 + R, y1 - R]) for (let k = 0; k < 96; k++) { const a = (2 * Math.PI * k) / 96; pts.push([x, yc + R * Math.cos(a), zf + R + R * Math.sin(a)]); }
      for (const y of [y0, y1]) for (const z of [zf + R, zt + 1]) pts.push([x, y, z]);
    }
    return and(v, hull(pts));
  }
  // joint wall: a solid strip beside the seam; an end that stands free inside a bin is rounded
  function band(d, sm, a, b) {
    const r = 2.5, pts = [];
    const end = (u, dir, free) => {
      if (!free) return [[sm.lo, u], [sm.hi, u]];
      const o = [];
      for (const c of [sm.lo + r, sm.hi - r])
        for (let k = 0; k < 32; k++) { const an = (2 * Math.PI * k) / 32; o.push([c + r * Math.cos(an), u - dir * r + r * Math.sin(an)]); }
      return o;
    };
    const flat = [...end(a, -1, a > 1e-6), ...end(b, 1, b < sm.Lu - 1e-6)];
    for (const [dd, u] of flat) for (const z of [0, d.H]) pts.push(sm.axis === 'x' ? [dd, u, z] : [u, dd, z]);
    return hull(pts);
  }
  // the block a piece is cut out of; its seam faces get a small chamfer at the bed (elephant foot)
  function cell(d, p, pc) {
    const big = 20, ch = 0.4;
    const x0 = pc.i === 0 ? -big : pc.x0 + K.G, x1 = pc.i === p.nx - 1 ? d.W + big : pc.x1 - K.G;
    const y0 = pc.j === 0 ? -big : pc.y0 + K.G, y1 = pc.j === p.ny - 1 ? d.D + big : pc.y1 - K.G;
    const pts = [];
    for (const [z, i] of [[-ch, 2 * ch], [ch, 0], [d.H + 2, 0]]) for (const x of [x0 + i, x1 - i]) for (const y of [y0 + i, y1 - i]) pts.push([x, y, z]);
    return hull(pts);
  }

  // Builds every piece. opts.ribs=false leaves the crush ribs off (used by the checks). opts.keep returns live solids.
  function build(design, opts = {}) {
    const d = design, p = plan(d), H = d.H, withRibs = opts.ribs !== false;
    let tray = outer(d);
    const body = tray;
    const pockets = d.items.filter((it) => depthOf(d, it) > 0.2).map((it) => pocket(d, it));
    if (pockets.length) tray = sub(tray, union(pockets));
    const bands = [];
    for (const sm of p.seams) for (const [a, b] of sm.solids) bands.push(band(d, sm, a, b));
    if (bands.length) tray = union([tray, and(union(bands), body)]);

    const tab = maleTab(H, withRibs), sock = socket(H, d.fit);
    const out = [];
    for (const pc of p.pieces) {
      let m = and(tray, cell(d, p, pc));
      const cut = [], addl = [];
      for (const sm of p.seams) {
        const k = sm.axis === 'x' ? p.sx.indexOf(sm.s) : p.sy.indexOf(sm.s);
        const mine = sm.axis === 'x' ? pc.j : pc.i, pos = sm.axis === 'x' ? pc.i : pc.j;
        for (const t of sm.tabs) {
          if (t.row !== mine) continue;
          if (k === pos) addl.push(place(tab, sm.axis, sm.s, t.u));          // seam on my far side: my dovetails
          else if (k === pos - 1) cut.push(place(sock, sm.axis, sm.s, t.u)); // seam on my near side: my sockets
        }
      }
      if (cut.length) m = sub(m, union(cut));
      if (addl.length) m = union([m, ...addl]);
      const bb = m.boundingBox();
      const parts = m.decompose(); parts.forEach(T);
      const mesh = m.getMesh();
      out.push({
        name: pc.name, i: pc.i, j: pc.j,
        min: [...bb.min], max: [...bb.max],
        size: [bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2]],
        volume: m.volume(), bodies: parts.length, ok: m.status() === 'NoError',
        positions: new Float32Array(mesh.vertProperties), indices: new Uint32Array(mesh.triVerts), numProp: mesh.numProp,
        solid: opts.keep ? m : null,
      });
    }
    if (!opts.keep) free();
    return { pieces: out, plan: p };
  }

  return { build, free, tail, ribs, maleTab, socket, T, move, and, sub, union, box, Manifold };
}
