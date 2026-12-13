// Auto-convert, the geometry: Ollic AI's rough reading of a plan picture is tidied with geometry, not guesses, and
// turned into walls, doors, windows, columns and room names (the same shape as linesToWalls, so the same step puts
// them in the sketch). Pure: no page, no canvas; it runs in Node tests.
//
//   prepare: dominantAngle (to straighten), darkBox (to crop), levels (contrast), homography (perspective)
//   scale:   scaleFromDimensions (the written dimensions and their lines)
//   tidy:    tidyReading (snap to the picture's edges, square, one thickness per run, join L/T/X, openings onto their
//            walls and their gaps, pixels to mm, types)
//   check:   measureDimensions (each written dimension against the result), fitToDimension (stretch along that line)

const DEG = Math.PI / 180;
const angDiff = (a, b) => { let d = Math.abs(a - b) % Math.PI; return d > Math.PI / 2 ? Math.PI - d : d; };
const sub = (p, q) => ({ x: p.x - q.x, y: p.y - q.y });
const dot = (p, q) => p.x * q.x + p.y * q.y;
const len = p => Math.hypot(p.x, p.y);
const median = a => { const s = [...a].sort((p, q) => p - q), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : 0; };

// ------------------------------------------------------------------ preparing the picture
/**
 * The angle (degrees, -10 to 10) the picture's lines lean by: turn the picture by minus this to square it. The dark
 * pixels are projected across each candidate angle; where the lines run true, the projection is sharpest (lines
 * across and down both count). Works on stepped, unsmoothed lines too.
 */
export function dominantAngle(gray, w, h, { range = 10 } = {}) {
  const pts = [];
  const step = Math.max(1, Math.round(Math.sqrt((w * h) / 400000)));
  for (let y = 0; y < h; y += step) for (let x = 0; x < w; x += step) if (gray[y * w + x] < 128) pts.push(x, y);
  if (pts.length < 40) return 0;
  const cx = w / 2, cy = h / 2, bins = new Float64Array(Math.ceil(Math.hypot(w, h)) + 4), half = bins.length / 2;
  const sharp = deg => {
    const a = deg * DEG, c = Math.cos(a), s = Math.sin(a);
    let v = 0;
    for (const [ux, uy] of [[c, s], [-s, c]]) {   // across, then down
      bins.fill(0);
      for (let i = 0; i < pts.length; i += 2) { const q = (pts[i] - cx) * ux + (pts[i + 1] - cy) * uy + half; bins[Math.max(0, Math.min(bins.length - 1, Math.round(q)))]++; }
      for (const b of bins) v += b * b;
    }
    return v;
  };
  let best = 0, bv = -1;
  for (let d = -range; d <= range + 1e-9; d += 0.25) { const v = sharp(d); if (v > bv) { bv = v; best = d; } }
  for (let d = best - 0.25; d <= best + 0.25 + 1e-9; d += 0.02) { const v = sharp(d); if (v > bv) { bv = v; best = d; } }
  return Math.round(best * 100) / 100;
}

/** The box round the drawing (dark pixels), ignoring specks, with a margin: { x0, y0, x1, y1 } in pixels. */
export function darkBox(gray, w, h, { threshold = 128, margin = 0.02 } = {}) {
  const rows = new Uint32Array(h), cols = new Uint32Array(w);
  let n = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (gray[y * w + x] < threshold) { rows[y]++; cols[x]++; n++; }
  if (!n) return { x0: 0, y0: 0, x1: w, y1: h };
  const edge = (arr, from, to, dir) => { const need = Math.max(2, n * 0.0004); for (let i = from; i !== to; i += dir) if (arr[i] >= need) return i; return from; };
  const m = Math.round(Math.max(w, h) * margin);
  return { x0: Math.max(0, edge(cols, 0, w, 1) - m), y0: Math.max(0, edge(rows, 0, h, 1) - m), x1: Math.min(w, edge(cols, w - 1, -1, -1) + 1 + m), y1: Math.min(h, edge(rows, h - 1, -1, -1) + 1 + m) };
}

