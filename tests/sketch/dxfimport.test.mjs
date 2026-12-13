// DXF import: the reader (units, layers, blocks turned and mirrored, polylines with arcs) and the conversion of
// lines to walls, doors, windows and columns, on drawings made here with known answers.
import test from "node:test";
import assert from "node:assert/strict";
import { readDxf, scaleTo } from "../../web/assets/sketch/dxfread.js";
import { linesToWalls, guessRoles } from "../../web/assets/sketch/linestowalls.js";
import { defaultTypes } from "../../web/assets/sketch/model.js";

// ------------------------------------------------------------------ a small DXF writer for the fixtures
function dxf({ units = null, blocks = {}, entities = [] }) {
  const out = ["0", "SECTION", "2", "HEADER"];
  if (units != null) out.push("9", "$INSUNITS", "70", String(units));
  out.push("0", "ENDSEC", "0", "SECTION", "2", "BLOCKS");
  for (const [name, ents] of Object.entries(blocks)) { out.push("0", "BLOCK", "8", "0", "2", name, "70", "0", "10", "0", "20", "0", "3", name); for (const e of ents) out.push(...e); out.push("0", "ENDBLK", "8", "0"); }
  out.push("0", "ENDSEC", "0", "SECTION", "2", "ENTITIES");
  for (const e of entities) out.push(...e);
  out.push("0", "ENDSEC", "0", "EOF");
  return out.join("\n");
}
const LINE = (layer, ax, ay, bx, by) => ["0", "LINE", "8", layer, "10", ax, "20", ay, "11", bx, "21", by].map(String);
const POLY = (layer, pts, closed = true, bulges = []) => ["0", "LWPOLYLINE", "8", layer, "90", pts.length, "70", closed ? 1 : 0, ...pts.flatMap(([x, y], i) => ["10", x, "20", y, ...(bulges[i] ? ["42", bulges[i]] : [])])].map(String);
const ARC = (layer, cx, cy, r, a0, a1) => ["0", "ARC", "8", layer, "10", cx, "20", cy, "40", r, "50", a0, "51", a1].map(String);
const CIRCLE = (layer, cx, cy, r) => ["0", "CIRCLE", "8", layer, "10", cx, "20", cy, "40", r].map(String);
const INSERT = (layer, name, x, y, { sx = 1, sy = 1, rot = 0 } = {}) => ["0", "INSERT", "8", layer, "2", name, "10", x, "20", y, "41", sx, "42", sy, "50", rot].map(String);
const TEXT = (layer, x, y, h, t) => ["0", "TEXT", "8", layer, "10", x, "20", y, "40", h, "1", t].map(String);
const lines = (layer, segs) => segs.map(s => LINE(layer, ...s));

const T = defaultTypes();
const convert = (d, extra = {}) => linesToWalls(d, { roles: guessRoles(d.layers), wallTypes: T.wallTypes, doorTypes: T.doorTypes, windowTypes: T.windowTypes, ...extra });
const near = (p, q, tol = 1) => Math.hypot(p.x - q.x, p.y - q.y) <= tol;
const hasWall = (walls, a, b, tol = 1) => walls.some(w => (near(w.a, a, tol) && near(w.b, b, tol)) || (near(w.a, b, tol) && near(w.b, a, tol)));
/** The hinge point and the side the door opens to, in plan, from a converted door (the drawing rules of Sketch). */
function hingeOf(walls, o, h) {
  const w = walls[o.wall], L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y), u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L }, n = { x: -u.y, y: u.x };
  const face = o.flipFacing ? -1 : 1, s = o.flipHand ? o.at + o.width / 2 : o.at - o.width / 2;
  return { x: w.a.x + u.x * s + n.x * face * h, y: w.a.y + u.y * s + n.y * face * h };
}

