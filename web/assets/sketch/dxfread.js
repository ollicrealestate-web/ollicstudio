// A DXF reader for floor plans: everything in model space as straight segments and arcs (blocks placed, scaled,
// turned and mirrored; polylines with their curved parts), texts and dimensions, in millimetres. Pure: it runs in a
// Web Worker and in Node tests. Paper space is left out.
//
// readDxf(text) -> {
//   units: "mm"|"cm"|"m"|"in"|"ft"|null (from $INSUNITS), toMm, unitsGuessed,
//   layers: [{ name, count }], segs: [{ a, b, layer, block }], arcs: [{ c, r, start, sweep, layer, block }],
//   texts: [{ text, p, h, rot, layer }], dims: [{ value, text, a, b, p, layer }], inserts: [{ name, p, rot, sx, sy, layer, box }],
//   box: { x0, y0, x1, y1 }, unsupported: { ELLIPSE: n, SPLINE: n, ... }, counts }
// Angles are radians, anticlockwise; an arc runs from `start` through `sweep` (positive = anticlockwise).

const UNITS = { 1: ["in", 25.4], 2: ["ft", 304.8], 4: ["mm", 1], 5: ["cm", 10], 6: ["m", 1000], 14: ["dm", 100] };
const TAU = Math.PI * 2;
const deg = d => (d * Math.PI) / 180;

/** The group-code / value pairs of a DXF file. */
function* pairs(text) {
  const lines = text.split(/\r\n|\n|\r/);
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = parseInt(lines[i].trim(), 10);
    if (Number.isNaN(code)) { i -= 1; continue; }   // a stray blank line: realign on the next code
    yield [code, lines[i + 1]];
  }
}

/** Entities as { type, g: Map(code -> [values]) , list: [[code, value], ...] } by section. */
function sections(text) {
  const out = { HEADER: [], TABLES: [], BLOCKS: [], ENTITIES: [] };
  let sec = null, cur = null, expectName = false;
  for (const [code, raw] of pairs(text)) {
    const v = raw.trim();
    if (code === 0 && v === "SECTION") { expectName = true; sec = null; cur = null; continue; }
    if (expectName && code === 2) { sec = v; expectName = false; continue; }
    if (code === 0 && v === "ENDSEC") { if (cur && sec && out[sec]) out[sec].push(cur); sec = null; cur = null; continue; }
    if (!sec || !out[sec]) continue;
    if (sec === "HEADER") { if (code === 9) { cur = { type: v, list: [] }; out.HEADER.push(cur); } else cur?.list.push([code, raw]); continue; }
    if (code === 0) { if (cur) out[sec].push(cur); cur = { type: v, list: [] }; continue; }
    cur?.list.push([code, raw]);
  }
  return out;
}
const num = (e, code, d = 0) => { const x = e.list.find(p => p[0] === code); return x ? parseFloat(x[1]) : d; };
const str = (e, code, d = "") => { const x = e.list.find(p => p[0] === code); return x ? x[1].trim() : d; };
const all = (e, code) => e.list.filter(p => p[0] === code).map(p => p[1]);

// ------------------------------------------------------------------ transforms (2D affine, as [a, b, c, d, e, f]: x' = a x + c y + e)
const I = [1, 0, 0, 1, 0, 0];
const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const ap = (m, p) => ({ x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] });
const det = m => m[0] * m[3] - m[1] * m[2];
/** An arc through a transform (uniform or not: a circle scaled unevenly becomes segments). */
function arcThrough(m, c, r, start, sweep, sink, layer, block) {
  const sx = Math.hypot(m[0], m[1]), sy = Math.hypot(m[2], m[3]);
  if (Math.abs(sx - sy) > 1e-6 * Math.max(sx, sy) || Math.abs(m[0] * m[2] + m[1] * m[3]) > 1e-6 * sx * sy) {
    const n = Math.max(8, Math.ceil(Math.abs(sweep) / (Math.PI / 24)));
    let prev = null;
    for (let i = 0; i <= n; i++) { const t = start + (sweep * i) / n, p = ap(m, { x: c.x + r * Math.cos(t), y: c.y + r * Math.sin(t) }); if (prev) sink.segs.push({ a: prev, b: p, layer, block }); prev = p; }
    return;
  }
  // a turn by phi takes angle t to phi + t; a mirror (then a turn) takes it to phi - t, running the other way round
  const mirror = det(m) < 0, phi = Math.atan2(m[1], m[0]);
  const s = mirror ? phi - start : phi + start, sw = mirror ? -sweep : sweep;
  sink.arcs.push({ c: ap(m, c), r: r * sx, start: ((s % TAU) + TAU) % TAU, sweep: sw, layer, block });
}

