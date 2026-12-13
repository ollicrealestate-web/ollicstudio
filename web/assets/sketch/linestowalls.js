// Lines to walls: a CAD drawing's lines (millimetres) become Sketch walls, doors, windows and columns. Pure geometry,
// used for DXF and for PDFs made by CAD programs. Nothing is guessed from pictures here: every wall is a pair of
// parallel face lines, every opening is found from what is drawn in it.
//
//   linesToWalls({ segs, arcs, inserts, texts }, { roles, wallTypes, doorTypes, windowTypes, region }) -> {
//     walls: [{ a, b, thickness, typeId | newType }], openings: [{ wall (index), kind, at (mm from a), width, style,
//     typeId | newType, flipFacing, flipHand }], columns: [{ c, d }], newTypes: { walls, doors, windows },
//     rooms: [{ text, p }], issues: [{ kind, text, at }], stats }
//
// The steps:
//   1. Wall lines (by layer role, or every line when the drawing has no layers worth naming) are gathered into runs:
//      lines on the same straight line, touching or overlapping, become one run of intervals.
//   2. Faces: two runs parallel within 0.5 degrees, 50 to 500 mm apart, are a wall where they overlap. The longest
//      overlaps are taken first and claim their lines, so a window's glass lines cannot pass for a thin wall.
//   3. Pieces on the same centreline with the same thickness are joined across a gap when the gap is an opening
//      (a door swing, glass lines, a door or window block) or another wall passes through it (a T or a cross).
//   4. Openings: in the gaps, and between jamb lines across a wall whose faces run on (windows drawn with sills).
//   5. Corners: centrelines are extended or cut back to meet (L, T and X joints).
//   6. Walls run with the building's outside on their left, as Sketch draws them (clockwise).

const DEG = Math.PI / 180;
const ANG_RUN = 0.05 * DEG;          // lines on the same straight line
const OFF_RUN = 0.6;                 // mm
const ANG_PAIR = 0.5 * DEG;          // the two faces of a wall
const T_MIN = 50, T_MAX = 500;       // wall thickness
const MIN_PIECE = 300, MIN_NIB = 100;
const MAX_GAP = 3600;                // the widest opening joined across
const TYPE_TOL = { wall: 15, door: 25, window: 25 };

// ------------------------------------------------------------------ small geometry
const sub = (p, q) => ({ x: p.x - q.x, y: p.y - q.y });
const dot = (p, q) => p.x * q.x + p.y * q.y;
/** A line by its direction angle (0 to pi) and its offset from the origin; t runs along it. */
function lineOf(a, b) {
  let th = Math.atan2(b.y - a.y, b.x - a.x);
  if (th < 0) th += Math.PI;
  if (th >= Math.PI - ANG_RUN / 2) th -= Math.PI;
  const c = Math.cos(th), s = Math.sin(th);
  const rho = -s * a.x + c * a.y, t0 = c * a.x + s * a.y, t1 = c * b.x + s * b.y;
  return { th, rho, t0: Math.min(t0, t1), t1: Math.max(t0, t1) };
}
const at = (th, rho, t) => ({ x: Math.cos(th) * t - Math.sin(th) * rho, y: Math.sin(th) * t + Math.cos(th) * rho });
const tOf = (th, p) => Math.cos(th) * p.x + Math.sin(th) * p.y;
const rhoOf = (th, p) => -Math.sin(th) * p.x + Math.cos(th) * p.y;
const angDiff = (a, b) => { let d = Math.abs(a - b) % Math.PI; return Math.min(d, Math.PI - d); };

/** Intervals: sorted, merged when they touch (within tol). */
function union(list, tol = 1) {
  const s = list.filter(i => i[1] - i[0] > 1e-6).sort((p, q) => p[0] - q[0]), out = [];
  for (const i of s) { const l = out.at(-1); if (l && i[0] <= l[1] + tol) l[1] = Math.max(l[1], i[1]); else out.push([i[0], i[1]]); }
  return out;
}
function intersect(A, B) {
  const out = []; let i = 0, j = 0;
  while (i < A.length && j < B.length) {
    const lo = Math.max(A[i][0], B[j][0]), hi = Math.min(A[i][1], B[j][1]);
    if (hi > lo) out.push([lo, hi]);
    if (A[i][1] < B[j][1]) i++; else j++;
  }
  return out;
}
function minus(A, B) {
  let out = A.map(i => [...i]);
  for (const [b0, b1] of B) out = out.flatMap(([a0, a1]) => (b1 <= a0 || b0 >= a1 ? [[a0, a1]] : [...(b0 > a0 ? [[a0, b0]] : []), ...(b1 < a1 ? [[b1, a1]] : [])]));
  return out;
}
const len = I => I.reduce((n, i) => n + i[1] - i[0], 0);

