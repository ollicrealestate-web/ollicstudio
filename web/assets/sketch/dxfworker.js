// Reads and converts a DXF drawing away from the page, so a large drawing does not freeze Ollic Sketch.
// Messages in: { op: "read", text } (or { op: "load", drawing } for a drawing already read, from a PDF) then { op: "convert", toMm, roles, region, wallTypes, doorTypes, windowTypes }.
// Messages out: { op: "progress", f }, { op: "read", info }, { op: "convert", result, drawing }, { op: "error", message }.
import { readDxf, scaleTo } from "./dxfread.js";
import { linesToWalls } from "./linestowalls.js";

let drawing = null;
self.onmessage = e => {
  const m = e.data;
  try {
    if (m.op === "read" || m.op === "load") {
      drawing = m.op === "load" ? m.drawing : readDxf(m.text, { onProgress: f => self.postMessage({ op: "progress", f: f * 0.5 }) });
      const { segs, arcs, texts, dims, inserts, ...info } = drawing;
      self.postMessage({ op: "read", info: { ...info, preview: preview(drawing) } });
    } else if (m.op === "convert") {
      const d = scaleTo(drawing, m.toMm);
      const result = m.trace ? null : linesToWalls(d, { ...m, onProgress: f => self.postMessage({ op: "progress", f: 0.5 + f * 0.5 }) });
      // the lines for the reference picture (in mm), only what is in the chosen part
      const R = m.region, keep = p => !R || (p.x >= R.x0 && p.x <= R.x1 && p.y >= R.y0 && p.y <= R.y1);
      const lines = { segs: d.segs.filter(s => keep(s.a) || keep(s.b)).map(s => [s.a.x, s.a.y, s.b.x, s.b.y]),
        arcs: d.arcs.filter(a => keep(a.c)).map(a => [a.c.x, a.c.y, a.r, a.start, a.sweep]),
        texts: d.texts.filter(t => keep(t.p)).map(t => [t.p.x, t.p.y, t.h, t.rot || 0, t.text]) };
      self.postMessage({ op: "convert", result, lines });
    }
  } catch (err) { self.postMessage({ op: "error", message: err?.message || String(err) }); }
};

/** At most 20,000 segments for the little picture in the import dialog (in the drawing's own units). */
function preview(d) {
  const step = Math.max(1, Math.ceil(d.segs.length / 20000));
  const segs = [];
  for (let i = 0; i < d.segs.length; i += step) { const s = d.segs[i]; segs.push([s.a.x, s.a.y, s.b.x, s.b.y]); }
  const arcs = d.arcs.slice(0, 4000).map(a => [a.c.x, a.c.y, a.r, a.start, a.sweep]);
  return { segs, arcs };
}
