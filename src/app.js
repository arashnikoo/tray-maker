// app.js: the page. Holds the design, the top-view editor, and the result panel.
import Module from 'manifold-3d';
import wasmBinary from 'manifold-3d/manifold.wasm';
import { K, plan, defaults, itemBox, depthOf, fillBins, splitRect, holesIn, newId, wTop, pieceName } from './plan.js';
import { makeGeo } from './geom.js';
import { Viewer } from './viewer.js';
import { stlBlob, zipBlob, saveFile } from './files.js';

const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const half = (v) => Math.round(v * 2) / 2;
const num = (v) => String(Math.round(v * 10) / 10);
const KEY = 'tray-maker-design-v1';
const MIN_SIZE = 4;

let design, P, sel = null, tool = 'select', drag = null;
const undo = [], redo = [];
let geo = null, viewer = null, built = null, buildTimer = 0;
const top = $('top');

// ---------- the design ----------
function example() {
  const d = defaults();
  const p = plan(d), [ax0, ax1] = p.xr[0], [bx0, bx1] = p.xr[1], y0 = d.wall, y1 = d.D - d.wall;
  const front = 62; // one long bin across the joint
  d.items.push({ id: newId(), type: 'rect', x: d.wall, y: y0, w: d.W - 2 * d.wall, d: front });
  const yb = y0 + front + K.DIV;
  d.items.push(...splitRect({ x: ax0, y: yb, w: ax1 - ax0, d: y1 - yb }, 3, 3));
  d.items.push(...splitRect({ x: bx0, y: yb, w: bx1 - bx0, d: 44 }, 2, 1));
  const yh = yb + 44 + K.DIV;
  d.items.push(...holesIn({ x: bx0 + 3, y: yh + 4, w: bx1 - bx0 - 6, d: y1 - yh - 8 }, 13, 5, 28));
  return d;
}
function normalize(d) {
  const w = d.wall, full = d.H - d.floor;
  d.cornerR = clamp(d.cornerR, 0.5, Math.min(d.W, d.D) / 2 - 1);
  for (const it of d.items) {
    if (it.type === 'rect') {
      it.w = clamp(it.w, 2, d.W - 2 * w); it.d = clamp(it.d, 2, d.D - 2 * w);
      it.x = clamp(it.x, w, d.W - w - it.w); it.y = clamp(it.y, w, d.D - w - it.d);
    } else {
      it.dia = clamp(it.dia, 2, Math.min(d.W, d.D) - 2 * w);
      it.x = clamp(it.x, w + it.dia / 2, d.W - w - it.dia / 2); it.y = clamp(it.y, w + it.dia / 2, d.D - w - it.dia / 2);
    }
    if (it.depth != null && (!(it.depth > 0) || it.depth >= full - 1e-6)) delete it.depth;
  }
}
function sanitize(raw) {
  if (!raw || typeof raw !== 'object' || !Number.isFinite(+raw.W)) return null;
  const d = defaults(), n = (v, lo, hi, def) => (Number.isFinite(+v) ? clamp(+v, lo, hi) : def);
  d.W = n(raw.W, 40, 2000, d.W); d.D = n(raw.D, 40, 2000, d.D); d.H = n(raw.H, 15, 200, d.H);
  // designs saved before the printer size was added had one limit (200 unless changed) and may hold joints placed for it
  const old = Number.isFinite(+raw.maxPiece) && +raw.maxPiece !== 200 ? +raw.maxPiece : undefined, legacy = raw.bedX == null;
  d.bedX = n(raw.bedX ?? old, 80, 1000, d.bedX); d.bedY = n(raw.bedY ?? old, 80, 1000, d.bedY); d.bedZ = n(raw.bedZ ?? undefined, 40, 1000, d.bedZ);
  d.wall = n(raw.wall, 1.2, 10, d.wall); d.floor = n(raw.floor, 0.8, 10, d.floor);
  d.fit = n(raw.fit, 0, 0.4, d.fit); d.cornerR = n(raw.cornerR, 0.5, 20, d.cornerR); d.scoop = raw.scoop !== false;
  const list = (v) => (Array.isArray(v) ? v.map(Number).filter(Number.isFinite) : null);
  d.seamsX = legacy ? null : list(raw.seamsX); d.seamsY = legacy ? null : list(raw.seamsY);
  for (const it of Array.isArray(raw.items) ? raw.items.slice(0, 2000) : []) {
    if (!it) continue;
    const depth = Number.isFinite(+it.depth) && +it.depth > 0 ? { depth: +it.depth } : {};
    if (it.type === 'rect' && [it.x, it.y, it.w, it.d].every((v) => Number.isFinite(+v)) && +it.w >= 2 && +it.d >= 2)
      d.items.push({ id: newId(), type: 'rect', x: +it.x, y: +it.y, w: +it.w, d: +it.d, ...depth });
    else if (it.type === 'round' && [it.x, it.y, it.dia].every((v) => Number.isFinite(+v)) && +it.dia >= 2)
      d.items.push({ id: newId(), type: 'round', x: +it.x, y: +it.y, dia: +it.dia, ...depth });
  }
  normalize(d);
  return d;
}
function loadSaved() { try { return sanitize(JSON.parse(localStorage.getItem(KEY))); } catch { return null; } }
function save() { try { localStorage.setItem(KEY, JSON.stringify(design)); } catch { /* storage may be unavailable */ } }
const selected = () => design.items.find((it) => it.id === sel) || null;

