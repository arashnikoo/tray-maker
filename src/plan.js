// plan.js: layout rules only, no geometry engine.
// Decides where the tray is cut into pieces, where the joint walls stand and where each dovetail goes.
// Coordinates: x across the tray (0..W), y front to back (0..D), z up. All sizes in mm.

// Joint dimensions. These are the ones of the print-confirmed dovetail (tight fit): do not change casually.
export const K = {
  G: 0.05,    // each piece is cut back this much from the seam (0.1 mm gap between pieces)
  WM: 3.0,    // wall on the dovetail (male) side of a seam
  WF: 8.2,    // wall on the socket (female) side of a seam
  TD: 4.0,    // how far a dovetail reaches into the next piece
  PB: 4.3,    // socket depth
  TA: 0.55,   // flank slope of the dovetail in plan
  RIB: 0.30,  // crush-rib height
  SLOPE: 1.2 / 35, // how much the dovetail widens per mm of height (wedge)
  DIV: 1.6,   // default divider between compartments
  EDGE: 6.0,  // socket edge to the outside face of the tray
  CORNER: 8.8,// socket edge to a crossing seam
  POST: 4.0,  // socket edge to the free end of a joint post
  MIN_OPEN: 15, // an opening narrower than this across a seam is closed
  BEYOND: 4,  // a bin must pass this far beyond both sides of a joint wall to count as "cut through"
  MIN_CELL: 40, // smallest piece width
};

export const wTop = (H) => 8 + (H - 5) * K.SLOPE; // dovetail half-width at its top, at the tip

export function defaults() {
  return {
    W: 250, D: 170, H: 40,
    bedX: 220, bedY: 220, bedZ: 220, // the printer's largest print: width, depth, height
    wall: 3, floor: 2, fit: 0.08, cornerR: 4, scoop: true,
    seamsX: null, seamsY: null, // null = automatic
    items: [],           // {id,type:'rect',x,y,w,d,depth?} or {id,type:'round',x,y,dia,depth?} (x,y = centre)
  };
}

const r1 = (v) => Math.round(v * 10) / 10;

// The printer's print size. Older designs had one number for all three (maxPiece).
export function bedOf(d) {
  const m = d.maxPiece ?? 220;
  return { x: d.bedX ?? m, y: d.bedY ?? m, z: d.bedZ ?? m };
}

// The largest piece allowed across the tray's width (lx) and along its length (ly).
// A piece may lie on the bed as drawn or turned a quarter turn; use whichever way needs fewer pieces.
export function limitsOf(d) {
  const bed = bedOf(d);
  const count = (lx, ly) => (autoSeams(d.W, lx).length + 1) * (autoSeams(d.D, ly).length + 1);
  const turned = count(bed.y, bed.x) < count(bed.x, bed.y);
  return { lx: turned ? bed.y : bed.x, ly: turned ? bed.x : bed.y, turned, bed };
}

export function autoSeams(L, maxPiece) {
  if (L <= maxPiece + 1e-6) return []; // fits in one piece: no joint
  // a cut piece is TD longer than its share (its dovetails stick out), so leave room for them
  const cell = Math.max(K.MIN_CELL, maxPiece - K.TD);
  const n = Math.max(2, Math.ceil((L - 1e-6) / cell));
  const out = [];
  for (let k = 1; k < n; k++) out.push(r1((L * k) / n));
  return out;
}

export function seamsOf(design) {
  const fix = (list, L) => {
    const s = [...list].sort((a, b) => a - b).filter((v) => v > K.MIN_CELL - 1e-6 && v < L - K.MIN_CELL + 1e-6);
    return s.filter((v, i) => i === 0 || v - s[i - 1] >= K.MIN_CELL - 1e-6);
  };
  const { lx, ly } = limitsOf(design);
  return {
    sx: fix(design.seamsX ?? autoSeams(design.W, lx), design.W),
    sy: fix(design.seamsY ?? autoSeams(design.D, ly), design.D),
  };
}

function mergeIntervals(list) {
  const s = list.filter(([a, b]) => b > a).sort((p, q) => p[0] - q[0]);
  const out = [];
  for (const [a, b] of s) {
    if (out.length && a <= out[out.length - 1][1] + 1e-9) out[out.length - 1][1] = Math.max(out[out.length - 1][1], b);
    else out.push([a, b]);
  }
  return out;
}