// ------------------------------------------------------------------ the fixtures
// a 10 x 8 m house, 200 mm walls drawn as two closed polylines with gaps cut for a door (south) and a window (north)
function house({ layerWall = "A-WALL", layerDoor = "A-DOOR", layerWin = "A-GLAZ", k = 1, units = 4 } = {}) {
  const s = v => v * k;
  const segs = [
    // south wall faces, with a 900 door gap at x 2000..2900
    [0, 0, 2000, 0], [2900, 0, 10000, 0], [200, 200, 2000, 200], [2900, 200, 9800, 200],
    // jambs at the door
    [2000, 0, 2000, 200], [2900, 0, 2900, 200],
    // east
    [10000, 0, 10000, 8000], [9800, 200, 9800, 7800],
    // north faces run on past a 1200 window at x 4000..5200 (drawn with jambs and two glass lines)
    [10000, 8000, 0, 8000], [9800, 7800, 200, 7800],
    // west
    [0, 8000, 0, 0], [200, 7800, 200, 200],
    // an inside wall (T-junction on the south wall's inner face), 100 mm: x 6000..6100 from y 200 to y 7800
    [6000, 200, 6000, 7800], [6100, 200, 6100, 7800],
  ].map(q => q.map(s));
  const win = [[4000, 7800, 4000, 8000], [5200, 7800, 5200, 8000], [4000, 7880, 5200, 7880], [4000, 7920, 5200, 7920]].map(q => q.map(s));
  return dxf({
    units,
    blocks: { DOOR900: [LINE("0", 0, 0, 0, s(900)), ARC("0", 0, 0, s(900), 0, 90)] },
    entities: [...lines(layerWall, segs), ...lines(layerWin, win), INSERT(layerDoor, "DOOR900", s(2000), s(200)), TEXT("A-TEXT", s(3000), s(4000), s(250), "Living room")],
  });
}

test("reads units from the file and guesses them when missing", () => {
  const mm = readDxf(house());
  assert.equal(mm.units, "mm"); assert.equal(mm.unitsGuessed, false);
  const m = readDxf(house({ k: 0.001, units: null }));
  assert.equal(m.units, "m"); assert.equal(m.unitsGuessed, true);
  for (const [code, name, f] of [[5, "cm", 10], [1, "in", 25.4], [2, "ft", 304.8], [6, "m", 1000]]) {
    const d = readDxf(house({ k: 1 / f, units: code }));
    assert.equal(d.units, name);
    const s = scaleTo(d, d.toMm);
    assert.ok(Math.abs(s.box.x1 - s.box.x0 - 10000) < 1e-6, `${name}: 10 m across`);
  }
});

test("a house in mm with layers: walls, a T-junction, a door from a block and a window from glass lines", () => {
  const d = readDxf(house());
  assert.deepEqual(guessRoles(d.layers)["A-WALL"], "walls");
  const r = convert(d);
  const W = r.walls;
  assert.equal(W.length, 5, JSON.stringify(W));
  for (const [a, b] of [[[0, 100], [10000, 100]], [[9900, 0], [9900, 8000]], [[0, 7900], [10000, 7900]], [[100, 0], [100, 8000]]])
    assert.ok(W.some(w => (near(w.a, { x: a[0], y: a[1] }, 101) && near(w.b, { x: b[0], y: b[1] }, 101)) || (near(w.b, { x: a[0], y: a[1] }, 101) && near(w.a, { x: b[0], y: b[1] }, 101))), `wall ${a}-${b}`);
  assert.ok(W.filter(w => w.thickness === 200).length === 4 && W.some(w => w.thickness === 100), "thicknesses 200 and 100");
  // corners meet on the centrelines
  assert.ok(hasWall(W, { x: 100, y: 100 }, { x: 9900, y: 100 }), "south wall corner to corner");
  assert.ok(hasWall(W, { x: 6050, y: 100 }, { x: 6050, y: 7900 }), "inside wall runs to both centrelines");
  const door = r.openings.find(o => o.kind === "door"), win = r.openings.find(o => o.kind === "window");
  assert.ok(door && win, JSON.stringify(r.openings));
  assert.equal(door.width, 900); assert.equal(win.width, 1200);
  assert.equal(win.typeId, "wn-1200"); assert.equal(door.typeId, "dt-900");
  // the door's hinge is where the block put it, and it opens inwards
  assert.ok(near(hingeOf(W, door, 100), { x: 2000, y: 200 }), `hinge ${JSON.stringify(hingeOf(W, door, 100))}`);
  assert.equal(r.rooms[0].text, "Living room");
  assert.deepEqual(r.issues, []);
});