/** Contrast: the darkest 1% to black and the lightest 1% to white. A lookup table of 256 values. */
export function levels(gray) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
  const at = f => { let c = 0; for (let v = 0; v < 256; v++) { c += hist[v]; if (c >= gray.length * f) return v; } return 255; };
  const lo = at(0.01), hi = Math.max(lo + 1, at(0.99));
  return Uint8Array.from({ length: 256 }, (_, v) => Math.max(0, Math.min(255, Math.round(((v - lo) * 255) / (hi - lo)))));
}

/** The 3 x 3 perspective that takes the four points src to dst (for Fix perspective). */
export function homography(src, dst) {
  const A = [], B = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i], { x: u, y: v } = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); B.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); B.push(v);
  }
  // Gaussian elimination
  for (let c = 0; c < 8; c++) {
    let p = c; for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]]; [B[c], B[p]] = [B[p], B[c]];
    if (Math.abs(A[c][c]) < 1e-12) return null;
    for (let r = 0; r < 8; r++) if (r !== c) { const f = A[r][c] / A[c][c]; for (let k = c; k < 8; k++) A[r][k] -= f * A[c][k]; B[r] -= f * B[c]; }
  }
  const h = B.map((b, i) => b / A[i][i]);
  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
}
export const project = (H, p) => { const d = H[6] * p.x + H[7] * p.y + H[8]; return { x: (H[0] * p.x + H[1] * p.y + H[2]) / d, y: (H[3] * p.x + H[4] * p.y + H[5]) / d }; };

// ------------------------------------------------------------------ the scale
/** Millimetres per pixel from the written dimensions: the value most of them agree on, with the evidence. */
export function scaleFromDimensions(dims) {
  const each = (dims || []).map(d => { const px = Math.hypot(d.x2 - d.x1, d.y2 - d.y1); return { text: d.text, value: d.value_mm, px, k: px > 5 ? d.value_mm / px : null }; }).filter(d => d.k);
  if (!each.length) return null;
  // the largest group within 3% of each other
  let best = [];
  for (const d of each) { const g = each.filter(e => Math.abs(e.k - d.k) / d.k <= 0.03); if (g.length > best.length) best = g; }
  const k = median(best.map(d => d.k));
  return { mmPerPx: k, agree: best.length, of: each.length, evidence: each.map(d => ({ ...d, off: (d.k - k) / k })) };
}

// ------------------------------------------------------------------ snapping a wall to the picture
/**
 * Across a wall (centre a-b, thickness t, pixels), how dark the picture is at each offset from the centre line,
 * along the middle of the wall. Finds the wall as drawn: two face lines or one filled band. Returns { off, t } or null.
 */