// One seam. axis 'x' = the cut line x = s (it runs along y); axis 'y' = the cut line y = s.
// u is the coordinate along the seam. cross = positions of the seams that cross this one.
function seamPlan(design, axis, s, cross) {
  const Lu = axis === 'x' ? design.D : design.W;
  const wt = wTop(design.H);
  const lo = s - K.WM, hi = s + K.WF;
  const warnings = [];
  const opens = [], crossing = [];
  for (const it of design.items) {
    if (it.type === 'rect') {
      const a = axis === 'x' ? it.x : it.y, w = axis === 'x' ? it.w : it.d;
      const u0 = axis === 'x' ? it.y : it.x, ul = axis === 'x' ? it.d : it.w;
      if (a < lo - K.BEYOND && a + w > hi + K.BEYOND) { opens.push([u0, u0 + ul]); crossing.push({ id: it.id, u0, u1: u0 + ul }); }
    } else {
      const c = axis === 'x' ? it.x : it.y, r = it.dia / 2;
      if (c + r > lo && c - r < hi) warnings.push({ kind: 'round-cut', id: it.id });
    }
  }
  // solid stretches = everything that is not an opening; each must be long enough to hold one dovetail
  const need = 2 * (wt + K.POST), needEdge = wt + K.EDGE + wt + K.POST;
  let solids = [];
  let p = 0;
  for (const [a, b] of mergeIntervals(opens)) { solids.push([p, a]); p = b; }
  solids.push([p, Lu]);
  solids = solids.map(([a, b]) => {
    if (a <= 1e-9) return [0, Math.max(b, Math.min(Lu, needEdge))];
    if (b >= Lu - 1e-9) return [Math.min(a, Math.max(0, Lu - needEdge)), Lu];
    if (b - a >= need) return [a, b];
    const m = (a + b) / 2; return [m - need / 2, m + need / 2];
  });
  solids = mergeIntervals(solids);
  for (let i = solids.length - 1; i > 0; i--) { // close openings that became too narrow
    if (solids[i][0] - solids[i - 1][1] < K.MIN_OPEN) { solids[i - 1][1] = solids[i][1]; solids.splice(i, 1); }
  }
  for (const c of crossing) { // a crossing bin with no opening left has been divided by the joint wall
    let covered = 0;
    for (const [sa, sb] of solids) covered += Math.max(0, Math.min(sb, c.u1) - Math.max(sa, c.u0));
    const open = covered < c.u1 - c.u0 - 1e-6;
    if (!open) warnings.push({ kind: 'divided', id: c.id });
  }
  // dovetails, row by row (a row = the stretch between two crossing seams)
  const bounds = [0, ...cross, Lu];
  const pitch = 2 * wt + 11.6;
  const tabs = [];
  const perRow = [];
  for (let r = 0; r + 1 < bounds.length; r++) {
    const B0 = bounds[r], B1 = bounds[r + 1];
    let count = 0;
    for (const [a, b] of solids) {
      const a1 = Math.max(a, B0), b1 = Math.min(b, B1);
      if (b1 - a1 <= 0) continue;
      const ma = a1 <= B0 + 1e-9 ? (r === 0 ? K.EDGE : K.CORNER) : K.POST;
      const mb = b1 >= B1 - 1e-9 ? (r + 2 === bounds.length ? K.EDGE : K.CORNER) : K.POST;
      const u0 = a1 + ma + wt, u1 = b1 - mb - wt;
      if (u1 < u0 - 1e-6) continue;
      const n = Math.floor((u1 - u0) / pitch + 1e-9) + 1;
      for (let k = 0; k < n; k++) { tabs.push({ u: n === 1 ? (u0 + u1) / 2 : u0 + ((u1 - u0) * k) / (n - 1), row: r }); count++; }
    }
    perRow.push(count);
  }
  return { axis, s, lo, hi, Lu, solids, tabs, perRow, warnings };
}

const colName = (i) => String.fromCharCode(65 + (i % 26)) + (i >= 26 ? Math.floor(i / 26) : '');
export const pieceName = (i, j) => colName(i) + (j + 1);