// every change goes through commit (or a drag that ends in finish), so undo always works
function commit(fn) { const before = JSON.stringify(design); fn(design); finish(before); }
function finish(before) {
  normalize(design);
  if (JSON.stringify(design) !== before) { undo.push(before); if (undo.length > 100) undo.shift(); redo.length = 0; }
  changed();
}
function changed() {
  P = plan(design);
  if (sel && !selected()) sel = null;
  drawEditor(); syncPanel(); save(); scheduleBuild();
}
function step(from, to) {
  if (!from.length) return;
  to.push(JSON.stringify(design)); design = JSON.parse(from.pop()); changed();
}

// ---------- top view ----------
function metrics() {
  const r = top.getBoundingClientRect(), cw = Math.max(240, r.width), ch = Math.max(240, r.height), pad = 40;
  const sc = Math.max(design.W / (cw - 2 * pad), design.D / (ch - 2 * pad)); // mm per screen pixel
  return { sc, m: pad * sc };
}
function roundedPath(x0, y0, x1, y1, tl, tr, br, bl) {
  return `M${x0 + tl},${y0}H${x1 - tr}${tr ? `A${tr},${tr} 0 0 1 ${x1},${y0 + tr}` : ''}V${y1 - br}${br ? `A${br},${br} 0 0 1 ${x1 - br},${y1}` : ''}H${x0 + bl}${bl ? `A${bl},${bl} 0 0 1 ${x0},${y1 - bl}` : ''}V${y0 + tl}${tl ? `A${tl},${tl} 0 0 1 ${x0 + tl},${y0}` : ''}Z`;
}
function drawEditor() {
  const { W, D } = design, { sc, m } = metrics(), Y = (y) => D - y, f = (v) => +v.toFixed(2);
  const wt = wTop(design.H), full = design.H - design.floor, fs = f(11 * sc);
  let s = `<rect class="tray" x="0" y="0" width="${W}" height="${D}" rx="${design.cornerR}"/>`;
  for (const it of design.items) {
    const cls = 'item' + (depthOf(design, it) < full - 0.01 ? ' shallow' : '');
    if (it.type === 'rect') s += `<rect class="${cls}" data-id="${it.id}" x="${f(it.x)}" y="${f(Y(it.y + it.d))}" width="${f(it.w)}" height="${f(it.d)}" rx="${f(Math.min(2.5, it.w / 2, it.d / 2))}"/>`;
    else s += `<circle class="${cls}" data-id="${it.id}" cx="${f(it.x)}" cy="${f(Y(it.y))}" r="${f(it.dia / 2)}"/>`;
  }
  // joint walls cover whatever they cross, exactly as in the printed part
  for (const sm of P.seams) for (const [a, b] of sm.solids) {
    const ra = a > 1e-6 ? 2.5 : 0, rb = b < sm.Lu - 1e-6 ? 2.5 : 0;
    s += `<path class="wall" d="${sm.axis === 'x' ? roundedPath(sm.lo, Y(b), sm.hi, Y(a), rb, rb, ra, ra) : roundedPath(a, Y(sm.hi), b, Y(sm.lo), ra, rb, rb, ra)}"/>`;
  }
  for (const sm of P.seams) {
    s += sm.axis === 'x' ? `<line class="cut" x1="${sm.s}" y1="0" x2="${sm.s}" y2="${D}"/>` : `<line class="cut" x1="0" y1="${Y(sm.s)}" x2="${W}" y2="${Y(sm.s)}"/>`;
    const r0 = wt - K.TD * K.TA;
    for (const t of sm.tabs) {
      const pts = sm.axis === 'x'
        ? [[sm.s, t.u - r0], [sm.s + K.TD, t.u - wt], [sm.s + K.TD, t.u + wt], [sm.s, t.u + r0]]
        : [[t.u - r0, sm.s], [t.u - wt, sm.s + K.TD], [t.u + wt, sm.s + K.TD], [t.u + r0, sm.s]];
      s += `<polygon class="tab" points="${pts.map(([x, y]) => f(x) + ',' + f(Y(y))).join(' ')}"/>`;
    }
  }
  // piece columns and rows with their sizes
  const bx = [0, ...P.sx, W], by = [0, ...P.sy, D];
  for (let i = 0; i + 1 < bx.length; i++)
    s += `<text class="lbl strong" x="${f((bx[i] + bx[i + 1]) / 2)}" y="${f(D + m * 0.45)}" text-anchor="middle" font-size="${fs}">${pieceName(i, 0).replace(/\d+$/, '')} <tspan class="lbl">${num(bx[i + 1] - bx[i])} mm</tspan></text>`;
  for (let j = 0; j + 1 < by.length; j++) {
    const x = f(-m * 0.3), y = f(Y((by[j] + by[j + 1]) / 2));
    s += `<text class="lbl strong" x="${x}" y="${y}" text-anchor="middle" font-size="${fs}" transform="rotate(-90 ${x} ${y})">${j + 1} <tspan class="lbl">${num(by[j + 1] - by[j])} mm</tspan></text>`;
  }
  s += `<text class="lbl" x="${f(W / 2)}" y="${f(D + m * 0.85)}" text-anchor="middle" font-size="${f(10 * sc)}">front</text>`;
  // joint markers
  const gw = 38 * sc, gh = 18 * sc, gf = f(10.5 * sc);
  P.sx.forEach((v, i) => { s += `<g class="grip" data-seam="x:${i}"><title>Drag to move this joint</title><rect x="${f(v - gw / 2)}" y="${f(-m * 0.5 - gh / 2)}" width="${f(gw)}" height="${f(gh)}" rx="${f(gh / 2)}"/><text x="${f(v)}" y="${f(-m * 0.5 + 3.7 * sc)}" text-anchor="middle" font-size="${gf}">${num(v)}</text></g>`; });
  P.sy.forEach((v, i) => { s += `<g class="grip" data-seam="y:${i}"><title>Drag to move this joint</title><rect x="${f(W + m * 0.5 - gw / 2)}" y="${f(Y(v) - gh / 2)}" width="${f(gw)}" height="${f(gh)}" rx="${f(gh / 2)}"/><text x="${f(W + m * 0.5)}" y="${f(Y(v) + 3.7 * sc)}" text-anchor="middle" font-size="${gf}">${num(v)}</text></g>`; });
  if (drag?.kind === 'draw') {
    const x0 = Math.min(drag.x0, drag.x1), x1 = Math.max(drag.x0, drag.x1), y0 = Math.min(drag.y0, drag.y1), y1 = Math.max(drag.y0, drag.y1);
    s += `<rect class="draft" x="${f(x0)}" y="${f(Y(y1))}" width="${f(x1 - x0)}" height="${f(y1 - y0)}"/>`;
    s += `<text class="lbl strong" x="${f((x0 + x1) / 2)}" y="${f(Y(y1) - 5 * sc)}" text-anchor="middle" font-size="${fs}">${num(x1 - x0)} × ${num(y1 - y0)}</text>`;
  }
  const it = selected();
  if (it) {
    const b = itemBox(it), hs = 9 * sc, cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
    s += it.type === 'rect' ? `<rect class="selbox" x="${f(b.x0)}" y="${f(Y(b.y1))}" width="${f(b.x1 - b.x0)}" height="${f(b.y1 - b.y0)}"/>` : `<circle class="selbox" cx="${f(it.x)}" cy="${f(Y(it.y))}" r="${f(it.dia / 2)}"/>`;
    const hp = it.type === 'rect'
      ? [['sw', b.x0, b.y0], ['s', cx, b.y0], ['se', b.x1, b.y0], ['e', b.x1, cy], ['ne', b.x1, b.y1], ['n', cx, b.y1], ['nw', b.x0, b.y1], ['w', b.x0, cy]]
      : [['r', b.x1, cy]];
    const cur = { n: 'ns', s: 'ns', e: 'ew', w: 'ew', ne: 'nesw', sw: 'nesw', nw: 'nwse', se: 'nwse', r: 'move' };
    for (const [h, x, y] of hp) s += `<rect class="handle" data-h="${h}" x="${f(x - hs / 2)}" y="${f(Y(y) - hs / 2)}" width="${f(hs)}" height="${f(hs)}" style="cursor:${h === 'r' ? 'crosshair' : cur[h] + '-resize'}"/>`;
    const label = it.type === 'rect' ? `${num(it.w)} × ${num(it.d)}` : `Ø ${num(it.dia)}`;
    s += `<text class="lbl strong" x="${f(cx)}" y="${f(Y(b.y1) - 9 * sc)}" text-anchor="middle" font-size="${fs}">${label}</text>`;
  }
  top.setAttribute('viewBox', `${f(-m)} ${f(-m)} ${f(W + 2 * m)} ${f(D + 2 * m)}`);
  top.innerHTML = s;
  top.style.cursor = tool === 'select' ? 'default' : 'crosshair';
}
function toMM(e) {
  const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(top.getScreenCTM().inverse());
  return { x: p.x, y: design.D - p.y };
}
// snapping: outside walls, joint walls, and other compartments (touching, or one divider apart)
function lines(axis, skip) {
  const L = [design.wall, (axis === 'x' ? design.W : design.D) - design.wall];
  for (const s of axis === 'x' ? P.sx : P.sy) L.push(s - K.WM, s + K.WF);
  for (const it of design.items) {
    if (it.id === skip) continue;
    const b = itemBox(it), a0 = axis === 'x' ? b.x0 : b.y0, a1 = axis === 'x' ? b.x1 : b.y1;
    L.push(a0, a1, a0 - K.DIV, a1 + K.DIV);
  }
  return L;
}
function nearest(v, L, tol) { let best = null, bd = tol; for (const l of L) { const dd = Math.abs(l - v); if (dd < bd) { bd = dd; best = l; } } return best; }
const snapPoint = (v, L, tol) => nearest(v, L, tol) ?? half(v);
function snapSpan(a, len, L, tol) {
  const s0 = nearest(a, L, tol), s1 = nearest(a + len, L, tol);
  const c0 = s0 == null ? Infinity : Math.abs(s0 - a), c1 = s1 == null ? Infinity : Math.abs(s1 - a - len);
  if (c0 === Infinity && c1 === Infinity) return half(a);
  return c0 <= c1 ? s0 : s1 - len;
}
function live() { P = plan(design); drawEditor(); syncSel(); }