function snapWall(gray, w, h, a, b, t, reach) {
  const L = Math.hypot(b.x - a.x, b.y - a.y); if (L < 6) return null;
  const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L }, n = { x: -u.y, y: u.x };
  const R = t / 2 + reach, step = 0.5, offs = [];
  for (let o = -R; o <= R + 1e-9; o += step) offs.push(o);
  const samples = Math.max(8, Math.min(60, Math.round(L / 4)));
  const prof = offs.map(o => {
    const vals = [];
    for (let k = 1; k < samples; k++) {
      const s = (k / samples) * L, x = a.x + u.x * s + n.x * o, y = a.y + u.y * s + n.y * o;
      const xi = Math.floor(x), yi = Math.floor(y); if (xi < 0 || yi < 0 || xi + 1 >= w || yi + 1 >= h) continue;
      const fx = x - xi, fy = y - yi, i = yi * w + xi;
      vals.push(255 - ((gray[i] * (1 - fx) + gray[i + 1] * fx) * (1 - fy) + (gray[i + w] * (1 - fx) + gray[i + w + 1] * fx) * fy));
    }
    return vals.length ? median(vals) : 0;   // the median: openings along the wall do not pull it
  });
  const lo = Math.min(...prof), hi = Math.max(...prof);
  if (hi - lo < 40) return null;
  const thr = (lo + hi) / 2, runs = [];
  for (let i = 0; i < prof.length;) { if (prof[i] < thr) { i++; continue; } let j = i; let s = 0, sw = 0; while (j < prof.length && prof[j] >= thr) { s += offs[j] * (prof[j] - lo); sw += prof[j] - lo; j++; } runs.push({ o0: offs[i] - step / 2, o1: offs[j - 1] + step / 2, mid: s / sw }); i = j; }
  if (!runs.length) return null;
  // two face lines about t apart
  let best = null;
  for (let i = 0; i < runs.length; i++) for (let j = i + 1; j < runs.length; j++) {
    const d = runs[j].mid - runs[i].mid;
    if (d < t * 0.55 || d > t * 1.6 + 4) continue;
    const c = (runs[i].mid + runs[j].mid) / 2, score = Math.abs(c) + Math.abs(d - t) * 0.5;
    if (!best || score < best.score) best = { off: c, t: d, score };
  }
  // or one filled band about t wide
  for (const r of runs) {
    const d = r.o1 - r.o0;
    if (d < t * 0.55 || d > t * 1.6 + 4) continue;
    const c = (r.o0 + r.o1) / 2, score = Math.abs(c) + Math.abs(d - t) * 0.5;
    if (!best || score < best.score) best = { off: c, t: d, score };
  }
  return best && Math.abs(best.off) <= reach ? best : null;
}

/** Along a wall line, where its faces stop (a door or window gap) round a rough centre: [s0, s1] along a-b, or null. */
function gapAlong(gray, w, h, a, b, t, s, width) {
  const L = Math.hypot(b.x - a.x, b.y - a.y), u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L }, n = { x: -u.y, y: u.x };
  const at = (q, o) => { const x = a.x + u.x * q + n.x * o, y = a.y + u.y * q + n.y * o, xi = Math.round(x), yi = Math.round(y); return xi < 0 || yi < 0 || xi >= w || yi >= h ? 255 : gray[yi * w + xi]; };
  // the darkest of a few pixels across each face (lines drawn with a little width, or a little off)
  const face = (q, side) => { let m = 255; for (let o = -1.5; o <= 1.5; o += 0.5) m = Math.min(m, at(q, side * t / 2 + o)); return m; };
  const solid = q => Math.max(face(q, 1), face(q, -1)) < 128 || at(q, 0) < 100 && at(q, t / 4) < 100;   // both faces drawn, or a filled wall
  const from = Math.max(0, s - width), to = Math.min(L, s + width);
  // the open run nearest the rough centre
  let best = null;
  for (let q = from; q <= to;) {
    if (solid(q)) { q += 0.5; continue; }
    let r = q; while (r <= to && !solid(r)) r += 0.5;
    const run = [q, Math.min(r, L)], d = s < run[0] ? run[0] - s : s > run[1] ? s - run[1] : 0;
    if (run[1] - run[0] >= width * 0.5 && (!best || d < best.d)) best = { run, d };
    q = r + 0.5;
  }
  if (!best || best.d > width * 0.5 || best.run[1] - best.run[0] > width * 1.6) return null;
  // a jamb line across the wall at each end: the opening's edge is the middle of that line, not its inner edge
  const jamb = (q, dir) => { let k = q + dir * 0.5, n = 0; while (n < 8 && at(k, 0) < 128) { k += dir * 0.5; n++; } return n > 0 && n < 8 ? q + (dir * n * 0.5) / 2 : q; };
  return [jamb(best.run[0], -1), jamb(best.run[1], 1)];
}

// ------------------------------------------------------------------ the tidy-up
/**
 * reading: Ollic AI's answer (pixels, y down). opts: { w, h, gray?, toModel(u, v) -> {x, y} mm, mmPerPx,
 * wallTypes, doorTypes, windowTypes }. Returns { walls, curved, openings, columns, rooms, issues, newTypes, stats, dims }.
 */