// ------------------------------------------------------------------ roles
export const ROLES = ["walls", "doors", "windows", "columns", "dimensions", "text", "furniture", "grid", "other", "ignore"];
const ROLE_GUESS = [
  ["walls", /(^|[-_ ])(a[-_ ]?)?(wall|walls|wal|blk|block|blockwork|mur|masonry|partition|ptn)([-_ ]|$)|^a-wall|wall/i],
  ["doors", /(^|[-_ ])(a[-_ ]?)?(door|doors|dr|drs)([-_ ]|$)|door/i],
  ["windows", /(^|[-_ ])(a[-_ ]?)?(win|wind|window|windows|glaz|glazing|wdw)([-_ ]|$)|window|glaz/i],
  ["columns", /(^|[-_ ])(a[-_ ]?)?(col|cols|column|columns|pillar|s-cols?)([-_ ]|$)|column/i],
  ["dimensions", /dim|anno|dimension/i],
  ["text", /text|txt|label|room[-_ ]?name|title|notes?$/i],
  ["furniture", /furn|fur$|equip|fixt|sanit|plumb|kitchen|appl|bed|sofa|car|tree|plant|land|hatch|patt|pattern|tile|floor[-_ ]?pat/i],
  ["grid", /grid|axis|axes|centre[-_ ]?line|center[-_ ]?line/i],
  ["ignore", /^defpoints$|viewport|vport|frame|border|title[-_ ]?block|sheet/i],
];
/** A role for each layer from its name (the user can change any before importing). */
export function guessRoles(layers) {
  const out = {};
  for (const l of layers) out[l.name] = (ROLE_GUESS.find(([, re]) => re.test(l.name)) || ["other"])[0];
  return out;
}
const DOOR_BLOCK = /door|^dr[-_\d ]|[-_ ]dr$|^d\d/i, WINDOW_BLOCK = /window|^win|^wdw|^w\d|glaz/i;

// ------------------------------------------------------------------ a grid of boxes, to find what is near quickly
class Grid {
  constructor(cell = 2000) { this.cell = cell; this.map = new Map(); }
  key(i, j) { return i * 1000003 + j; }
  add(item, b) {
    const c = this.cell;
    for (let i = Math.floor(b.x0 / c); i <= Math.floor(b.x1 / c); i++) for (let j = Math.floor(b.y0 / c); j <= Math.floor(b.y1 / c); j++) {
      const k = this.key(i, j); let l = this.map.get(k); if (!l) this.map.set(k, (l = [])); l.push(item);
    }
  }
  query(b) {
    const c = this.cell, out = new Set();
    for (let i = Math.floor(b.x0 / c); i <= Math.floor(b.x1 / c); i++) for (let j = Math.floor(b.y0 / c); j <= Math.floor(b.y1 / c); j++) for (const it of this.map.get(this.key(i, j)) || []) out.add(it);
    return out;
  }
}
const boxPts = (...ps) => ({ x0: Math.min(...ps.map(p => p.x)), y0: Math.min(...ps.map(p => p.y)), x1: Math.max(...ps.map(p => p.x)), y1: Math.max(...ps.map(p => p.y)) });
const grow = (b, m) => ({ x0: b.x0 - m, y0: b.y0 - m, x1: b.x1 + m, y1: b.y1 + m });