/** An entity's own coordinate system (OCS): only the common case, extrusion (0, 0, -1), which mirrors x. */
const ocs = e => (num(e, 230, 1) < 0 ? [-1, 0, 0, 1, 0, 0] : I);

function bulgeArc(p, q, bulge) {
  // the arc from p to q with bulge = tan(sweep / 4)
  const sweep = 4 * Math.atan(bulge), chord = Math.hypot(q.x - p.x, q.y - p.y);
  if (chord < 1e-9) return null;
  const r = chord / (2 * Math.abs(Math.sin(sweep / 2))), mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2;
  const h = Math.sqrt(Math.max(0, r * r - (chord / 2) ** 2)), ux = (q.x - p.x) / chord, uy = (q.y - p.y) / chord;
  // centre on the left of p->q for an anticlockwise (positive) arc smaller than a half circle
  const side = (bulge > 0) === (Math.abs(sweep) < Math.PI) ? 1 : -1;
  const c = { x: mx - uy * h * side, y: my + ux * h * side };
  return { c, r, start: Math.atan2(p.y - c.y, p.x - c.x), sweep };
}

/** Reads a DXF file (as text). */
export function readDxf(text, { onProgress } = {}) {
  const sec = sections(text);
  // header: units and extents
  let units = null, toMm = 1, extents = null;
  for (const h of sec.HEADER) {
    if (h.type === "$INSUNITS") { const u = UNITS[parseInt(h.list.find(p => p[0] === 70)?.[1], 10)]; if (u) { units = u[0]; toMm = u[1]; } }
  }
  // blocks
  const blocks = new Map();
  let curBlock = null;
  for (const e of sec.BLOCKS) {
    if (e.type === "BLOCK") { curBlock = { name: str(e, 2), base: { x: num(e, 10), y: num(e, 20) }, ents: [] }; blocks.set(curBlock.name, curBlock); continue; }
    if (e.type === "ENDBLK") { curBlock = null; continue; }
    curBlock?.ents.push(e);
  }
  const sink = { segs: [], arcs: [], texts: [], dims: [], inserts: [], unsupported: {} };
  const layers = new Map();
  const count = (layer, n = 1) => layers.set(layer, (layers.get(layer) || 0) + n);

  // entities, recursively through blocks; `m` places them in the drawing, `block` names the outermost block
  const walk = (ents, m, inheritLayer, block, depth) => {
    // POLYLINE ... VERTEX ... SEQEND come as separate entities: gather them
    for (let i = 0; i < ents.length; i++) {
      const e = ents[i];
      if (num(e, 67, 0) === 1) continue;                               // paper space
      let layer = str(e, 8, "0");
      if (layer === "0" && inheritLayer) layer = inheritLayer;          // in a block, layer 0 takes the insert's layer
      const o = mul(m, ocs(e));
      switch (e.type) {
        case "LINE": {
          const a = ap(m, { x: num(e, 10), y: num(e, 20) }), b = ap(m, { x: num(e, 11), y: num(e, 21) });
          sink.segs.push({ a, b, layer, block }); count(layer); break;
        }
        case "LWPOLYLINE": {
          const xs = all(e, 10).map(parseFloat), ys = all(e, 20).map(parseFloat);
          // bulges belong to the vertex before them: read them in order
          const bul = []; let vi = -1;
          for (const [c, v] of e.list) { if (c === 10) { vi++; bul[vi] = 0; } else if (c === 42 && vi >= 0) bul[vi] = parseFloat(v); }
          const closed = (num(e, 70, 0) & 1) === 1, n = Math.min(xs.length, ys.length);
          const pts = Array.from({ length: n }, (_, k) => ({ x: xs[k], y: ys[k] }));
          poly(pts, bul, closed, o, layer, block); count(layer); break;
        }
        case "POLYLINE": {
          const flags = num(e, 70, 0);
          if (flags & (16 | 64)) { sink.unsupported["3D mesh"] = (sink.unsupported["3D mesh"] || 0) + 1; while (i + 1 < ents.length && ents[i + 1].type !== "SEQEND") i++; i++; break; }
          const pts = [], bul = [];
          while (i + 1 < ents.length && ents[i + 1].type === "VERTEX") { i++; const v = ents[i]; pts.push({ x: num(v, 10), y: num(v, 20) }); bul.push(num(v, 42, 0)); }
          if (i + 1 < ents.length && ents[i + 1].type === "SEQEND") i++;
          poly(pts, bul, (flags & 1) === 1, o, layer, block); count(layer); break;
        }
        case "ARC": {
          const s = deg(num(e, 50)), t = deg(num(e, 51));
          let sw = t - s; while (sw <= 0) sw += TAU;
          arcThrough(o, { x: num(e, 10), y: num(e, 20) }, num(e, 40), s, sw, sink, layer, block); count(layer); break;
        }
        case "CIRCLE": arcThrough(o, { x: num(e, 10), y: num(e, 20) }, num(e, 40), 0, TAU, sink, layer, block); count(layer); break;
        case "TEXT": case "MTEXT": case "ATTRIB": {
          let t = e.type === "MTEXT" ? [...all(e, 3), ...all(e, 1)].join("") : str(e, 1);
          t = t.replace(/\\P/g, " ").replace(/\\[A-Za-z][^;]*;/g, "").replace(/[{}]/g, "").replace(/%%[cC]/g, "Ø").replace(/%%[dD]/g, "°").trim();
          if (!t) break;
          const p = ap(o, { x: num(e, 10), y: num(e, 20) });
          sink.texts.push({ text: t, p, h: num(e, 40) * Math.hypot(m[0], m[1]), rot: deg(num(e, 50)), layer, block }); count(layer); break;
        }
        case "DIMENSION": {
          // the measured length (42) and the text written (1: "<>" means the measured length)
          const value = num(e, 42, NaN), text = str(e, 1, "");
          const a = ap(m, { x: num(e, 13), y: num(e, 23) }), b = ap(m, { x: num(e, 14), y: num(e, 24) }), p = ap(m, { x: num(e, 11), y: num(e, 21) });
          sink.dims.push({ value: Number.isFinite(value) ? value * Math.hypot(m[0], m[1]) : null, text: text === "<>" ? "" : text, a, b, p, layer });
          count(layer); break;   // its drawn lines are in an anonymous block (*D...): not walked, so they are not taken for walls
        }
        case "INSERT": {
          const b = blocks.get(str(e, 2));
          if (!b || depth > 12) break;
          const sx = num(e, 41, 1), sy = num(e, 42, 1), rot = deg(num(e, 50)), cols = Math.max(1, num(e, 70, 1)), rows = Math.max(1, num(e, 71, 1));
          const cs = num(e, 44, 0), rs = num(e, 45, 0), c = Math.cos(rot), s = Math.sin(rot);
          for (let ci = 0; ci < cols; ci++) for (let ri = 0; ri < rows; ri++) {
            const p = { x: num(e, 10) + (ci * cs * c - ri * rs * s), y: num(e, 20) + (ci * cs * s + ri * rs * c) };
            // place: move the base point to the origin, scale, turn, move to the insertion point (in the insert's OCS)
            const local = mul(mul(mul([1, 0, 0, 1, p.x, p.y], [c, s, -s, c, 0, 0]), [sx, 0, 0, sy, 0, 0]), [1, 0, 0, 1, -b.base.x, -b.base.y]);
            const mm = mul(o, local), before = { s: sink.segs.length, a: sink.arcs.length };
            walk(b.ents, mm, layer, block ?? b.name, depth + 1);
            if (block == null) {   // the outermost blocks are kept as inserts (doors and windows are often blocks)
              const pts = [...sink.segs.slice(before.s).flatMap(q => [q.a, q.b]), ...sink.arcs.slice(before.a).flatMap(q => [q.c])];
              const box = pts.length ? { x0: Math.min(...pts.map(q => q.x)), y0: Math.min(...pts.map(q => q.y)), x1: Math.max(...pts.map(q => q.x)), y1: Math.max(...pts.map(q => q.y)) } : null;
              sink.inserts.push({ name: b.name, p: ap(o, p), rot, sx, sy, mirrored: det(mm) < 0, layer, box, segs: [before.s, sink.segs.length], arcs: [before.a, sink.arcs.length] });
            }
          }
          count(layer); break;
        }
        case "HATCH": case "SOLID": case "POINT": case "VIEWPORT": case "ATTDEF": case "SEQEND": case "VERTEX": case "LEADER": case "MULTILEADER": case "IMAGE": case "WIPEOUT":
          break;
        default: sink.unsupported[e.type] = (sink.unsupported[e.type] || 0) + 1;
      }
    }
  };
  function poly(pts, bul, closed, m, layer, block) {
    const n = pts.length;
    for (let k = 0; k < (closed ? n : n - 1); k++) {
      const p = pts[k], q = pts[(k + 1) % n], b = bul[k] || 0;
      if (Math.abs(b) > 1e-9) { const arc = bulgeArc(p, q, b); if (arc) { arcThrough(m, arc.c, arc.r, arc.start, arc.sweep, sink, layer, block); continue; } }
      sink.segs.push({ a: ap(m, p), b: ap(m, q), layer, block });
    }
  }
  onProgress?.(0.5);
  walk(sec.ENTITIES, I, null, null, 0);
  // entities with unreadable numbers are left out (and counted)
  const ok = p => p && Number.isFinite(p.x) && Number.isFinite(p.y);
  const before = sink.segs.length + sink.arcs.length + sink.texts.length;
  sink.segs = sink.segs.filter(q => ok(q.a) && ok(q.b));
  sink.arcs = sink.arcs.filter(q => ok(q.c) && Number.isFinite(q.r) && Number.isFinite(q.start) && Number.isFinite(q.sweep));
  sink.texts = sink.texts.filter(q => ok(q.p));
  const bad = before - (sink.segs.length + sink.arcs.length + sink.texts.length);
  if (bad) sink.unsupported["unreadable"] = bad;
  // the drawing's size, for guessing its units and for the reference picture
  const xs = [], ys = [];
  for (const s of sink.segs) { xs.push(s.a.x, s.b.x); ys.push(s.a.y, s.b.y); }
  for (const a of sink.arcs) { xs.push(a.c.x - a.r, a.c.x + a.r); ys.push(a.c.y - a.r, a.c.y + a.r); }
  let box = null;
  if (xs.length) {   // a loop, not Math.min(...xs): that fails on very large drawings
    box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    for (let i = 0; i < xs.length; i++) { if (xs[i] < box.x0) box.x0 = xs[i]; if (xs[i] > box.x1) box.x1 = xs[i]; if (ys[i] < box.y0) box.y0 = ys[i]; if (ys[i] > box.y1) box.y1 = ys[i]; }
  }
  let unitsGuessed = false;
  if (!units && box) {
    // a house or a block of flats is 8 to 40 m across (up to about 150 m for a large site)
    const span = Math.max(box.x1 - box.x0, box.y1 - box.y0);
    const guess = [["mm", 1], ["cm", 10], ["m", 1000], ["in", 25.4], ["ft", 304.8]].find(([, k]) => span * k >= 4000 && span * k <= 300000) || ["mm", 1];
    units = guess[0]; toMm = guess[1]; unitsGuessed = true;
  }
  onProgress?.(1);
  return { units, toMm, unitsGuessed, layers: [...layers].map(([name, n]) => ({ name, count: n })).sort((a, b) => b.count - a.count),
    ...sink, box, counts: { segs: sink.segs.length, arcs: sink.arcs.length, texts: sink.texts.length, inserts: sink.inserts.length, dims: sink.dims.length } };
}

/** Everything in millimetres (the reader keeps the drawing's own units until the units are confirmed). */
export function scaleTo(d, k) {
  if (k === 1) return d;
  const P = p => ({ x: p.x * k, y: p.y * k });
  return { ...d, toMm: 1, segs: d.segs.map(s => ({ ...s, a: P(s.a), b: P(s.b) })), arcs: d.arcs.map(a => ({ ...a, c: P(a.c), r: a.r * k })),
    texts: d.texts.map(t => ({ ...t, p: P(t.p), h: t.h * k })), dims: d.dims.map(x => ({ ...x, value: x.value == null ? null : x.value * k, a: P(x.a), b: P(x.b), p: P(x.p) })),
    inserts: d.inserts.map(i => ({ ...i, p: P(i.p), box: i.box && { x0: i.box.x0 * k, y0: i.box.y0 * k, x1: i.box.x1 * k, y1: i.box.y1 * k } })),
    box: d.box && { x0: d.box.x0 * k, y0: d.box.y0 * k, x1: d.box.x1 * k, y1: d.box.y1 * k } };
}
