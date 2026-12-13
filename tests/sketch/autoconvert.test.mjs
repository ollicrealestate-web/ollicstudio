// Auto-convert, the geometry (no AI): a plan drawn here into a grey picture, a rough reading of it (the true lines
// with errors of up to 8 pixels, as Ollic AI's answer might be), and the tidy-up: snapping onto the picture's lines,
// squaring, one thickness per run, joining corners, doors and windows onto their gaps, the scale from the written
// dimensions, the dimension check and the fit to it, and the picture helpers.
import test from "node:test";
import assert from "node:assert/strict";
import { tidyReading, scaleFromDimensions, measureDimensions, fitFunction, dominantAngle, darkBox, levels, homography, project } from "../../web/assets/sketch/autoconvert.js";
import { defaultTypes } from "../../web/assets/sketch/model.js";

const T = defaultTypes();
const MM = 20;   // mm per pixel
// ------------------------------------------------------------------ a picture of a plan (white, black lines 2 px wide)
function picture(w, h, segs, { width = 2 } = {}) {
  const g = new Uint8Array(w * h).fill(250);
  for (const [x0, y0, x1, y1] of segs) {
    const L = Math.hypot(x1 - x0, y1 - y0), n = Math.max(2, Math.ceil(L * 2));
    for (let k = 0; k <= n; k++) {
      const x = x0 + ((x1 - x0) * k) / n, y = y0 + ((y1 - y0) * k) / n;
      for (let dy = -width / 2; dy < width / 2; dy += 0.5) for (let dx = -width / 2; dx < width / 2; dx += 0.5) {
        const xi = Math.round(x + dx), yi = Math.round(y + dy); if (xi >= 0 && yi >= 0 && xi < w && yi < h) g[yi * w + xi] = 20;
      }
    }
  }
  return g;
}
// a 10 x 8 m house (model mm, y up), 260 mm outside walls (13 px), a 160 mm inside wall, a 900 door gap in the south
// wall and a 1200 window gap in the north wall; picture origin (0,0) = model (-1000, 9000)
const toPx = p => ({ x: (p.x + 1000) / MM, y: (9000 - p.y) / MM });
const toModel = (u, v) => ({ x: u * MM - 1000, y: 9000 - v * MM });
const W = 600, H = 500;
function faces() {
  const s = [];
  const rect = (x0, y0, x1, y1) => [[x0, y0, x1, y0], [x1, y0, x1, y1], [x1, y1, x0, y1], [x0, y1, x0, y0]];
  // outer faces, with the gaps
  const o = 130, i = -130;
  const P = (x, y) => toPx({ x, y });
  const seg = (a, b) => { const p = P(...a), q = P(...b); s.push([p.x, p.y, q.x, q.y]); };
  // south wall, centre y = 0: faces at y = -130 and 130, gap x 2000..2900
  seg([-130, -130], [2000, -130]); seg([2900, -130], [10130, -130]); seg([130, 130], [2000, 130]); seg([2900, 130], [5920, 130]); seg([6080, 130], [9870, 130]);
  seg([2000, -130], [2000, 130]); seg([2900, -130], [2900, 130]);
  // north wall, centre y = 8000: gap x 4000..5200
  seg([-130, 8130], [4000, 8130]); seg([5200, 8130], [10130, 8130]); seg([130, 7870], [4000, 7870]); seg([5200, 7870], [5920, 7870]); seg([6080, 7870], [9870, 7870]);
  seg([4000, 7870], [4000, 8130]); seg([5200, 7870], [5200, 8130]);
  // west and east
  seg([-130, -130], [-130, 8130]); seg([130, 130], [130, 7870]); seg([10130, -130], [10130, 8130]); seg([9870, 130], [9870, 7870]);
  // inside wall x = 6000, 160 thick
  seg([5920, 130], [5920, 7870]); seg([6080, 130], [6080, 7870]);
  void rect; void o; void i;
  return s;
}
const gray = picture(W, H, faces());
// the reading: true centre lines in pixels, with errors of up to 8 px, thicknesses off by a few px
let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647) * 2 - 1; };
const e = k => rnd() * k;
const truth = [[[0, 0], [10000, 0], 260], [[10000, 0], [10000, 8000], 260], [[10000, 8000], [0, 8000], 260], [[0, 8000], [0, 0], 260], [[6000, 0], [6000, 8000], 160]];
function reading() {
  const walls = truth.map(([a, b, t]) => { const p = toPx({ x: a[0], y: a[1] }), q = toPx({ x: b[0], y: b[1] }); return { x1: p.x + e(8), y1: p.y + e(8), x2: q.x + e(8), y2: q.y + e(8), thickness: t / MM + e(3) }; });
  const d = toPx({ x: 2450, y: 0 }), n = toPx({ x: 4600, y: 8000 }), hinge = toPx({ x: 2000, y: 0 }), into = toPx({ x: 2300, y: 600 });
  return {
    walls,
    doors: [{ wall: 0, x: d.x + e(6), y: d.y + e(4), width: 900 / MM + e(5), hinge: { x: hinge.x + e(3), y: hinge.y }, into, style: "single" }],
    windows: [{ wall: 2, x: n.x + e(6), y: n.y + e(4), width: 1200 / MM + e(5), style: "casement" }],
    columns: [], rooms: [{ name: "Living", x: toPx({ x: 3000, y: 4000 }).x, y: toPx({ x: 3000, y: 4000 }).y }],
    dimensions: [{ text: "10000", value_mm: 10000, x1: toPx({ x: -130, y: -1000 }).x, y1: toPx({ x: -130, y: -1000 }).y, x2: toPx({ x: 10130, y: -1000 }).x, y2: toPx({ x: 10130, y: -1000 }).y }],
  };
}
const near = (p, q, tol) => Math.hypot(p.x - q.x, p.y - q.y) <= tol;
const opts = { w: W, h: H, gray, toModel, mmPerPx: MM, wallTypes: T.wallTypes, doorTypes: T.doorTypes, windowTypes: T.windowTypes };