export function tidyReading(reading, opts) {
  const { w, h, gray = null, toModel, mmPerPx, wallTypes = [], doorTypes = [], windowTypes = [] } = opts;
  const reach = 8;   // how far (pixels) a wall may move onto the picture's lines
  const issues = [];
  // 1. walls, snapped to the picture where it shows them
  let W = (reading.walls || []).map((r, i) => ({ a: { x: r.x1, y: r.y1 }, b: { x: r.x2, y: r.y2 }, t: Math.max(1, r.thickness), src: i }))
    .filter(x => len(sub(x.b, x.a)) >= 2);
  // 2. square (first, so the snap looks along the true line): within 3 degrees of across or down, exactly so (turned about its middle)
  for (const x of W) {
    const d = sub(x.b, x.a), L = len(d), th = Math.atan2(d.y, d.x), q = Math.round(th / (Math.PI / 2)) * (Math.PI / 2);
    if (Math.abs(th - q) <= 3 * DEG) { const m = { x: (x.a.x + x.b.x) / 2, y: (x.a.y + x.b.y) / 2 }, c = Math.cos(q), s = Math.sin(q); x.a = { x: m.x - c * L / 2, y: m.y - s * L / 2 }; x.b = { x: m.x + c * L / 2, y: m.y + s * L / 2 }; }
    x.th = Math.atan2(x.b.y - x.a.y, x.b.x - x.a.x);
  }
  // then onto the picture where it shows the wall
  if (gray) for (const x of W) {
    const s = snapWall(gray, w, h, x.a, x.b, x.t, reach);
    if (!s) continue;
    const L = len(sub(x.b, x.a)), n = { x: -(x.b.y - x.a.y) / L, y: (x.b.x - x.a.x) / L };
    x.a = { x: x.a.x + n.x * s.off, y: x.a.y + n.y * s.off }; x.b = { x: x.b.x + n.x * s.off, y: x.b.y + n.y * s.off }; x.t = s.t; x.snapped = true;
  }
  // 3. one line and one thickness per run (pieces of one wall along the same line), joined where they overlap or touch
  const dirOf = x => ({ x: Math.cos(x.th), y: Math.sin(x.th) });
  const runs = [];
  for (const x of W.sort((p, q) => len(sub(q.b, q.a)) - len(sub(p.b, p.a)))) {
    const u = dirOf(x), n = { x: -u.y, y: u.x }, rho = dot(x.a, n);
    const r = runs.find(r => angDiff(r.th, x.th) < 1 * DEG && Math.abs(dot(x.a, r.n) - r.rho) <= Math.max(r.t, x.t) / 2 + 1.5 && Math.abs(r.t - x.t) <= Math.max(r.t, x.t) * 0.5 + 2);
    if (r) r.pieces.push(x); else runs.push({ th: x.th, u, n, rho, t: x.t, pieces: [x] });
  }
  const walls = [];
  for (const r of runs) {
    const Ls = r.pieces.map(p => len(sub(p.b, p.a))), tot = Ls.reduce((s, v) => s + v, 0);
    r.rho = r.pieces.reduce((s, p, i) => s + dot(p.a, r.n) * Ls[i], 0) / tot;
    r.t = median(r.pieces.flatMap((p, i) => Array(Math.max(1, Math.round(Ls[i] / 20))).fill(p.t)));
    const iv = r.pieces.map(p => { const s0 = dot(p.a, r.u), s1 = dot(p.b, r.u); return [Math.min(s0, s1), Math.max(s0, s1)]; }).sort((p, q) => p[0] - q[0]);
    const merged = [];
    for (const i of iv) { const m = merged.at(-1); if (m && i[0] <= m[1] + r.t) m[1] = Math.max(m[1], i[1]); else merged.push([...i]); }
    for (const [s0, s1] of merged) walls.push({ a: { x: r.u.x * s0 + r.n.x * r.rho, y: r.u.y * s0 + r.n.y * r.rho }, b: { x: r.u.x * s1 + r.n.x * r.rho, y: r.u.y * s1 + r.n.y * r.rho }, t: r.t, th: r.th, u: r.u, n: r.n });
  }
  // 4. corners: each end moves to where its centre line meets another wall's (L, T and X), when that is near
  const meet = (p, q) => {
    const d1 = sub(p.b, p.a), d2 = sub(q.b, q.a), den = d1.x * d2.y - d1.y * d2.x;
    if (Math.abs(den) < 1e-9) return null;
    const e = sub(q.a, p.a), s = (e.x * d2.y - e.y * d2.x) / den, v = (e.x * d1.y - e.y * d1.x) / den;
    return { P: { x: p.a.x + d1.x * s, y: p.a.y + d1.y * s }, s, v };
  };
  const moves = [];
  for (const [i, x] of walls.entries()) for (const key of ["a", "b"]) {
    let best = null;
    for (const [j, y] of walls.entries()) {
      if (i === j || angDiff(x.th, y.th) < 20 * DEG) continue;
      const m = meet(x, y); if (!m) continue;
      const tol = Math.max(x.t, y.t) / 2 + reach + 2, Ly = len(sub(y.b, y.a));
      const d = len(sub(m.P, x[key]));
      if (d > tol + y.t / 2) continue;
      if (m.v * Ly < -tol || (m.v - 1) * Ly > tol) continue;   // the other wall reaches (or nearly reaches) the meeting point
      // the end must move along its own wall (not across it)
      if (!best || d < best.d) best = { d, P: m.P, j, v: m.v, Ly };
    }
    if (best) moves.push({ i, key, P: best.P, j: best.j, v: best.v, Ly: best.Ly });
  }
  for (const m of moves) walls[m.i][m.key] = m.P;
  // the other wall reaches the corner too (an L: both ends meet)
  for (const m of moves) { const y = walls[m.j]; if (m.v < 0.5 && len(sub(y.a, m.P)) <= y.t + reach * 2) y.a = m.P; else if (m.v >= 0.5 && len(sub(y.b, m.P)) <= y.t + reach * 2) y.b = m.P; }

  // 5. into millimetres
  const T = p => toModel(p.x, p.y), R3 = v => Math.round(v * 1000) / 1000, RP = p => ({ x: R3(p.x), y: R3(p.y) });
  let mw = walls.map(x => ({ a: T(x.a), b: T(x.b), thickness: x.t * mmPerPx, px: x })).filter(x => len(sub(x.b, x.a)) >= 50);
  // the outside on the left (walls run clockwise round the building)
  let cx = 0, cy = 0, tl = 0;
  for (const x of mw) { const L = len(sub(x.b, x.a)); cx += ((x.a.x + x.b.x) / 2) * L; cy += ((x.a.y + x.b.y) / 2) * L; tl += L; }
  cx /= tl || 1; cy /= tl || 1;
  mw = mw.map(x => { const d = sub(x.b, x.a), L = len(d), rev = (-(d.y / L)) * (cx - x.a.x) + (d.x / L) * (cy - x.a.y) > 0; return rev ? { ...x, a: x.b, b: x.a } : x; });

  // 6. doors and windows: onto the nearest wall, then onto the gap the picture shows
  const openings = [];
  const place = (o, kind) => {
    const c = T({ x: o.x, y: o.y });
    let best = null;
    for (const [k, x] of mw.entries()) {
      const d = sub(x.b, x.a), L = len(d), u = { x: d.x / L, y: d.y / L }, s = dot(sub(c, x.a), u), off = Math.abs(dot(sub(c, x.a), { x: -u.y, y: u.x }));
      if (s < -50 || s > L + 50 || off > x.thickness / 2 + reach * mmPerPx * 1.5) continue;
      if (!best || off < best.off) best = { k, off, s, u, L };
    }
    if (!best) { issues.push({ kind: "opening", text: `A ${kind} Ollic AI saw is not on any wall: left out.`, at: c }); return; }
    const x = mw[best.k];
    let s = best.s, width = o.width * mmPerPx;
    // its gap in the picture (along the wall in pixels), when the picture shows one
    if (gray) {
      const pa = x.px.a, pb = x.px.b, Lp = len(sub(pb, pa)), up = { x: (pb.x - pa.x) / Lp, y: (pb.y - pa.y) / Lp };
      const sp = dot(sub({ x: o.x, y: o.y }, pa), up), g = gapAlong(gray, w, h, pa, pb, x.px.t, sp, o.width);
      if (g) {
        const g0 = T({ x: pa.x + up.x * g[0], y: pa.y + up.y * g[0] }), g1 = T({ x: pa.x + up.x * g[1], y: pa.y + up.y * g[1] });
        const s0 = dot(sub(g0, x.a), best.u), s1 = dot(sub(g1, x.a), best.u);
        if (Math.abs(Math.abs(s1 - s0) - width) <= width * 0.4) { s = (s0 + s1) / 2; width = Math.abs(s1 - s0); }
      }
    }
    s = Math.max(width / 2, Math.min(best.L - width / 2, s));
    const out = { wall: best.k, kind, at: R3(s), width: Math.round(width), style: o.style || (kind === "door" ? "single" : "casement"), flipFacing: false, flipHand: false };
    if (kind === "door" && o.hinge && o.into) {
      const n = { x: -best.u.y, y: best.u.x }, hm = T(o.hinge), im = T(o.into);
      const hingeAtLow = dot(sub(hm, x.a), best.u) < s, side = Math.sign(dot(sub(im, T({ x: o.x, y: o.y })), n)) || 1;
      out.flipFacing = side < 0; out.flipHand = !hingeAtLow;
    }
    if (kind === "door" && o.style === "opening") out.style = "single";
    openings.push(out);
  };
  for (const o of reading.doors || []) place(o, "door");
  for (const o of reading.windows || []) place(o, "window");

  // 7. types: the nearest within the tolerance (15 mm for walls, 25 mm for doors and windows), else a new one
  const newTypes = { walls: [], doors: [], windows: [] };
  const pick = (list, value, tol, style, kind) => {
    const fit = list.filter(t => !style || (t.style || (kind === "window" ? "casement" : "single")) === style).map(t => ({ t, d: Math.abs((kind === "wall" ? t.thickness : t.width) - value) })).sort((p, q) => p.d - q.d)[0];
    if (fit && fit.d <= tol) return { typeId: fit.t.id };
    const v = Math.round(value / 5) * 5, bag = newTypes[kind === "wall" ? "walls" : kind === "door" ? "doors" : "windows"];
    let nt = bag.find(x => Math.abs(x.value - v) <= 5 && x.style === style);
    if (!nt) { nt = { value: v, style, name: kind === "wall" ? `Wall ${v} mm (imported)` : kind === "door" ? `D ${v} ${style} (imported)` : `W ${v} ${style} (imported)` }; bag.push(nt); }
    return { newType: nt };
  };
  const outWalls = mw.map(x => ({ a: RP(x.a), b: RP(x.b), thickness: Math.round(x.thickness * 10) / 10, ...pick(wallTypes, x.thickness, 15, null, "wall") }));
  for (const o of openings) Object.assign(o, pick(o.kind === "door" ? doorTypes : windowTypes, o.width, 25, o.style, o.kind));
  // columns: round ones as round columns; square ones as a short wall as wide as it is long
  const columns = [];
  for (const c of reading.columns || []) {
    const p = T({ x: c.x, y: c.y }), d = Math.round(c.size * mmPerPx);
    if (d < 100 || d > 1200) continue;
    if (c.round) columns.push({ c: RP(p), d });
    else outWalls.push({ a: RP({ x: p.x - d / 2, y: p.y }), b: RP({ x: p.x + d / 2, y: p.y }), thickness: d, column: true, ...pick(wallTypes, d, 15, null, "wall") });
  }
  const rooms = (reading.rooms || []).map(r => ({ text: r.name, p: RP(T({ x: r.x, y: r.y })) }));
  // dimensions, in mm, for the check
  const dims = (reading.dimensions || []).map(d => ({ text: d.text, value: d.value_mm, a: T({ x: d.x1, y: d.y1 }), b: T({ x: d.x2, y: d.y2 }) }));
  for (const x of outWalls) { const L = len(sub(x.b, x.a)); if (L < 300 && !x.column) issues.push({ kind: "short", text: `A wall only ${Math.round(L)} mm long.`, at: { x: (x.a.x + x.b.x) / 2, y: (x.a.y + x.b.y) / 2 } }); }
  const lengthOf = x => len(sub(x.b, x.a));
  const stats = { walls: outWalls.length, curved: 0, doors: openings.filter(o => o.kind === "door").length, windows: openings.filter(o => o.kind === "window").length, columns: columns.length + outWalls.filter(x => x.column).length,
    snapped: walls.length ? W.filter(x => x.snapped).length / W.length : 0,
    byThickness: Object.entries(outWalls.filter(x => !x.column).reduce((m, x) => { const k = Math.round(x.thickness); m[k] = (m[k] || 0) + lengthOf(x); return m; }, {})).map(([t, L]) => ({ thickness: +t, length: L })).sort((p, q) => q.length - p.length) };
  return { walls: outWalls, curved: [], openings, columns, rooms, issues, newTypes, stats, dims };
}