// The whole plan: seams, joint walls, dovetail positions, pieces, free regions, warnings.
export function plan(design) {
  const { sx, sy } = seamsOf(design);
  const seams = [
    ...sx.map((s) => seamPlan(design, 'x', s, sy)),
    ...sy.map((s) => seamPlan(design, 'y', s, sx)),
  ];
  const bx = [0, ...sx, design.W], by = [0, ...sy, design.D];
  const nx = bx.length - 1, ny = by.length - 1;
  const pieces = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    pieces.push({
      i, j, name: pieceName(i, j), x0: bx[i], x1: bx[i + 1], y0: by[j], y1: by[j + 1],
      sizeX: bx[i + 1] - bx[i] + (i < nx - 1 ? K.TD : 0), sizeY: by[j + 1] - by[j] + (j < ny - 1 ? K.TD : 0),
    });
  }
  // regions that are free for compartments: between the outside walls and the joint walls
  const xr = [], yr = [];
  for (let i = 0; i < nx; i++) xr.push([i === 0 ? design.wall : sx[i - 1] + K.WF, i === nx - 1 ? design.W - design.wall : sx[i] - K.WM]);
  for (let j = 0; j < ny; j++) yr.push([j === 0 ? design.wall : sy[j - 1] + K.WF, j === ny - 1 ? design.D - design.wall : sy[j] - K.WM]);

  const warnings = [];
  const seen = new Set();
  for (const sm of seams) {
    for (const w of sm.warnings) {
      if (seen.has(w.id)) continue;
      seen.add(w.id);
      warnings.push({ level: 'warn', id: w.id, text: w.kind === 'divided'
        ? 'A bin that crosses a joint is too narrow to stay open there, so the joint wall divides it. Make the bin wider along the joint, or move the joint.'
        : 'A round hole is cut by a joint wall. Move the hole or the joint.' });
    }
    const k = sm.axis === 'x' ? sx.indexOf(sm.s) : sy.indexOf(sm.s);
    sm.perRow.forEach((n, r) => {
      if (n > 0) return;
      const a = sm.axis === 'x' ? pieceName(k, r) : pieceName(r, k), b = sm.axis === 'x' ? pieceName(k + 1, r) : pieceName(r, k + 1);
      warnings.push({ level: 'warn', text: `Pieces ${a} and ${b} have no dovetail between them. Move the joint or shrink the bin that crosses it.` });
    });
  }
  const { bed, turned } = limitsOf(design);
  const fits = (a, b) => a <= bed.x + 1e-6 && b <= bed.y + 1e-6;
  for (const pc of pieces) {
    if (!fits(pc.sizeX, pc.sizeY) && !fits(pc.sizeY, pc.sizeX)) warnings.push({ level: 'warn', text: `Piece ${pc.name} is ${r1(pc.sizeX)} × ${r1(pc.sizeY)} mm, which does not fit the ${bed.x} × ${bed.y} mm printer bed. Use "Place joints automatically" or move a joint.` });
  }
  if (design.H > bed.z + 1e-6) warnings.push({ level: 'warn', text: `The tray is ${design.H} mm tall, more than the printer's ${bed.z} mm print height.` });
  for (const it of design.items) {
    const b = itemBox(it);
    if (b.x0 < design.wall - 1e-6 || b.y0 < design.wall - 1e-6 || b.x1 > design.W - design.wall + 1e-6 || b.y1 > design.D - design.wall + 1e-6)
      warnings.push({ level: 'warn', text: 'A compartment reaches into the outside wall.', id: it.id });
  }
  return { sx, sy, seams, pieces, nx, ny, xr, yr, warnings, bed, turned };
}

export function itemBox(it) {
  if (it.type === 'rect') return { x0: it.x, y0: it.y, x1: it.x + it.w, y1: it.y + it.d };
  const r = it.dia / 2; return { x0: it.x - r, y0: it.y - r, x1: it.x + r, y1: it.y + r };
}

export const depthOf = (design, it) => Math.min(it.depth ?? Infinity, design.H - design.floor);

// ---------- layout helpers used by the editor ----------
let _id = 1;
export const newId = () => 'c' + Date.now().toString(36) + (_id++).toString(36);

// bins of about bw x bd in every free region
export function fillBins(design, bw, bd, div = K.DIV) {
  const p = plan({ ...design, items: [] });
  const items = [];
  for (const [y0, y1] of p.yr) for (const [x0, x1] of p.xr) items.push(...gridIn(x0, y0, x1, y1, bw, bd, div));
  return items;
}
export function gridIn(x0, y0, x1, y1, bw, bd, div = K.DIV) {
  const n = Math.max(1, Math.round((x1 - x0 + div) / (bw + div))), m = Math.max(1, Math.round((y1 - y0 + div) / (bd + div)));
  return splitRect({ x: x0, y: y0, w: x1 - x0, d: y1 - y0 }, n, m, div);
}
export function splitRect(rc, n, m, div = K.DIV) {
  const cw = (rc.w - (n - 1) * div) / n, cd = (rc.d - (m - 1) * div) / m;
  const out = [];
  if (cw < 2 || cd < 2) return out;
  for (let j = 0; j < m; j++) for (let i = 0; i < n; i++)
    out.push({ id: newId(), type: 'rect', x: r2(rc.x + i * (cw + div)), y: r2(rc.y + j * (cd + div)), w: r2(cw), d: r2(cd), ...(rc.depth ? { depth: rc.depth } : {}) });
  return out;
}
export function holesIn(rc, dia, gap, depth) {
  const n = Math.floor((rc.w + gap) / (dia + gap)), m = Math.floor((rc.d + gap) / (dia + gap));
  const out = [];
  if (n < 1 || m < 1) return out;
  const px = n > 1 ? (rc.w - dia) / (n - 1) : 0, py = m > 1 ? (rc.d - dia) / (m - 1) : 0;
  for (let j = 0; j < m; j++) for (let i = 0; i < n; i++)
    out.push({ id: newId(), type: 'round', x: r2(n > 1 ? rc.x + dia / 2 + i * px : rc.x + rc.w / 2), y: r2(m > 1 ? rc.y + dia / 2 + j * py : rc.y + rc.d / 2), dia, ...(depth ? { depth } : {}) });
  return out;
}
const r2 = (v) => Math.round(v * 100) / 100;