test("door blocks turned and mirrored keep their hinge and swing", () => {
  // one wall along x, 200 thick; four doors: plain, mirrored, turned 180 (opens out), turned 180 and mirrored
  const faces = [[0, 0, 1000, 0], [1900, 0, 3000, 0], [3900, 0, 5000, 0], [5900, 0, 7000, 0], [7900, 0, 9000, 0],
    [0, 200, 1000, 200], [1900, 200, 3000, 200], [3900, 200, 5000, 200], [5900, 200, 7000, 200], [7900, 200, 9000, 200]];
  const jambs = [1000, 1900, 3000, 3900, 5000, 5900, 7000, 7900].map(x => [x, 0, x, 200]);
  const text = dxf({
    units: 4,
    blocks: { DOOR900: [LINE("0", 0, 0, 0, 900), ARC("0", 0, 0, 900, 0, 90)] },
    entities: [...lines("A-WALL", [...faces, ...jambs]),
      INSERT("A-DOOR", "DOOR900", 1000, 200),                         // hinge at the low end, opens to +y
      INSERT("A-DOOR", "DOOR900", 3900, 200, { sx: -1 }),             // mirrored: hinge at the high end, opens to +y
      INSERT("A-DOOR", "DOOR900", 5900, 0, { rot: 180 }),             // turned: hinge at the high end, opens to -y
      INSERT("A-DOOR", "DOOR900", 7000, 0, { rot: 180, sx: -1 })],    // turned and mirrored: hinge low, opens to -y
  });
  const r = convert(readDxf(text));
  assert.equal(r.walls.length, 1);
  const doors = r.openings.filter(o => o.kind === "door").sort((p, q) => hingeOf(r.walls, p, 100).x - hingeOf(r.walls, q, 100).x);
  assert.equal(doors.length, 4, JSON.stringify(r.openings));
  const want = [{ x: 1000, y: 200 }, { x: 3900, y: 200 }, { x: 5900, y: 0 }, { x: 7000, y: 0 }];
  doors.forEach((o, i) => assert.ok(near(hingeOf(r.walls, o, 100), want[i]), `door ${i}: ${JSON.stringify(hingeOf(r.walls, o, 100))}`));
});

test("metres with no layers and no units: still walls", () => {
  const text = dxf({ entities: [POLY("0", [[0, 0], [12, 0], [12, 9], [0, 9]]), POLY("0", [[0.23, 0.23], [11.77, 0.23], [11.77, 8.77], [0.23, 8.77]])] });
  const d = readDxf(text);
  assert.equal(d.units, "m");
  const r = convert(scaleTo(d, d.toMm));
  assert.equal(r.walls.length, 4);
  assert.ok(r.walls.every(w => Math.abs(w.thickness - 230) < 0.01));
  assert.equal(r.walls[0].typeId, "wt-par225");   // 230 is within 15 mm of the 225 parapet type (the nearest)
});

test("an L-shaped house with a curved wall and round columns", () => {
  // L: outer (0,0)-(8000,0)-(8000,4000)-(4000,4000)-(4000,8000)-(0,8000); 200 mm walls; a curved corner drawn with a bulge
  const outer = [[0, 0], [8000, 0], [8000, 4000], [4000, 4000], [4000, 8000], [0, 8000]];
  const inner = [[200, 200], [7800, 200], [7800, 3800], [3800, 3800], [3800, 7800], [200, 7800]];
  const text = dxf({ units: 4, entities: [POLY("WALLS", outer), POLY("WALLS", inner),
    // a free curved wall: two concentric arcs, radius 2900 and 3100 about (12000, 0), a quarter
    ARC("WALLS", 12000, 0, 2900, 0, 90), ARC("WALLS", 12000, 0, 3100, 0, 90),
    CIRCLE("S-COLS", 2000, 2000, 150), CIRCLE("S-COLS", 6000, 2000, 150)] });
  const r = convert(readDxf(text));
  assert.equal(r.walls.length, 6, JSON.stringify(r.walls));
  for (const [a, b] of [[[100, 100], [7900, 100]], [[7900, 100], [7900, 3900]], [[7900, 3900], [3900, 3900]], [[3900, 3900], [3900, 7900]], [[3900, 7900], [100, 7900]], [[100, 7900], [100, 100]]])
    assert.ok(hasWall(r.walls, { x: a[0], y: a[1] }, { x: b[0], y: b[1] }), `wall ${a}-${b}`);
  assert.equal(r.curved.length, 1);
  const c = r.curved[0];
  assert.ok(near(c.c, { x: 12000, y: 0 }) && Math.abs(c.r - 3000) < 0.01 && Math.abs(c.sweep - Math.PI / 2) < 1e-9 && c.thickness === 200);
  assert.deepEqual(r.columns.map(x => x.d), [300, 300]);
});