// ------------------------------------------------------------------ the written dimensions
/**
 * Each written dimension against the walls (mm): its two ends are taken to the nearest wall face or centre line
 * across it (within 300 mm), and the span between them is measured. Returns [{ text, value, measured, off, axis,
 * fa, fb, at }]; off is the error as a fraction (0.02 = 2%).
 */
export function measureDimensions(walls, dims) {
  const out = [];
  for (const [i, d] of (dims || []).entries()) {
    const v = sub(d.b, d.a), L = len(v); if (L < 1) continue;
    const ax = Math.abs(v.x) >= Math.abs(v.y) ? "x" : "y";
    if (Math.min(Math.abs(v.x), Math.abs(v.y)) / L > Math.sin(3 * DEG)) continue;   // only dimensions along x or y
    const feats = [];
    for (const w of walls) {
      const dw = sub(w.b, w.a), Lw = len(dw); if (Lw < 1) continue;
      const across = ax === "x" ? Math.abs(dw.x) / Lw < 0.05 : Math.abs(dw.y) / Lw < 0.05;   // the wall runs across the dimension
      if (!across) continue;
      const c = ax === "x" ? (w.a.x + w.b.x) / 2 : (w.a.y + w.b.y) / 2, t = w.thickness / 2;
      feats.push(c - t, c, c + t);
    }
    const near = q => { let best = null; for (const f of feats) if (Math.abs(f - q) <= 300 && (best == null || Math.abs(f - q) < Math.abs(best - q))) best = f; return best; };
    const qa = ax === "x" ? d.a.x : d.a.y, qb = ax === "x" ? d.b.x : d.b.y, fa = near(qa), fb = near(qb);
    if (fa == null || fb == null || fa === fb) continue;
    const measured = Math.abs(fb - fa);
    out.push({ i, text: d.text, value: d.value, measured, off: (measured - d.value) / d.value, axis: ax, fa: Math.min(fa, fb), fb: Math.max(fa, fb), at: { x: (d.a.x + d.b.x) / 2, y: (d.a.y + d.b.y) / 2 } });
  }
  return out;
}

/**
 * Fit to a written dimension: everything between its two ends is stretched along its line so the span is met, and
 * everything beyond moves with it (right angles kept: only x, or only y, changes). Returns the function for a point.
 */
export function fitFunction(m) {
  const k = m.value / m.measured, delta = m.value - m.measured, key = m.axis;
  return p => {
    const q = p[key];
    const nq = q <= m.fa ? q : q >= m.fb ? q + delta : m.fa + (q - m.fa) * k;
    return { ...p, [key]: nq };
  };
}