test("the rough reading is tidied onto the picture: walls within 25 mm, square, joined, right types", () => {
  const r = tidyReading(reading(), opts);
  assert.equal(r.walls.length, 5, JSON.stringify(r.walls));
  for (const [a, b, t] of truth) {
    const A = { x: a[0], y: a[1] }, B = { x: b[0], y: b[1] };
    const w = r.walls.find(w => (near(w.a, A, 60) && near(w.b, B, 60)) || (near(w.a, B, 60) && near(w.b, A, 60)));
    assert.ok(w, `wall ${a}-${b} found: ${JSON.stringify(r.walls)}`);
    const err = Math.min(Math.max(Math.hypot(w.a.x - A.x, w.a.y - A.y), Math.hypot(w.b.x - B.x, w.b.y - B.y)), Math.max(Math.hypot(w.a.x - B.x, w.a.y - B.y), Math.hypot(w.b.x - A.x, w.b.y - A.y)));
    assert.ok(err <= 25, `wall ${a}-${b} ends within 25 mm (${err.toFixed(1)})`);
    assert.ok(Math.abs(w.thickness - t) <= 25, `thickness ${w.thickness} for ${t}`);
    assert.ok(w.a.x === w.b.x || w.a.y === w.b.y, "square");
  }
  assert.ok(r.walls.filter(w => w.typeId === "wt-ext225").length === 4, "the outside walls are the 255 mm type (within 15 mm)");
  assert.ok(r.stats.snapped >= 0.8, `most walls snapped onto the picture (${r.stats.snapped})`);
  // the inside wall's ends are on the outside walls' centre lines (T-junctions)
  const iw = r.walls.find(w => Math.abs(w.a.x - 6000) < 40 && Math.abs(w.b.x - 6000) < 40);
  assert.ok(Math.abs(Math.min(iw.a.y, iw.b.y) - 0) < 25 && Math.abs(Math.max(iw.a.y, iw.b.y) - 8000) < 25, JSON.stringify(iw));
  // the door and window on their gaps: within 40 mm, widths to types
  const door = r.openings.find(o => o.kind === "door"), win = r.openings.find(o => o.kind === "window");
  const dw = r.walls[door.wall], ww = r.walls[win.wall];
  const centre = (w, s) => { const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y); return { x: w.a.x + ((w.b.x - w.a.x) * s) / L, y: w.a.y + ((w.b.y - w.a.y) * s) / L }; };
  assert.ok(near(centre(dw, door.at), { x: 2450, y: 0 }, 40), `door centre ${JSON.stringify(centre(dw, door.at))}`);
  assert.ok(near(centre(ww, win.at), { x: 4600, y: 8000 }, 40), `window centre ${JSON.stringify(centre(ww, win.at))}`);
  assert.equal(door.typeId, "dt-900"); assert.equal(win.typeId, "wn-1200");
  // the door opens inwards (north) with its hinge at x = 2000
  const L = Math.hypot(dw.b.x - dw.a.x, dw.b.y - dw.a.y), u = { x: (dw.b.x - dw.a.x) / L, y: (dw.b.y - dw.a.y) / L }, n = { x: -u.y, y: u.x };
  const face = door.flipFacing ? -1 : 1, hs = door.flipHand ? door.at + 450 : door.at - 450;
  assert.ok(Math.abs(dw.a.x + u.x * hs - 2000) < 40, "hinge at x = 2000");
  assert.ok(n.y * face > 0.99, "opens to the north, into the house");
  assert.equal(r.rooms[0].text, "Living");
});

