// CAD-made PDF pages: the drawing's real lines, read from the page's drawing commands (not from a picture of it).
// readPdfVectors(page, pdfjs) gives the same shape as the DXF reader (dxfread.js), in millimetres on the paper, so the
// same conversion to walls is used; multiplying by the drawing's scale (1:100 -> x100) gives real millimetres.
// Layers: the PDF's own layers (optional content) when it has them, else one group per line colour and weight.

const PT = 25.4 / 72;   // one PDF point in millimetres
const DRAW = { moveTo: 0, lineTo: 1, curveTo: 2, quadraticCurveTo: 3, closePath: 4 };

const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const apply = (m, x, y) => ({ x: (m[0] * x + m[2] * y + m[4]) * PT, y: (m[1] * x + m[3] * y + m[5]) * PT });
const round = v => Math.round(v * 1e6) / 1e6;

/** The circle through three points, or null when they are in a line. */
function circle3(a, b, c) {
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
  if (Math.abs(d) < 1e-12) return null;
  const A = a.x * a.x + a.y * a.y, B = b.x * b.x + b.y * b.y, C = c.x * c.x + c.y * c.y;
  const x = (A * (b.y - c.y) + B * (c.y - a.y) + C * (a.y - b.y)) / d, y = (A * (c.x - b.x) + B * (a.x - c.x) + C * (b.x - a.x)) / d;
  return { x, y, r: Math.hypot(a.x - x, a.y - y) };
}
const bez = (p0, p1, p2, p3, t) => { const u = 1 - t; return { x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x, y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y }; };

/**
 * Reads one page. Returns { units: "paper", toMm: 1, paperMm: { w, h }, layers, segs, arcs, texts, dims: [], inserts: [],
 * box, counts, unsupported: {}, scaleText, straight } (all in mm on the paper).
 */