test("a bulged polyline is read as arcs, exactly", () => {
  const d = readDxf(dxf({ units: 4, entities: [POLY("0", [[0, 0], [2000, 0]], false, [1])] }));   // bulge 1: a half circle
  assert.equal(d.arcs.length, 1);
  assert.ok(near(d.arcs[0].c, { x: 1000, y: 0 }, 1e-9) && Math.abs(d.arcs[0].r - 1000) < 1e-9 && Math.abs(Math.abs(d.arcs[0].sweep) - Math.PI) < 1e-12);
});

test("a gap with nothing drawn in it is left open and reported", () => {
  const text = dxf({ units: 4, entities: lines("A-WALL", [[0, 0, 3000, 0], [4000, 0, 8000, 0], [0, 200, 3000, 200], [4000, 200, 8000, 200]]) });
  const r = convert(readDxf(text));
  assert.equal(r.walls.length, 2);
  assert.equal(r.issues.filter(i => i.kind === "gap").length, 1);
});

test("a big drawing converts quickly", () => {
  const segs = [];
  for (let i = 0; i < 50; i++) for (let j = 0; j < 50; j++) {
    const x = i * 6000, y = j * 6000;
    segs.push([x, y, x + 6000, y], [x, y + 200, x + 6000, y + 200], [x, y, x, y + 6000], [x + 200, y, x + 200, y + 6000], [x + 1000, y + 1000, x + 3000, y + 3000]);
  }
  const d = readDxf(dxf({ units: 4, entities: lines("A-WALL", segs) }));
  const t = performance.now();
  const r = convert(d);
  assert.ok(r.walls.length >= 100);
  assert.ok(performance.now() - t < 5000, `took ${Math.round(performance.now() - t)} ms`);
});

test("a window's written size sets its height; the drawing's dimensions can come too", () => {
  const DIM = (layer, ax, ay, bx, by, px, py, v) => ["0", "DIMENSION", "8", layer, "13", ax, "23", ay, "14", bx, "24", by, "11", px, "21", py, "42", v, "1", "<>"].map(String);
  const faces = [[0, 0, 2000, 0], [3500, 0, 8000, 0], [0, 200, 2000, 200], [3500, 200, 8000, 200], [2000, 0, 2000, 200], [3500, 0, 3500, 200], [2000, 80, 3500, 80], [2000, 120, 3500, 120]];
  const text = dxf({ units: 4, entities: [...lines("A-WALL", faces), TEXT("A-TEXT", 2300, -500, 150, "W2 1500x2100"),
    DIM("A-DIM", 0, 0, 8000, 300, 4000, -1200, 8000)] });
  const d = readDxf(text);
  assert.equal(d.counts.dims, 1);
  const r = convert(d);
  const w = r.openings.find(o => o.kind === "window");
  assert.ok(w && w.width === 1500 && w.height === 2100, JSON.stringify(r.openings));
  assert.ok(w.newType && w.newType.height === 2100 && /1500x2100/.test(w.newType.name), "no 1500 x 2100 type yet: a new one is made with that height");
  // the dimension measures 8,000 along x (its second point is higher up): brought along x, its line 1,200 below
  assert.equal(r.dims.length, 1);
  assert.deepEqual(r.dims[0].a, { x: 0, y: 0 }); assert.deepEqual(r.dims[0].b, { x: 8000, y: 0 });
  assert.ok(Math.abs(Math.abs(r.dims[0].offset) - 1200) < 1e-6);
});