top.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  top.focus({ preventScroll: true });
  const p = toMM(e), t = e.target, tol = Math.min(2.5, 7 * metrics().sc), before = JSON.stringify(design), w = design.wall;
  const grip = t.closest ? t.closest('[data-seam]') : null;
  if (t.dataset && t.dataset.h) drag = { kind: 'resize', h: t.dataset.h, before, tol };
  else if (grip) { const [ax, i] = grip.dataset.seam.split(':'); drag = { kind: 'seam', ax, i: +i, before }; }
  else if (t.dataset && t.dataset.id) { sel = t.dataset.id; const it = selected(); drag = { kind: 'move', before, tol, ox: p.x - it.x, oy: p.y - it.y }; }
  else if (tool === 'rect') {
    sel = null;
    const x = clamp(snapPoint(p.x, lines('x'), tol), w, design.W - w), y = clamp(snapPoint(p.y, lines('y'), tol), w, design.D - w);
    drag = { kind: 'draw', before, tol, x0: x, y0: y, x1: x, y1: y };
  } else if (tool === 'round') {
    const it = { id: newId(), type: 'round', x: half(p.x), y: half(p.y), dia: clamp(parseFloat($('newDia').value) || 12, 2, 500) };
    design.items.push(it); normalize(design); sel = it.id;
    drag = { kind: 'move', before, tol, ox: 0, oy: 0 };
  } else { sel = null; drag = null; }
  if (drag) top.setPointerCapture(e.pointerId);
  live();
});
top.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const p = toMM(e), it = selected(), w = design.wall, { W, D } = design, tol = drag.tol;
  if (drag.kind === 'move' && it) {
    if (it.type === 'rect') {
      it.x = clamp(snapSpan(p.x - drag.ox, it.w, lines('x', it.id), tol), w, W - w - it.w);
      it.y = clamp(snapSpan(p.y - drag.oy, it.d, lines('y', it.id), tol), w, D - w - it.d);
    } else {
      const r = it.dia / 2;
      it.x = clamp(snapSpan(p.x - drag.ox - r, it.dia, lines('x', it.id), tol) + r, w + r, W - w - r);
      it.y = clamp(snapSpan(p.y - drag.oy - r, it.dia, lines('y', it.id), tol) + r, w + r, D - w - r);
    }
  } else if (drag.kind === 'resize' && it) {
    if (it.type === 'rect') {
      let x0 = it.x, x1 = it.x + it.w, y0 = it.y, y1 = it.y + it.d; const h = drag.h;
      if (h.includes('w')) x0 = clamp(snapPoint(p.x, lines('x', it.id), tol), w, x1 - MIN_SIZE);
      if (h.includes('e')) x1 = clamp(snapPoint(p.x, lines('x', it.id), tol), x0 + MIN_SIZE, W - w);
      if (h.includes('s')) y0 = clamp(snapPoint(p.y, lines('y', it.id), tol), w, y1 - MIN_SIZE);
      if (h.includes('n')) y1 = clamp(snapPoint(p.y, lines('y', it.id), tol), y0 + MIN_SIZE, D - w);
      it.x = x0; it.y = y0; it.w = x1 - x0; it.d = y1 - y0;
    } else {
      const room = 2 * Math.min(it.x - w, W - w - it.x, it.y - w, D - w - it.y);
      it.dia = clamp(half(2 * Math.hypot(p.x - it.x, p.y - it.y)), 2, Math.max(2, room));
    }
  } else if (drag.kind === 'draw') {
    drag.x1 = clamp(snapPoint(p.x, lines('x'), tol), w, W - w); drag.y1 = clamp(snapPoint(p.y, lines('y'), tol), w, D - w);
  } else if (drag.kind === 'seam') {
    const x = drag.ax === 'x', list = [...(x ? P.sx : P.sy)], L = x ? W : D;
    const lo = (drag.i > 0 ? list[drag.i - 1] : 0) + K.MIN_CELL, hi = (drag.i + 1 < list.length ? list[drag.i + 1] : L) - K.MIN_CELL;
    if (hi >= lo) { list[drag.i] = clamp(half(x ? p.x : p.y), lo, hi); design[x ? 'seamsX' : 'seamsY'] = list; }
  }
  live();
});
function endDrag() {
  if (!drag) return;
  const dg = drag; drag = null;
  if (dg.kind === 'draw') {
    const x0 = Math.min(dg.x0, dg.x1), x1 = Math.max(dg.x0, dg.x1), y0 = Math.min(dg.y0, dg.y1), y1 = Math.max(dg.y0, dg.y1);
    if (x1 - x0 >= MIN_SIZE && y1 - y0 >= MIN_SIZE) { const it = { id: newId(), type: 'rect', x: x0, y: y0, w: x1 - x0, d: y1 - y0 }; design.items.push(it); sel = it.id; }
  }
  finish(dg.before);
}
top.addEventListener('pointerup', endDrag);
top.addEventListener('pointercancel', endDrag);