export async function readPdfVectors(page, pdfjs) {
  const OPS = pdfjs.OPS;
  const ops = await page.getOperatorList();
  const view = page.view;   // [x0, y0, x1, y1] in points
  let ocNames = new Map();
  try {
    const cfg = await page._transport?.pdfDocument?.getOptionalContentConfig?.();
    for (const [id, g] of cfg || []) ocNames.set(id, g.name || id);
  } catch { ocNames = new Map(); }
  const segs = [], arcs = [], layers = new Map();
  let ctm = [1, 0, 0, 1, 0, 0], width = 1, colour = "#000000";
  const stack = [], oc = [];
  const layerName = () => {
    const tag = oc.findLast(x => x);
    if (tag) return tag;
    return `Lines ${colour} ${(width * PT * Math.hypot(ctm[0], ctm[1])).toFixed(2)} mm`;
  };
  const count = l => layers.set(l, (layers.get(l) || 0) + 1);
  let straight = 0;
  const { fnArray: fn, argsArray: args } = ops;
  for (let i = 0; i < fn.length; i++) {
    const f = fn[i], a = args[i];
    switch (f) {
      case OPS.save: stack.push({ ctm, width, colour }); break;
      case OPS.restore: { const s = stack.pop(); if (s) ({ ctm, width, colour } = s); break; }
      case OPS.transform: ctm = mul(ctm, a); break;
      case OPS.paintFormXObjectBegin: stack.push({ ctm, width, colour }); if (Array.isArray(a?.[0]) || a?.[0]?.length === 6) ctm = mul(ctm, Array.from(a[0])); break;
      case OPS.paintFormXObjectEnd: { const s = stack.pop(); if (s) ({ ctm, width, colour } = s); break; }
      case OPS.setLineWidth: width = a[0]; break;
      case OPS.setStrokeRGBColor: colour = typeof a[0] === "string" ? a[0] : `#${[a[0], a[1], a[2]].map(v => Math.round(v).toString(16).padStart(2, "0")).join("")}`; break;
      case OPS.setStrokeGray: colour = typeof a[0] === "string" ? a[0] : "#" + Math.round(a[0] * 255).toString(16).padStart(2, "0").repeat(3); break;
      case OPS.beginMarkedContentProps: oc.push(a?.[0] === "OC" ? ocNames.get(a[1]) || (typeof a[1] === "string" ? a[1] : null) : null); break;
      case OPS.beginMarkedContent: oc.push(null); break;
      case OPS.endMarkedContent: oc.pop(); break;
      case OPS.constructPath: {
        const paint = a[0], data = a[1]?.[0];
        if (!data || paint === OPS.endPath) break;   // a clipping path: not drawn
        const layer = layerName();
        let start = null, cur = null;
        const seg = (p, q) => { if (Math.hypot(q.x - p.x, q.y - p.y) > 1e-6) { segs.push({ a: { x: round(p.x), y: round(p.y) }, b: { x: round(q.x), y: round(q.y) }, layer, block: null }); count(layer); straight++; } };
        for (let k = 0; k < data.length;) {
          const op = data[k++];
          if (op === DRAW.moveTo) { cur = start = apply(ctm, data[k++], data[k++]); }
          else if (op === DRAW.lineTo) { const p = apply(ctm, data[k++], data[k++]); if (cur) seg(cur, p); cur = p; }
          else if (op === DRAW.curveTo || op === DRAW.quadraticCurveTo) {
            let p1, p2, p3;
            if (op === DRAW.curveTo) { p1 = apply(ctm, data[k++], data[k++]); p2 = apply(ctm, data[k++], data[k++]); p3 = apply(ctm, data[k++], data[k++]); }
            else { const q = apply(ctm, data[k++], data[k++]); p3 = apply(ctm, data[k++], data[k++]); p1 = { x: cur.x + (2 / 3) * (q.x - cur.x), y: cur.y + (2 / 3) * (q.y - cur.y) }; p2 = { x: p3.x + (2 / 3) * (q.x - p3.x), y: p3.y + (2 / 3) * (q.y - p3.y) }; }
            curve(cur, p1, p2, p3, layer);
            cur = p3;
          } else if (op === DRAW.closePath) { if (cur && start) seg(cur, start); cur = start; }
          else break;
        }
        break;
      }
      default: break;
    }
  }

  // curves: each one is tried as a piece of a circle (door swings are drawn as one to four curves); neighbouring pieces
  // of the same circle become one arc. Others are kept as short straight pieces.
  function curve(p0, p1, p2, p3, layer) {
    const m = bez(p0, p1, p2, p3, 0.5), c = circle3(p0, m, p3);
    const fits = c && c.r < 1e5 && [0.25, 0.75].every(t => { const q = bez(p0, p1, p2, p3, t); return Math.abs(Math.hypot(q.x - c.x, q.y - c.y) - c.r) < Math.max(0.002, c.r * 0.002); });
    if (fits) {
      const a0 = Math.atan2(p0.y - c.y, p0.x - c.x), a1 = Math.atan2(p3.y - c.y, p3.x - c.x), am = Math.atan2(m.y - c.y, m.x - c.x);
      let sw = a1 - a0; while (sw <= -Math.PI) sw += 2 * Math.PI; while (sw > Math.PI) sw -= 2 * Math.PI;
      // the way round goes through the middle point
      const inside = t => { let d = t - a0; while (d <= -Math.PI) d += 2 * Math.PI; while (d > Math.PI) d -= 2 * Math.PI; return sw > 0 ? d > 0 && d < sw : d < 0 && d > sw; };
      if (!inside(am)) sw = sw > 0 ? sw - 2 * Math.PI : sw + 2 * Math.PI;
      const last = arcs.at(-1);
      if (last && last.layer === layer && Math.hypot(last.c.x - c.x, last.c.y - c.y) < Math.max(0.01, c.r * 0.002) && Math.abs(last.r - c.r) < Math.max(0.01, c.r * 0.002)
        && Math.abs(((last.start + last.sweep - a0 + 3 * Math.PI) % (2 * Math.PI)) - Math.PI) < 1e-3 && Math.sign(last.sweep) === Math.sign(sw) && Math.abs(last.sweep + sw) <= 2 * Math.PI + 1e-6) {
        last.sweep += sw;
      } else { arcs.push({ c: { x: round(c.x), y: round(c.y) }, r: round(c.r), start: a0, sweep: sw, layer, block: null }); count(layer); }
      return;
    }
    let prev = p0;
    for (let t = 1; t <= 8; t++) { const q = bez(p0, p1, p2, p3, t / 8); segs.push({ a: prev, b: q, layer, block: null }); prev = q; }
    count(layer);
  }

  // words on the sheet: room names, dimensions, the scale
  const texts = [];
  try {
    const tc = await page.getTextContent();
    for (const it of tc.items) {
      const s = (it.str || "").trim();
      if (!s) continue;
      const [a, b, , , e, f] = it.transform;
      texts.push({ text: s, p: { x: e * PT, y: f * PT }, h: Math.hypot(a, b) * PT, rot: Math.atan2(b, a), layer: "Text", block: null });
    }
  } catch { /* a page whose words cannot be read: none */ }
  if (texts.length) layers.set("Text", (layers.get("Text") || 0) + texts.length);

  let box = null;
  for (const s of segs) for (const p of [s.a, s.b]) { if (!box) box = { x0: p.x, y0: p.y, x1: p.x, y1: p.y }; else { box.x0 = Math.min(box.x0, p.x); box.y0 = Math.min(box.y0, p.y); box.x1 = Math.max(box.x1, p.x); box.y1 = Math.max(box.y1, p.y); } }
  for (const c of arcs) { const p = c.c; if (!box) box = { x0: p.x - c.r, y0: p.y - c.r, x1: p.x + c.r, y1: p.y + c.r }; else { box.x0 = Math.min(box.x0, p.x - c.r); box.y0 = Math.min(box.y0, p.y - c.r); box.x1 = Math.max(box.x1, p.x + c.r); box.y1 = Math.max(box.y1, p.y + c.r); } }
  const scaleText = findScale(texts);
  return { units: "paper", toMm: 1, unitsGuessed: false, paperMm: { w: (view[2] - view[0]) * PT, h: (view[3] - view[1]) * PT },
    layers: [...layers].map(([name, n]) => ({ name, count: n })).sort((p, q) => q.count - p.count),
    segs, arcs, texts, dims: [], inserts: [], box, unsupported: {}, scaleText, straight, counts: { segs: segs.length, arcs: arcs.length, texts: texts.length, inserts: 0 } };
}