// ------------------------------------------------------------------ the conversion
export function linesToWalls(drawing, opts = {}) {
  const { roles = {}, wallTypes = [], doorTypes = [], windowTypes = [], region = null, onProgress } = opts;
  const inRegion = p => !region || (p.x >= region.x0 && p.x <= region.x1 && p.y >= region.y0 && p.y <= region.y1);
  const role = layer => roles[layer] || "other";
  const anyWallLayer = Object.values(roles).includes("walls");
  const isOpeningBlock = b => b && (DOOR_BLOCK.test(b) || WINDOW_BLOCK.test(b));
  const wallish = s => {
    const r = role(s.layer);
    if (["ignore", "dimensions", "text", "furniture", "grid", "doors", "windows"].includes(r)) return false;
    if (isOpeningBlock(s.block)) return false;
    return anyWallLayer ? r === "walls" || r === "columns" : true;
  };
  const marks = s => !["ignore", "dimensions", "text", "grid", "furniture"].includes(role(s.layer));   // what can show an opening
  const segs = drawing.segs.filter(s => (inRegion(s.a) || inRegion(s.b)) && Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y) > 1);
  const arcs = (drawing.arcs || []).filter(a => inRegion(a.c));
  const inserts = (drawing.inserts || []).filter(i => i.box && inRegion({ x: (i.box.x0 + i.box.x1) / 2, y: (i.box.y0 + i.box.y1) / 2 }));
  const issues = [];
  const progress = f => onProgress?.(f);

  // what can show an opening, by place: lines (with their line), arcs, blocks
  const markLines = segs.filter(marks).map(s => ({ s, l: lineOf(s.a, s.b) })), lineGrid = new Grid();
  for (const m of markLines) lineGrid.add(m, boxPts(m.s.a, m.s.b));
  const markArcs = arcs.filter(marks), arcGrid = new Grid();
  for (const a of markArcs) arcGrid.add(a, { x0: a.c.x, y0: a.c.y, x1: a.c.x, y1: a.c.y });
  const blockGrid = new Grid();
  for (const i of inserts) blockGrid.add(i, i.box);

  // 1. runs: lines on the same straight line, by direction then offset (sorted, so this is quick)
  const lines = segs.filter(wallish).map(s => lineOf(s.a, s.b)).sort((p, q) => p.th - q.th);
  const runs = [];
  for (let i = 0; i < lines.length;) {
    let j = i; while (j < lines.length && lines[j].th - lines[i].th < ANG_RUN) j++;
    const same = lines.slice(i, j).sort((p, q) => p.rho - q.rho);
    for (let k = 0; k < same.length;) {
      let m = k; const iv = [];
      while (m < same.length && same[m].rho - same[k].rho < OFF_RUN) { iv.push([same[m].t0, same[m].t1]); m++; }
      const th = same.slice(k, m).reduce((a, l) => a + l.th, 0) / (m - k), rho = same.slice(k, m).reduce((a, l) => a + l.rho, 0) / (m - k);
      runs.push({ th, rho, iv: union(iv), claimed: [] });
      k = m;
    }
    i = j;
  }
  progress(0.2);

  // families: runs within half a degree of each other, sorted by offset (a wall's two faces are in one family)
  runs.sort((p, q) => p.th - q.th);
  const fams = [];
  for (const r of runs) { const f = fams.at(-1); if (f && r.th - f.th0 <= ANG_PAIR) { f.runs.push(r); f.th1 = r.th; } else fams.push({ th0: r.th, th1: r.th, runs: [r] }); }
  for (const f of fams) { f.runs.sort((p, q) => p.rho - q.rho); f.th = f.runs.reduce((a, r) => a + r.th, 0) / f.runs.length; for (const r of f.runs) r.fam = f; }
  /** runs of the family along a direction, with offsets between lo and hi */
  const famOf = th => fams.find(f => angDiff(f.th, th) <= ANG_PAIR + 1e-9 || (th >= f.th0 - 1e-9 && th <= f.th1 + 1e-9));
  const between = (f, lo, hi) => { const out = []; if (!f) return out; let a = 0, b = f.runs.length; while (a < b) { const m = (a + b) >> 1; if (f.runs[m].rho < lo) a = m + 1; else b = m; } for (let k = a; k < f.runs.length && f.runs[k].rho <= hi; k++) out.push(f.runs[k]); return out; };

  // 2. faces in pairs; longest overlaps first
  const cands = [];
  for (const f of fams) {
    const R = f.runs;
    for (let x = 0; x < R.length; x++) for (let y = x + 1; y < R.length && R[y].rho - R[x].rho <= T_MAX; y++) {
      const A = R[x], B = R[y], d = B.rho - A.rho;
      if (d < T_MIN || angDiff(A.th, B.th) > ANG_PAIR) continue;
      const ov = intersect(A.iv, B.iv), total = len(ov);
      if (total >= MIN_NIB) cands.push({ A, B, d, total, ov });
    }
  }
  cands.sort((p, q) => q.total - p.total || p.d - q.d);
  const pieces = [];
  for (const c of cands) {
    let free = minus(minus(c.ov, c.A.claimed), c.B.claimed).filter(i => i[1] - i[0] >= MIN_NIB);
    if (!free.length) continue;
    const claim = free.map(i => [...i]);   // the faces are this wall's all along, windows included
    // a line running along between the two faces (a window's glass, a sliding leaf) leaves the wall either side of it
    for (const m of between(c.A.fam, c.A.rho + 2, c.B.rho - 2)) free = minus(free, m.iv);
    free = free.filter(i => i[1] - i[0] >= MIN_NIB);
    for (const f of free) pieces.push({ th: (c.A.th + c.B.th) / 2, rho: (c.A.rho + c.B.rho) / 2, d: c.d, t0: f[0], t1: f[1] });
    c.A.claimed = union([...c.A.claimed, ...claim], 0.01);
    c.B.claimed = union([...c.B.claimed, ...claim], 0.01);
  }
  progress(0.45);

  // 3. pieces on one centreline, joined across openings and junctions
  pieces.sort((u, v) => u.th - v.th || u.rho - v.rho || u.t0 - v.t0);
  const groups = [];
  for (const p of pieces) {
    const g = groups.length && groups.slice(-24).find(x => angDiff(x.th, p.th) < ANG_PAIR && Math.abs(x.rho - p.rho) < 3 && Math.abs(x.d - p.d) < 6);
    if (g) g.pieces.push(p); else groups.push({ th: p.th, rho: p.rho, d: p.d, pieces: [p] });
  }
  const pieceGrid = new Grid();
  for (const p of pieces) pieceGrid.add(p, boxPts(at(p.th, p.rho, p.t0), at(p.th, p.rho, p.t1)));
  const stretchBox = (g, t0, t1, m) => grow(boxPts(at(g.th, g.rho - g.d / 2, t0), at(g.th, g.rho + g.d / 2, t1), at(g.th, g.rho - g.d / 2, t1), at(g.th, g.rho + g.d / 2, t0)), m);
  // what is drawn inside a stretch of wall [t0, t1]: arcs (door swings), lines along it (glass), blocks
  function inside(g, t0, t1) {
    const h = g.d / 2, w = t1 - t0, box = stretchBox(g, t0, t1, 60);
    const swings = [...arcGrid.query(box)].filter(a => {
      const t = tOf(g.th, a.c), o = rhoOf(g.th, a.c) - g.rho;
      return Math.min(Math.abs(t - t0), Math.abs(t - t1), Math.abs(t - (t0 + t1) / 2) * (a.r < 0.6 * w ? 1 : 1e9)) < 40 && Math.abs(Math.abs(o) - h) < 40 + h * 0.3 && a.r > 0.3 * w && a.r < 1.15 * w && Math.abs(a.sweep) < Math.PI * 0.75;
    });
    const along = [...lineGrid.query(box)].filter(({ l }) => angDiff(l.th, g.th) < 1 * DEG).map(({ s }) => {
      const o = rhoOf(g.th, { x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 }) - g.rho;
      const a = tOf(g.th, s.a), b = tOf(g.th, s.b), lo = Math.max(Math.min(a, b), t0), hi = Math.min(Math.max(a, b), t1);
      return { o, cover: hi > lo ? (hi - lo) / w : 0, lo, hi };
    }).filter(x => x.cover > 0.2 && Math.abs(x.o) < h - 4);
    const blocks = [...blockGrid.query(grow(box, 600))].filter(i => {
      const c = { x: (i.box.x0 + i.box.x1) / 2, y: (i.box.y0 + i.box.y1) / 2 }, t = tOf(g.th, c), o = rhoOf(g.th, c) - g.rho;
      return t > t0 - 50 && t < t1 + 50 && Math.abs(o) < Math.max(h + 600, w);
    }).map(i => ({ i, kind: role(i.layer) === "doors" || DOOR_BLOCK.test(i.name) ? "door" : role(i.layer) === "windows" || WINDOW_BLOCK.test(i.name) ? "window" : null })).filter(x => x.kind);
    return { swings, along, blocks };
  }
  // does another wall pass through a gap (a T or a cross)?
  const crossing = (g, t0, t1) => [...pieceGrid.query(stretchBox(g, t0, t1, T_MAX))].some(p => {
    if (angDiff(p.th, g.th) < 20 * DEG) return false;
    const A = at(p.th, p.rho, p.t0), B = at(p.th, p.rho, p.t1);
    const ta = tOf(g.th, A), tb = tOf(g.th, B), oa = rhoOf(g.th, A) - g.rho, ob = rhoOf(g.th, B) - g.rho;
    const near = Math.min(Math.abs(oa), Math.abs(ob)) <= g.d / 2 + p.d / 2 + 5 || oa * ob < 0;
    return near && Math.max(ta, tb) >= t0 - p.d && Math.min(ta, tb) <= t1 + p.d && Math.abs(t1 - t0 - p.d) < Math.max(30, p.d * 0.25);
  });
  const walls = [];
  for (const g of groups) {
    g.pieces.sort((u, v) => u.t0 - v.t0);
    let cur = { ...g, t0: g.pieces[0].t0, t1: g.pieces[0].t1, gaps: [] };
    const flush = () => { if (cur.t1 - cur.t0 >= MIN_NIB) walls.push(cur); };
    for (let k = 1; k < g.pieces.length; k++) {
      const p = g.pieces[k], gap = p.t0 - cur.t1;
      if (gap <= 2) { cur.t1 = Math.max(cur.t1, p.t1); continue; }
      const what = gap <= MAX_GAP ? inside(g, cur.t1, p.t0) : null;
      if (what && (what.swings.length || what.along.length || what.blocks.length)) { cur.gaps.push({ t0: cur.t1, t1: p.t0, what }); cur.t1 = p.t1; }
      else if (gap <= T_MAX + 30 && crossing(g, cur.t1, p.t0)) cur.t1 = p.t1;
      else {
        if (gap <= MAX_GAP && gap >= 500) issues.push({ kind: "gap", text: `A gap of ${Math.round(gap)} mm in a wall with no door or window drawn in it: left open.`, at: at(g.th, g.rho, (cur.t1 + p.t0) / 2) });
        flush(); cur = { ...g, t0: p.t0, t1: p.t1, gaps: [] };
      }
    }
    flush();
  }
  // a thin "wall" lying inside a thicker one along its line (a sliding door's leaves, a window's frame) is part of it
  for (let i = walls.length - 1; i >= 0; i--) {
    const v = walls[i];
    const host = walls.some(w => w !== v && w.d > v.d + 2 && angDiff(w.th, v.th) < ANG_PAIR && Math.abs(w.rho - v.rho) + v.d / 2 <= w.d / 2 + 2 && v.t0 >= w.t0 - 2 && v.t1 <= w.t1 + 2);
    if (host) walls.splice(i, 1);
  }
  progress(0.6);

  // 4. openings: in the gaps, and between jamb lines where the faces run on (windows drawn with sills)
  const faceCover = (w, side, t0, t1) => {
    const f = famOf(w.th), target = w.rho + side * w.d / 2;
    return len(intersect(union(between(f, target - 3, target + 3).flatMap(r => r.iv)), [[t0, t1]])) / Math.max(1, t1 - t0);
  };
  const facesDrawn = (w, t0, t1) => Math.min(faceCover(w, 1, t0, t1), faceCover(w, -1, t0, t1));
  const openings = [];
  for (const [wi, w] of walls.entries()) {
    const found = [];
    for (const gp of w.gaps) found.push(classify(w, gp.t0, gp.t1, gp.what, facesDrawn(w, gp.t0, gp.t1) < 0.5));
    const h = w.d / 2;
    const jambs = [...lineGrid.query(stretchBox(w, w.t0, w.t1, 10))].filter(({ l }) => angDiff(l.th, w.th) > 88.5 * DEG).map(({ s }) => {
      const ta = tOf(w.th, s.a), tb = tOf(w.th, s.b), oa = rhoOf(w.th, s.a) - w.rho, ob = rhoOf(w.th, s.b) - w.rho;
      return { t: (ta + tb) / 2, ok: Math.abs(ta - tb) < 2 && Math.min(oa, ob) <= -h + 3 && Math.max(oa, ob) >= h - 3 && Math.min(oa, ob) >= -h - 60 && Math.max(oa, ob) <= h + 60 };
    }).filter(j => j.ok && j.t > w.t0 + 1 && j.t < w.t1 - 1).map(j => j.t).sort((p, q) => p - q);
    const js = jambs.filter((t, k) => k === 0 || t - jambs[k - 1] > 2);
    for (let k = 0; k + 1 < js.length; k++) {
      const t0 = js[k], t1 = js[k + 1];
      if (t1 - t0 < 300 || t1 - t0 > MAX_GAP) continue;
      if (found.some(o => o && o.t0 < t1 - 1 && o.t1 > t0 + 1)) continue;
      // the faces run on across: a window (glass lines or a window block), never a door
      const what = inside(w, t0, t1);
      if (what.along.length || what.blocks.some(b => b.kind === "window")) { const o = classify(w, t0, t1, { ...what, swings: [], blocks: what.blocks.filter(b => b.kind === "window") }, false); if (o?.kind === "window") found.push(o); }
    }
    for (const o of found) if (o) openings.push({ ...o, wall: wi });
  }
  function classify(w, t0, t1, what, open) {   // open: the wall's faces are not drawn across (a door, not a window)
    const W = t1 - t0, h = w.d / 2;
    const swing = what.swings.filter(a => Math.abs(a.r - W) < 0.12 * W), halves = what.swings.filter(a => Math.abs(a.r - W / 2) < 0.12 * W);
    const block = what.blocks[0]?.kind;
    const full = what.along.filter(x => x.cover > 0.85), part = what.along.filter(x => x.cover <= 0.85 && x.cover > 0.3);
    const base = { t0, t1, width: W };
    const face = a => { const o = rhoOf(w.th, a.c) - w.rho, t = tOf(w.th, a.c); return { side: Math.sign(o) || 1, hingeAtLow: Math.abs(t - t0) <= Math.abs(t - t1) }; };
    if (swing.length || halves.length >= 2 || (block === "door" && !full.length)) {
      if (halves.length >= 2 && !swing.length) return { ...base, kind: "door", style: "double", ...face(halves[0]) };
      const a = swing[0];
      return a ? { ...base, kind: "door", style: "single", ...face(a) } : { ...base, kind: "door", style: "single" };
    }
    if (part.length >= 2 && open) return { ...base, kind: "door", style: "sliding" };
    if (full.length || part.length || block === "window") {
      const style = part.length >= 2 && !full.length ? "sliding" : full.length === 1 && Math.abs(full[0].o) < h * 0.1 ? "fixed" : "casement";
      return { ...base, kind: "window", style };
    }
    return null;
  }
  progress(0.75);

  // curved walls: concentric arcs 50 to 500 mm apart, on wall lines
  const wallArcs = arcs.filter(a => wallish(a) && Math.abs(Math.abs(a.sweep) - 2 * Math.PI) > 1e-3 && a.r > 300);
  const curved = [], usedArc = new Set();
  const norm = a => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const span = a => { const s = a.sweep >= 0 ? a.start : a.start + a.sweep; return [norm(s), norm(s) + Math.abs(a.sweep)]; };
  for (let i = 0; i < wallArcs.length; i++) for (let j = i + 1; j < wallArcs.length; j++) {
    const p = wallArcs[i], q = wallArcs[j];
    if (usedArc.has(p) || usedArc.has(q)) continue;
    if (Math.hypot(p.c.x - q.c.x, p.c.y - q.c.y) > 1) continue;
    const d = Math.abs(p.r - q.r);
    if (d < T_MIN || d > T_MAX) continue;
    let [a0, a1] = span(p), [b0, b1] = span(q);
    if (b0 > a1) { b0 -= 2 * Math.PI; b1 -= 2 * Math.PI; } else if (a0 > b1) { a0 -= 2 * Math.PI; a1 -= 2 * Math.PI; }
    const lo = Math.max(a0, b0), hi = Math.min(a1, b1), r = (p.r + q.r) / 2;
    if ((hi - lo) * r < MIN_PIECE) continue;
    curved.push({ c: { ...p.c }, r, start: lo, sweep: hi - lo, thickness: Math.round(d * 10) / 10 });
    usedArc.add(p); usedArc.add(q);
  }

  // 5. corners: each end moves to where its centreline meets another wall's (L, T and X joints)
  const W = walls.map(w => ({ th: w.th, rho: w.rho, d: w.d, a: at(w.th, w.rho, w.t0), b: at(w.th, w.rho, w.t1), t0: w.t0, t1: w.t1 }));
  const wallGrid = new Grid(4000);
  W.forEach((w, i) => wallGrid.add(i, grow(boxPts(w.a, w.b), T_MAX)));
  const meet = (p, q) => {
    const c1 = Math.cos(p.th), s1 = Math.sin(p.th), c2 = Math.cos(q.th), s2 = Math.sin(q.th), den = c1 * s2 - s1 * c2;
    if (Math.abs(den) < 1e-9) return null;
    const P0 = at(p.th, p.rho, 0), Q0 = at(q.th, q.rho, 0), dx = Q0.x - P0.x, dy = Q0.y - P0.y;
    return at(p.th, p.rho, (dx * s2 - dy * c2) / den);
  };
  const moves = [];
  for (const [i, w] of W.entries()) for (const key of ["a", "b"]) {
    let best = null;
    for (const j of wallGrid.query(grow(boxPts(w[key], w[key]), T_MAX))) {
      const v = W[j];
      if (i === j || angDiff(w.th, v.th) < 10 * DEG) continue;
      const P = meet(w, v);
      if (!P) continue;
      const tw = tOf(w.th, P), tEnd = key === "a" ? w.t0 : w.t1, out = key === "a" ? tEnd - tw : tw - tEnd;
      if (out < -w.d / 2 - 5 || out > v.d / 2 + w.d / 2 + 5) continue;
      const tv = tOf(v.th, P);
      if (tv < v.t0 - w.d / 2 - 5 || tv > v.t1 + w.d / 2 + 5) continue;
      const score = Math.abs(out - v.d / 2);
      if (!best || score < best.score) best = { P, score };
    }
    if (best) moves.push({ i, key, P: best.P });
  }
  for (const m of moves) W[m.i][m.key] = m.P;
  const endGrid = new Grid(50), endPts = W.flatMap(w => [w.a, w.b]);
  for (const p of endPts) { const near = [...endGrid.query(grow(boxPts(p, p), 1))].find(q => Math.hypot(q.x - p.x, q.y - p.y) < 1); if (near) { p.x = near.x; p.y = near.y; } else endGrid.add(p, boxPts(p, p)); }
  progress(0.85);

  // 6. directions: the outside on the left (clockwise round the building), and openings measured from a
  let cx = 0, cy = 0, tl = 0;
  for (const w of W) { const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y); cx += ((w.a.x + w.b.x) / 2) * L; cy += ((w.a.y + w.b.y) / 2) * L; tl += L; }
  cx /= tl || 1; cy /= tl || 1;
  const R3 = v => Math.round(v * 1000) / 1000, RP = p => ({ x: R3(p.x), y: R3(p.y) });
  const out = W.map(w => {
    const ux = w.b.x - w.a.x, uy = w.b.y - w.a.y, L = Math.hypot(ux, uy) || 1;
    const reversed = (-(uy / L)) * (cx - w.a.x) + (ux / L) * (cy - w.a.y) > 0;   // the building's middle on the left: run the other way
    return { a: RP(reversed ? w.b : w.a), b: RP(reversed ? w.a : w.b), thickness: Math.round(w.d * 10) / 10, reversed };
  });
  const ops = openings.map(o => {
    const w = out[o.wall], wl = walls[o.wall], dir = w.reversed ? -1 : 1, tA = tOf(wl.th, w.a);
    let flipFacing = false, flipHand = false;
    if (o.kind === "door" && o.side) { flipFacing = o.side * dir < 0; flipHand = dir > 0 ? !o.hingeAtLow : o.hingeAtLow; }
    const out1 = { wall: o.wall, kind: o.kind, at: R3(dir * ((o.t0 + o.t1) / 2 - tA)), width: Math.round(o.width), style: o.style, flipFacing, flipHand };
    // a window's size written beside it ("1200x1200", "W1 1500x1200"): its height
    if (o.kind === "window") {
      const c = at(wl.th, wl.rho, (o.t0 + o.t1) / 2);
      const near = (drawing.texts || []).map(t => ({ t, m: /(\d{3,4})\s*[xX×*]\s*(\d{3,4})/.exec(t.text), d: Math.hypot(t.p.x - c.x, t.p.y - c.y) }))
        .filter(x => x.m && x.d <= 1500 && Math.abs(+x.m[1] - o.width) <= 50).sort((p, q) => p.d - q.d)[0];
      if (near && +near.m[2] >= 300 && +near.m[2] <= 3000) out1.height = +near.m[2];
    }
    return out1;
  });

  // types: the nearest within the tolerance, or a new one
  const newTypes = { walls: [], doors: [], windows: [] };
  const pick = (list, value, tol, style, kind, height = null) => {
    const fit = list.filter(t => (!style || (t.style || (kind === "window" ? "casement" : "single")) === style) && (height == null || Math.abs((t.height || 0) - height) <= 25))
      .map(t => ({ t, d: Math.abs((kind === "wall" ? t.thickness : t.width) - value) })).sort((p, q) => p.d - q.d)[0];
    if (fit && fit.d <= tol) return { typeId: fit.t.id };
    const v = Math.round(value), bag = kind === "wall" ? newTypes.walls : kind === "door" ? newTypes.doors : newTypes.windows;
    let nt = bag.find(x => Math.abs(x.value - v) <= 2 && x.style === style && x.height == height);
    if (!nt) { nt = { value: v, style, ...(height != null ? { height } : {}), name: kind === "wall" ? `Wall ${v} mm (imported)` : kind === "door" ? `D ${v} ${style} (imported)` : `W ${v}${height != null ? `x${height}` : ""} ${style} (imported)` }; bag.push(nt); }
    return { newType: nt };
  };
  for (const w of out) Object.assign(w, pick(wallTypes, w.thickness, TYPE_TOL.wall, null, "wall"));
  for (const w of curved) Object.assign(w, pick(wallTypes, w.thickness, TYPE_TOL.wall, null, "wall"));
  for (const o of ops) Object.assign(o, pick(o.kind === "door" ? doorTypes : windowTypes, o.width, TYPE_TOL[o.kind], o.style, o.kind, o.height ?? null));

  // columns: small circles on wall or column lines that are not part of a wall
  const columns = arcs.filter(a => Math.abs(Math.abs(a.sweep) - 2 * Math.PI) < 1e-3 && a.r * 2 >= 150 && a.r * 2 <= 900 && (anyWallLayer ? ["walls", "columns"].includes(role(a.layer)) : wallish(a)) && !isOpeningBlock(a.block))
    .map(a => ({ c: RP(a.c), d: Math.round(a.r * 2) }))
    .filter((c, i, arr) => arr.findIndex(x => Math.hypot(x.c.x - c.c.x, x.c.y - c.c.y) < 5) === i);

  // room names: words inside the building (not dimensions)
  let rooms = (drawing.texts || []).filter(t => inRegion(t.p) && !["dimensions", "ignore", "grid"].includes(role(t.layer)) && /[a-z]/i.test(t.text) && t.text.length <= 40).map(t => ({ text: t.text, p: t.p }));

  // things to look at
  const env = out.length ? out.reduce((b, w) => ({ x0: Math.min(b.x0, w.a.x, w.b.x), y0: Math.min(b.y0, w.a.y, w.b.y), x1: Math.max(b.x1, w.a.x, w.b.x), y1: Math.max(b.y1, w.a.y, w.b.y) }), { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }) : null;
  if (env) rooms = rooms.filter(t => t.p.x > env.x0 && t.p.x < env.x1 && t.p.y > env.y0 && t.p.y < env.y1);   // inside the building, not the title block
  for (const r of runs) {
    for (const i of minus(r.iv, r.claimed).filter(i => i[1] - i[0] >= 1000)) {
      const mid = at(r.th, r.rho, (i[0] + i[1]) / 2);
      if (!env || mid.x < env.x0 || mid.x > env.x1 || mid.y < env.y0 || mid.y > env.y1) continue;   // outside the building (a roof edge, a boundary)
      // a door leaf: it starts at a swing's centre and is about as long as the swing (a jamb may run on into it)
      const L0 = i[1] - i[0], leaf = [...arcGrid.query(grow(boxPts(at(r.th, r.rho, i[0]), at(r.th, r.rho, i[1])), 5))]
        .some(a => Math.abs(rhoOf(r.th, a.c) - r.rho) < 5 && tOf(r.th, a.c) >= i[0] - 5 && tOf(r.th, a.c) <= i[1] + 5 && a.r >= 0.5 * (L0 - T_MAX) && a.r <= L0 + 5);
      if (leaf) continue;
      const hugs = [...pieceGrid.query(grow(boxPts(mid, mid), T_MAX + 100))].some(w => angDiff(w.th, r.th) < ANG_PAIR && Math.abs(Math.abs(r.rho - w.rho) - w.d / 2) <= 100);
      if (!hugs) issues.push({ kind: "half", text: `A line ${Math.round(i[1] - i[0])} mm long looks like one face of a wall, with no other face found.`, at: mid });
    }
  }
  for (const w of out) { const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y); if (L < 300) issues.push({ kind: "short", text: `A wall only ${Math.round(L)} mm long.`, at: { x: (w.a.x + w.b.x) / 2, y: (w.a.y + w.b.y) / 2 } }); }
  const outGrid = new Grid(4000);
  out.forEach((w, i) => outGrid.add(i, boxPts(w.a, w.b)));
  for (let i = 0; i < out.length; i++) for (const j of outGrid.query(boxPts(out[i].a, out[i].b))) {
    if (j <= i) continue;
    const p = out[i], q = out[j], d1 = sub(p.b, p.a), d2 = sub(q.b, q.a), den = d1.x * d2.y - d1.y * d2.x;
    if (Math.abs(den) < 1e-6) continue;
    const e = sub(q.a, p.a), s = (e.x * d2.y - e.y * d2.x) / den, u = (e.x * d1.y - e.y * d1.x) / den;
    const Lp = Math.hypot(d1.x, d1.y), Lq = Math.hypot(d2.x, d2.y);
    if (s * Lp > p.thickness && (1 - s) * Lp > p.thickness && u * Lq > q.thickness && (1 - u) * Lq > q.thickness && s > 0 && s < 1 && u > 0 && u < 1)
      issues.push({ kind: "cross", text: "Two walls cross here without a junction.", at: { x: p.a.x + d1.x * s, y: p.a.y + d1.y * s } });
  }
  const lengthOf = w => Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
  const stats = { walls: out.length + curved.length, curved: curved.length, doors: ops.filter(o => o.kind === "door").length, windows: ops.filter(o => o.kind === "window").length, columns: columns.length,
    byThickness: Object.entries([...out.map(w => [Math.round(w.thickness), lengthOf(w)]), ...curved.map(w => [Math.round(w.thickness), w.r * w.sweep])].reduce((m, [k, L]) => { m[k] = (m[k] || 0) + L; return m; }, {}))
      .map(([t, L]) => ({ thickness: +t, length: L })).sort((p, q) => q.length - p.length) };
  // the drawing's dimensions, as Sketch dimensions (brought only when asked): along x, y or aligned, whichever matches
  // the measured value written in the drawing
  const dims = (drawing.dims || []).filter(d => d.a && d.b && d.p && inRegion(d.a) && inRegion(d.b)).map(d => {
    const opts2 = [d.b, { x: d.b.x, y: d.a.y }, { x: d.a.x, y: d.b.y }].map(b => ({ b, L: Math.hypot(b.x - d.a.x, b.y - d.a.y) })).filter(o => o.L > 1);
    const best = d.value ? opts2.sort((p, q) => Math.abs(p.L - d.value) - Math.abs(q.L - d.value))[0] : opts2[0];
    if (!best) return null;
    const u = { x: (best.b.x - d.a.x) / best.L, y: (best.b.y - d.a.y) / best.L };
    return { a: { x: R3(d.a.x), y: R3(d.a.y) }, b: { x: R3(best.b.x), y: R3(best.b.y) }, offset: R3((d.p.x - d.a.x) * -u.y + (d.p.y - d.a.y) * u.x) };
  }).filter(Boolean);
  if (issues.length > 300) { const more = issues.length - 300; issues.length = 300; issues.push({ kind: "more", text: `And ${more.toLocaleString("en-GB")} more like these.`, at: issues[299].at }); }
  progress(1);
  return { walls: out.map(({ reversed, ...w }) => w), curved, openings: ops, columns, rooms, issues, newTypes, stats, dims };
}