function setTool(t) {
  tool = t;
  for (const [id, v] of [['toolSelect', 'select'], ['toolRect', 'rect'], ['toolRound', 'round']]) $(id).setAttribute('aria-pressed', String(v === t));
  $('hint').textContent = t === 'rect' ? 'Drag on the tray to draw a bin. Drag across a joint wall to make one bin that spans two pieces.'
    : t === 'round' ? 'Click on the tray to place a round hole. Set its diameter in the box above first, or change it afterwards.'
    : 'Top view, front at the bottom. Amber strips are joint walls; amber wedges are dovetails. Drag a compartment to move it, its corners to resize it.';
  top.style.cursor = t === 'select' ? 'default' : 'crosshair';
}
function removeSelected() { if (sel) commit((d) => { d.items = d.items.filter((it) => it.id !== sel); }); }
function duplicateSelected() {
  const it = selected(); if (!it) return;
  commit((d) => { const c = { ...it, id: newId(), x: it.x + 6, y: it.y - 6 }; d.items.push(c); sel = c.id; });
}
window.addEventListener('keydown', (e) => {
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')) return;
  const k = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey;
  if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? step(redo, undo) : step(undo, redo); }
  else if (mod && k === 'y') { e.preventDefault(); step(redo, undo); }
  else if (mod && k === 'd') { e.preventDefault(); duplicateSelected(); }
  else if (mod) return;
  else if (k === 'delete' || k === 'backspace') { e.preventDefault(); removeSelected(); }
  else if (k === 'escape') { sel = null; setTool('select'); live(); }
  else if (k === 'v') setTool('select');
  else if (k === 'b') setTool('rect');
  else if (k === 'h') setTool('round');
  else if (k.startsWith('arrow') && sel) {
    e.preventDefault(); const st = e.shiftKey ? 5 : 0.5;
    commit((d) => { const it = d.items.find((q) => q.id === sel); if (k === 'arrowleft') it.x -= st; if (k === 'arrowright') it.x += st; if (k === 'arrowup') it.y += st; if (k === 'arrowdown') it.y -= st; });
  }
});