/** "1:100", "SCALE 1:50", "1 : 200 @ A1" on the sheet: the most common one. */
export function findScale(texts) {
  const seen = new Map();
  for (const t of texts) for (const m of t.text.matchAll(/(?:^|[^\d.])1\s*:\s*(\d{1,4})(?![\d.])/g)) { const k = +m[1]; if ([1, 2, 5, 10, 20, 25, 50, 75, 100, 125, 150, 200, 250, 500, 1000, 1250, 2500].includes(k)) seen.set(k, (seen.get(k) || 0) + 1); }
  const best = [...seen].sort((p, q) => q[1] - p[1])[0];
  return best ? best[0] : null;
}

/**
 * Dimension check: numbers on the sheet next to a line of about that length (times the scale). Returns the scale the
 * dimensions point to (when no scale is written) and the dimensions more than 1% off at the given scale.
 */
export function checkDimensions(d, scale) {
  const nums = d.texts.map(t => ({ t, v: /^\d{3,6}$/.test(t.text.replace(/[,\s]/g, "")) ? +t.text.replace(/[,\s]/g, "") : /^\d{1,3}\.\d{1,3}$/.test(t.text) ? +t.text * 1000 : null })).filter(x => x.v && x.v >= 300 && x.v <= 200000);
  const pairs = [];
  for (const { t, v } of nums) {
    const dir = { x: Math.cos(t.rot), y: Math.sin(t.rot) };
    let best = null;
    for (const s of d.segs) {
      const L = Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);
      if (L < 3) continue;
      const u = { x: (s.b.x - s.a.x) / L, y: (s.b.y - s.a.y) / L };
      if (Math.abs(u.x * dir.x + u.y * dir.y) < 0.995) continue;
      const mid = { x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 }, off = Math.abs((t.p.x - mid.x) * -u.y + (t.p.y - mid.y) * u.x), along = Math.abs((t.p.x - mid.x) * u.x + (t.p.y - mid.y) * u.y);
      if (off > Math.max(8, t.h * 3) || along > L / 2 + t.h * 4) continue;
      const score = off + along * 0.1;
      if (!best || score < best.score) best = { L, score, at: mid };
    }
    if (best) pairs.push({ text: t.text, value: v, drawn: best.L, at: best.at });
  }
  // the scale most dimensions agree on
  const votes = new Map();
  for (const p of pairs) { const k = p.value / p.drawn, std = [20, 25, 50, 75, 100, 125, 150, 200, 250, 500].find(x => Math.abs(k - x) / x < 0.02); if (std) votes.set(std, (votes.get(std) || 0) + 1); }
  const implied = [...votes].sort((p, q) => q[1] - p[1])[0];
  const off = scale ? pairs.filter(p => { const e = Math.abs(p.drawn * scale - p.value) / p.value; return e > 0.01 && e < 0.2; }).map(p => ({ ...p, reads: p.drawn * scale })) : [];
  return { pairs: pairs.length, implied: implied && implied[1] >= 2 ? implied[0] : null, off };
}