test("without the picture, the tidy still squares, joins and sizes", () => {
  const r = tidyReading(reading(), { ...opts, gray: null });
  assert.equal(r.walls.length, 5);
  for (const w of r.walls) assert.ok(w.a.x === w.b.x || w.a.y === w.b.y);
  const ends = r.walls.flatMap(w => [w.a, w.b]);
  for (const p of ends) assert.ok(ends.filter(q => near(p, q, 1)).length >= 2 || r.walls.some(w => w !== null && Math.abs((w.a.x === w.b.x ? p.x - w.a.x : p.y - w.a.y)) < 1), `end ${JSON.stringify(p)} meets another wall`);
});

test("the scale from the written dimensions, with the odd one out shown", () => {
  const dims = [{ text: "5000", value_mm: 5000, x1: 0, y1: 0, x2: 250, y2: 0 }, { text: "3600", value_mm: 3600, x1: 0, y1: 0, x2: 0, y2: 180.5 }, { text: "4500", value_mm: 4500, x1: 0, y1: 0, x2: 100, y2: 0 }];
  const s = scaleFromDimensions(dims);
  assert.ok(Math.abs(s.mmPerPx - 20) < 0.2 && s.agree === 2 && s.of === 3);
  assert.ok(Math.abs(s.evidence.find(d => d.text === "4500").off) > 1);
  assert.equal(scaleFromDimensions([]), null);
});

test("dimension check and fit to the written dimension", () => {
  const walls = [{ a: { x: 0, y: 0 }, b: { x: 0, y: 5000 }, thickness: 200 }, { a: { x: 4100, y: 0 }, b: { x: 4100, y: 5000 }, thickness: 200 }, { a: { x: 0, y: 0 }, b: { x: 4100, y: 0 }, thickness: 200 }];
  // written 4000 outside face to outside face (-100 .. 4200 is 4300 drawn): 7.5% off
  const m = measureDimensions(walls, [{ text: "4000", value: 4000, a: { x: -100, y: -800 }, b: { x: 4200, y: -800 } }]);
  assert.equal(m.length, 1); assert.ok(Math.abs(m[0].measured - 4300) < 1e-9 && m[0].off > 0.07);
  const f = fitFunction(m[0]);
  const moved = walls.map(w => ({ ...w, a: f(w.a), b: f(w.b) }));
  const again = measureDimensions(moved, [{ text: "4000", value: 4000, a: { x: -100, y: -800 }, b: { x: f({ x: 4200, y: 0 }).x, y: -800 } }]);
  assert.ok(Math.abs(again[0].measured - 4000) < 15, `after the fit: ${again[0].measured}`);
  assert.ok(moved.every(w => w.a.x === w.b.x || w.a.y === w.b.y), "right angles kept");
});

test("picture helpers: the lean, the drawing's box, contrast, perspective", () => {
  // lines leaning by 3 degrees
  const w = 400, h = 300, a = 3 * Math.PI / 180, segs = [];
  for (let k = 0; k < 6; k++) { const y = 40 + k * 40; segs.push([20, y, 380, y + 360 * Math.tan(a)]); }
  for (let k = 0; k < 6; k++) { const x = 40 + k * 60; segs.push([x, 20, x - 260 * Math.tan(a), 280]); }
  const g = picture(w, h, segs);
  const lean = dominantAngle(g, w, h);
  assert.ok(Math.abs(lean - 3) < 0.3, `lean ${lean}`);
  const b = darkBox(picture(400, 300, [[100, 80, 300, 80], [300, 80, 300, 220]]), 400, 300, { margin: 0 });
  assert.ok(Math.abs(b.x0 - 99) <= 2 && Math.abs(b.x1 - 302) <= 2 && Math.abs(b.y0 - 79) <= 2 && Math.abs(b.y1 - 222) <= 2, JSON.stringify(b));
  const lut = levels(Uint8Array.from({ length: 1000 }, (_, i) => 60 + (i % 100)));
  assert.ok(lut[60] === 0 && lut[159] === 255);
  const H8 = homography([{ x: 10, y: 10 }, { x: 110, y: 20 }, { x: 100, y: 120 }, { x: 5, y: 100 }], [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]);
  const p = project(H8, { x: 110, y: 20 });
  assert.ok(Math.abs(p.x - 100) < 1e-6 && Math.abs(p.y) < 1e-6);
});