// ---------- settings panel ----------
function syncSel() {
  const it = selected();
  $('selNone').hidden = !!it; $('selRect').hidden = !(it && it.type === 'rect'); $('selRound').hidden = !(it && it.type === 'round'); $('selActions').hidden = !it;
  $('selTitle').textContent = !it ? 'Selected compartment' : it.type === 'rect' ? 'Selected bin' : 'Selected hole';
  if (!it) return;
  if (it.type === 'rect') { $('rx').value = num(it.x); $('ry').value = num(it.y); $('rw').value = num(it.w); $('rd').value = num(it.d); $('rdepth').value = it.depth ? num(it.depth) : ''; }
  else { $('cx').value = num(it.x); $('cy').value = num(it.y); $('cdia').value = num(it.dia); $('cdepth').value = it.depth ? num(it.depth) : ''; }
  for (const id of ['rdepth', 'cdepth']) $(id).placeholder = 'full ' + num(design.H - design.floor);
}
function syncPanel() {
  for (const k of ['W', 'D', 'H', 'bedX', 'bedY', 'bedZ', 'wall', 'floor', 'cornerR', 'fit']) $(k).value = design[k];
  $('scoop').checked = design.scoop;
  syncSel();
  const n = P.pieces.length, bins = design.items.filter((it) => it.type === 'rect').length, holes = design.items.length - bins;
  $('summary').textContent = `${num(design.W)} × ${num(design.D)} × ${num(design.H)} mm · ${n} ${n === 1 ? 'piece' : 'pieces'} · ${bins} ${bins === 1 ? 'bin' : 'bins'} · ${holes} ${holes === 1 ? 'hole' : 'holes'}`;
  const bedTxt = `${num(P.bed.x)} × ${num(P.bed.y)} mm`, fitsWhole = (a, b) => a <= P.bed.x + 1e-6 && b <= P.bed.y + 1e-6;
  const needed = !fitsWhole(design.W, design.D) && !fitsWhole(design.D, design.W);
  $('jointNote').textContent = n === 1 ? `The tray fits the ${bedTxt} printer bed in one piece, so it has no joints.${P.turned ? ' Turn it a quarter turn on the bed.' : ''}`
    : needed ? `The tray does not fit the ${bedTxt} printer bed, so it is cut into ${n} pieces (${P.nx} across, ${P.ny} front to back). Drag an amber marker on the top view to move a joint.`
    : `The tray fits the ${bedTxt} printer bed, but it still has joints that were placed by hand. Use the button below to remove them.`;
  $('autoJoints').disabled = design.seamsX == null && design.seamsY == null;
  $('undo').disabled = !undo.length; $('redo').disabled = !redo.length;
}
function bindNum(id, apply) {
  $(id).addEventListener('change', () => { const v = parseFloat($(id).value); if (Number.isFinite(v)) commit((d) => apply(d, v)); else syncPanel(); });
}
function bindDepth(id) {
  $(id).addEventListener('change', () => { const v = parseFloat($(id).value); commit((d) => { const it = d.items.find((q) => q.id === sel); if (!it) return; if (Number.isFinite(v) && v > 0) it.depth = v; else delete it.depth; }); });
}
function bind() {
  bindNum('W', (d, v) => { d.W = clamp(v, 40, 2000); d.seamsX = null; });
  bindNum('D', (d, v) => { d.D = clamp(v, 40, 2000); d.seamsY = null; });
  bindNum('H', (d, v) => { d.H = clamp(v, 15, 200); });
  for (const k of ['bedX', 'bedY']) bindNum(k, (d, v) => { d[k] = clamp(v, 80, 1000); d.seamsX = null; d.seamsY = null; });
  bindNum('bedZ', (d, v) => { d.bedZ = clamp(v, 40, 1000); });
  bindNum('wall', (d, v) => { d.wall = clamp(v, 1.2, 10); });
  bindNum('floor', (d, v) => { d.floor = clamp(v, 0.8, 10); });
  bindNum('cornerR', (d, v) => { d.cornerR = clamp(v, 0.5, 20); });
  bindNum('fit', (d, v) => { d.fit = clamp(v, 0, 0.4); });
  $('scoop').addEventListener('change', () => commit((d) => { d.scoop = $('scoop').checked; }));
  const cur = (d) => d.items.find((q) => q.id === sel);
  bindNum('rx', (d, v) => { const it = cur(d); if (it) it.x = v; }); bindNum('ry', (d, v) => { const it = cur(d); if (it) it.y = v; });
  bindNum('rw', (d, v) => { const it = cur(d); if (it) it.w = Math.max(2, v); }); bindNum('rd', (d, v) => { const it = cur(d); if (it) it.d = Math.max(2, v); });
  bindNum('cx', (d, v) => { const it = cur(d); if (it) it.x = v; }); bindNum('cy', (d, v) => { const it = cur(d); if (it) it.y = v; });
  bindNum('cdia', (d, v) => { const it = cur(d); if (it) it.dia = Math.max(2, v); });
  bindDepth('rdepth'); bindDepth('cdepth');
  $('toolSelect').onclick = () => setTool('select'); $('toolRect').onclick = () => setTool('rect'); $('toolRound').onclick = () => setTool('round');
  $('undo').onclick = () => step(undo, redo); $('redo').onclick = () => step(redo, undo);
  $('del').onclick = removeSelected; $('dup').onclick = duplicateSelected;
  $('fill').onclick = () => {
    const bw = clamp(parseFloat($('fillW').value) || 40, 5, 1000), bd = clamp(parseFloat($('fillD').value) || 40, 5, 1000);
    commit((d) => { d.items = fillBins(d, bw, bd); sel = null; });
    setStatus('Replaced every compartment. Undo brings the old layout back.');
  };
  $('clear').onclick = () => { commit((d) => { d.items = []; sel = null; }); setStatus('Removed every compartment. Undo brings them back.'); };
  $('split').onclick = () => {
    const it = selected(); if (!it || it.type !== 'rect') return;
    const n = clamp(Math.round(parseFloat($('splitN').value) || 1), 1, 40), m = clamp(Math.round(parseFloat($('splitM').value) || 1), 1, 40);
    const parts = splitRect(it, n, m);
    if (!parts.length) { setStatus('That bin is too small to split that many ways.'); return; }
    commit((d) => { d.items = d.items.filter((q) => q.id !== it.id).concat(parts); sel = null; });
  };
  $('holes').onclick = () => {
    const it = selected(); if (!it || it.type !== 'rect') return;
    const dia = clamp(parseFloat($('holeD').value) || 12, 2, 500), gap = clamp(parseFloat($('holeG').value) || 4, 1, 100);
    const parts = holesIn(it, dia, gap, it.depth);
    if (!parts.length) { setStatus('Holes of that size do not fit in the selected bin.'); return; }
    commit((d) => { d.items = d.items.filter((q) => q.id !== it.id).concat(parts); sel = null; });
  };
  $('autoJoints').onclick = () => commit((d) => { d.seamsX = null; d.seamsY = null; });
  $('explode').addEventListener('input', () => viewer?.setExplode(+$('explode').value));
  $('refit').onclick = () => viewer?.refit(design);
  $('zip').onclick = saveAll;
  $('pieces').addEventListener('click', (e) => { const b = e.target.closest('button[data-piece]'); if (b) savePiece(b.dataset.piece); });
  $('saveDesign').onclick = () => trySave(`${fileBase()}_design.json`, new Blob([JSON.stringify(design, null, 1)], { type: 'application/json' }));
  $('openDesign').onclick = () => $('openFile').click();
  $('openFile').addEventListener('change', async () => {
    const file = $('openFile').files[0]; $('openFile').value = ''; if (!file) return;
    let d = null; try { d = sanitize(JSON.parse(await file.text())); } catch { /* not JSON */ }
    if (!d) { setStatus('That file is not a tray design saved by this page.'); return; }
    commit((cur0) => { for (const k of Object.keys(cur0)) delete cur0[k]; Object.assign(cur0, d); sel = null; });
    setStatus(`Opened ${file.name}.`);
  });
  $('example').onclick = () => { commit((cur0) => { const d = example(); for (const k of Object.keys(cur0)) delete cur0[k]; Object.assign(cur0, d); sel = null; }); };
  new ResizeObserver(() => drawEditor()).observe($('board'));
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => built && viewer?.setPieces(built.pieces, design));
}
const setStatus = (t) => { $('status').textContent = t; };

// ---------- result ----------
function scheduleBuild() { clearTimeout(buildTimer); if (geo) { setStatus('Updating the 3D model…'); buildTimer = setTimeout(runBuild, 300); } }
function runBuild() {
  if (!geo) return;
  const t0 = performance.now();
  try { built = geo.build(design); } catch (err) { try { geo.free(); } catch { /* ignore */ } built = null; setStatus('The 3D model could not be built: ' + (err?.message || err)); drawOutput(); return; }
  try { viewer?.setPieces(built.pieces, design); } catch { /* preview only */ }
  drawOutput();
  setStatus(`3D model ready (${Math.round(performance.now() - t0)} ms)`);
}
const fileBase = () => `tray_${num(design.W)}x${num(design.D)}x${num(design.H)}`;
function drawOutput() {
  const warn = P.warnings.map((w) => w.text);
  const rows = [];
  if (built) for (const pc of built.pieces) {
    const bad = !pc.ok || pc.bodies !== 1;
    if (pc.bodies > 1) warn.push(`Piece ${pc.name} comes out as ${pc.bodies} separate parts. A bin probably cuts it in two; add material or move the joint.`);
    rows.push(`<tr><td>${pc.name}</td><td>${num(pc.size[0])} × ${num(pc.size[1])} × ${num(pc.size[2])} mm${bad ? '<span class="chip">check</span>' : ''}</td><td><button data-piece="${pc.name}">Save STL</button></td></tr>`);
  }
  $('pieces').tBodies[0].innerHTML = rows.join('') || '<tr><td colspan="3" class="note">The pieces appear here once the 3D model is ready.</td></tr>';
  $('zip').disabled = !built;
  const W = $('warnings'); W.textContent = '';
  for (const t of [...new Set(warn)]) { const d = document.createElement('div'); d.textContent = t; W.appendChild(d); }
  const steps = ['Print every piece the way it sits in its file, open side up, with supports turned off.'];
  if (P.turned) steps.push('Turn each piece a quarter turn on the bed, so its long side runs along the long side of the bed.');
  if (P.pieces.length > 1) {
    const order = [...P.pieces].sort((a, b) => b.j - a.j || b.i - a.i).map((p) => p.name);
    steps.push(`Put piece ${order[0]} down first. Lower each next piece straight down so its dovetails drop into the sockets, in this order: ${order.join(', ')}.`);
    steps.push('The fit is tight. Press each piece down until the top edges are level.');
  } else steps.push('This tray is a single piece, so there is nothing to assemble.');
  const S = $('steps'); S.textContent = '';
  for (const t of steps) { const li = document.createElement('li'); li.textContent = t; S.appendChild(li); }
}
async function trySave(name, blob) {
  try { await saveFile(name, blob); $('saveNote').textContent = `Saved ${name}.`; }
  catch (err) { $('saveNote').textContent = err?.message || 'The file was not saved.'; }
}
function savePiece(name) { const pc = built?.pieces.find((p) => p.name === name); if (pc) trySave(`${fileBase()}_${name}.stl`, stlBlob(pc)); }
async function saveAll() {
  if (!built) return;
  const files = built.pieces.map((pc) => ({ name: `${fileBase()}_${pc.name}.stl`, blob: stlBlob(pc) }));
  files.push({ name: `${fileBase()}_design.json`, blob: new Blob([JSON.stringify(design, null, 1)], { type: 'application/json' }) });
  trySave(`${fileBase()}.zip`, await zipBlob(files));
}

// ---------- start ----------
async function start(data) {
  design = sanitize(data && data.design) || loadSaved() || example();
  P = plan(design);
  bind(); setTool('select'); syncPanel(); drawEditor(); drawOutput();
  try { viewer = new Viewer($('gl')); } catch { $('view').innerHTML = '<div class="msg">The 3D preview is not available in this browser. The pieces can still be saved.</div>'; }
  try {
    // the engine's binary is inside this file; locateFile keeps it from building a URL, which fails on pages without one
    const wasm = await Module({ wasmBinary, locateFile: () => 'manifold.wasm' }); wasm.setup(); geo = makeGeo(wasm); runBuild();
  } catch (err) { setStatus('The geometry engine did not load: ' + (err?.message || err)); }
}
const hot = window.claude?.hot;
hot?.snapshot?.(() => ({ design }));
if (hot?.ready) hot.ready(start); else start(hot?.data ?? {});
