// Import plan, phase 3: CAD-made PDF. The phase 2 test house (inside walls in T-junctions, doors in every hand and
// swing, a double and a sliding door, casement, sliding and fixed windows) is drawn in Sketch, its plan lines are
// written into a real vector PDF at 1:100 on A3 (lines and curves, not a picture; with a title block saying
// "SCALE 1:100", a 5,000 mm dimension and a room name), and that PDF is imported through Import plan. The page is
// found to have real lines; the scale 1:100 and the A3 paper are read from the sheet; every wall, door and window
// comes back within 1 mm after scaling. A sheet with no scale written gets it from its dimensions; a sheet whose
// dimension does not match the scale is flagged; a page with few lines (a scan) still goes the picture way.
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { serve } from "./e2e_phase1.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const OUT = process.argv[2] || "out/sketch";
mkdirSync(join(OUT, "pdf_import"), { recursive: true });
const fails = [];
const check = (ok, msg) => { if (!ok) { fails.push(msg); console.log("FAIL", msg); } else console.log("ok  ", msg); };
const srv = await serve();
const url = `http://127.0.0.1:${srv.address().port}/sketch.html`;
const browser = await chromium.launch({ args: ["--use-gl=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", e => errors.push(e.message));
page.on("console", m => { if (m.type() === "error" && !/Warning: /.test(m.text())) errors.push(m.text()); });
await page.goto(url);
await page.waitForFunction(() => window.__sketch?.ready);

// ------------------------------------------------------------------ the house and its plan lines (mm)
const house = await page.evaluate(async () => {
  const M = await import("./assets/sketch/model.js"), W = await import("./assets/sketch/walls.js"), O = await import("./assets/sketch/openings.js"), E = await import("./assets/sketch/exports.js"), R = await import("./assets/sketch/dxfread.js");
  const a = window.__sketch, doc = M.newProject("PDF round trip");
  const P = (x, y) => ({ x, y });
  const wall = (id, p, q, typeId) => { const w = W.makeWall(doc, { a: P(...p), b: P(...q), typeId, baseLevelId: "lv-1", unconnectedHeight: 3000 }); w.id = id; doc.walls.push(w); };
  wall("W", [0, 0], [0, 9000], "wt-ext225"); wall("N", [0, 9000], [14000, 9000], "wt-ext225");
  wall("E", [14000, 9000], [14000, 0], "wt-ext225"); wall("S", [14000, 0], [0, 0], "wt-ext225");
  wall("I1", [7000, 0], [7000, 9000], "wt-int150"); wall("I2", [0, 4500], [7000, 4500], "wt-int100");
  const op = (id, kind, typeId, host, pos, flipFacing = false, flipHand = false) => { const o = O.makeOpening(doc, kind, typeId, host, pos, { flipFacing, flipHand }); o.id = id; doc.openings.push(o); };
  op("D1", "door", "dt-900", "S", 1500); op("D2", "door", "dt-900", "S", 3200, true); op("D3", "door", "dt-900", "S", 4900, false, true); op("D4", "door", "dt-900", "S", 11000, true, true);
  op("D5", "door", "dt-1800", "N", 3500); op("D6", "door", "dt-slide2400", "N", 10500);
  op("D7", "door", "dt-750", "I1", 2200, false, true); op("D8", "door", "dt-900", "I2", 2000, true);
  op("W1", "window", "wn-1200", "S", 8500); op("W2", "window", "wn-1500", "W", 2200); op("W3", "window", "wn-fixed", "E", 2500); op("W4", "window", "wn-1800", "E", 6500);
  a.loadDoc(M.normalize(doc));
  // the plan's own lines, as Sketch draws them (the same lines its DXF holds)
  const d = R.readDxf(E.planDxf(a, "lv-1").text);
  return { segs: d.segs.map(s => [s.a.x, s.a.y, s.b.x, s.b.y]), arcs: d.arcs.map(c => [c.c.x, c.c.y, c.r, c.start, c.sweep]), box: d.box };
});

// ------------------------------------------------------------------ a small vector PDF writer
const PT = 25.4 / 72, f4 = v => (Math.round(v * 10000) / 10000).toString();
/** Lines and arcs in real mm, drawn at 1:scale with the drawing's lower-left at (ox, oy) mm on an A3 sheet. */
function vectorPdf({ segs, arcs, box }, { scale = 100, texts = [], ox = 40, oy = 40, extraLines = [] }) {
  const W = 420 / PT, H = 297 / PT;
  // a transform puts paper millimetres into points, as CAD programs do
  const X = x => f4((x - box.x0) / scale + ox), Y = y => f4((y - box.y0) / scale + oy);
  const k = 1 / PT;
  let c = `q ${f4(k)} 0 0 ${f4(k)} 0 0 cm 0.2 0.2 0.2 RG 0.25 w 1 J\n`;
  for (const [ax, ay, bx, by] of segs) c += `${X(ax)} ${Y(ay)} m ${X(bx)} ${Y(by)} l S\n`;
  for (const [cx, cy, r, st, sw] of arcs) {   // each arc as curves of at most 90 degrees
    const n = Math.max(1, Math.ceil(Math.abs(sw) / (Math.PI / 2) - 1e-9)), dA = sw / n, kk = (4 / 3) * Math.tan(dA / 4);
    const pt = t => [cx + r * Math.cos(t), cy + r * Math.sin(t)];
    let [x0, y0] = pt(st);
    c += `${X(x0)} ${Y(y0)} m `;
    for (let i = 0; i < n; i++) {
      const t0 = st + i * dA, t1 = t0 + dA, [x1, y1] = pt(t1);
      const c1 = [x0 - kk * r * Math.sin(t0), y0 + kk * r * Math.cos(t0)], c2 = [x1 + kk * r * Math.sin(t1), y1 - kk * r * Math.cos(t1)];
      c += `${X(c1[0])} ${Y(c1[1])} ${X(c2[0])} ${Y(c2[1])} ${X(x1)} ${Y(y1)} c `;
      [x0, y0] = [x1, y1];
    }
    c += "S\n";
  }
  // the title block's frame and other paper lines (paper mm)
  c += "0 0 0 RG 0.5 w\n";
  for (const [ax, ay, bx, by] of extraLines) c += `${f4(ax)} ${f4(ay)} m ${f4(bx)} ${f4(by)} l S\n`;
  c += "Q\n";
  for (const t of texts) {   // [paper mm x, y, size mm, text, angle]
    const a = t[4] || 0, ca = Math.cos(a), sa = Math.sin(a), s = t[2] / PT;
    c += `BT /F1 1 Tf ${f4(s * ca)} ${f4(s * sa)} ${f4(-s * sa)} ${f4(s * ca)} ${f4(t[0] / PT)} ${f4(t[1] / PT)} Tm (${t[3]}) Tj ET\n`;
  }
  const objs = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${f4(W)} ${f4(H)}] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>`,
    `<< /Length ${c.length} >>\nstream\n${c}endstream`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  let out = "%PDF-1.4\n";
  const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map(o => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
// the title block, a dimension line (5,000 mm under the south wall) and a room name, at 1:100 with the drawing at (40, 40) mm
const px = x => (x - house.box.x0) / 100 + 40, py = y => (y - house.box.y0) / 100 + 40;
const frame = [[10, 10, 410, 10], [410, 10, 410, 287], [410, 287, 10, 287], [10, 287, 10, 10], [300, 10, 300, 50], [300, 50, 410, 50]];
const dimLine = [[px(0), py(-1500), px(5000), py(-1500)], [px(0), py(-1400), px(0), py(-1600)], [px(5000), py(-1400), px(5000), py(-1600)]];
const baseTexts = [[305, 40, 3.5, "OLLIC TEST HOUSE - GROUND FLOOR PLAN"], [305, 30, 3.5, "SCALE 1:100 @ A3"], [px(2500) - 4, py(-1500) + 1, 2.5, "5000"], [px(3000), py(6500), 3, "Living room"]];

async function importPdf(name, buf, { route = "walls" } = {}) {
  const pics = await page.evaluate(() => (window.__sketch.doc.refImages || []).length);
  await page.setInputFiles("#planInput", { name, mimeType: "application/pdf", buffer: buf });
  await page.waitForSelector("#ipWalls, #ipTrace", { timeout: 120000 });
  const seen = await page.evaluate(() => ({ scale: document.querySelector("#ipScale")?.value ?? null, dialog: document.querySelector("#dialogWrap").innerText, size: document.querySelector("#ipSize")?.textContent || "", vector: !!document.querySelector("#ipScale") }));
  if (!seen.vector) return { seen };
  await page.selectOption("#ipLevel", "new");
  await page.click(route === "walls" ? "#ipWalls" : "#ipTrace");
  if (route === "walls") await page.waitForSelector("#ipDone", { timeout: 120000 });
  else await page.waitForFunction(n => (window.__sketch.doc.refImages || []).length > n && document.querySelector("#dialogWrap").hidden, pics, { timeout: 120000 });
  const report = route === "walls" ? await page.evaluate(() => document.querySelector("#dialogWrap").innerText) : "";
  if (route === "walls") await page.click("#ipDone");
  return { seen, report };
}

// ------------------------------------------------------------------ 1:100, scale written on the sheet
const pdf1 = vectorPdf(house, { texts: baseTexts, extraLines: [...frame, ...dimLine] });
writeFileSync(join(OUT, "pdf_import", "house_1-100.pdf"), pdf1);
const r1 = await importPdf("House plan.pdf", pdf1);
check(r1.seen.vector, "the PDF page is found to have real lines (a CAD drawing, not a picture)");
check(r1.seen.scale === "100" && /written on the sheet/.test(r1.seen.dialog) && /A3, 420 x 297 mm/.test(r1.seen.dialog), `the scale 1:100 and A3 paper are read from the sheet ("${(r1.seen.dialog.match(/1:100[^.]*\.[^.]*\./) || [""])[0]}")`);
console.log("     report:", r1.report.replace(/\s+/g, " ").slice(0, 260));
check(!/dimension "5000"/.test(r1.report), "the 5,000 mm dimension agrees with the scale: no warning");

const cmp = await page.evaluate(async ({ shift }) => {
  const a = window.__sketch, d = a.doc, LV = await import("./assets/sketch/levels.js"), O = await import("./assets/sketch/openings.js");
  const lvs = LV.sorted(d), src = lvs[0].id, dst = lvs.at(-1).id;
  const th = w => d.wallTypes.find(t => t.id === w.typeId).thickness;
  const ws = id => d.walls.filter(w => w.baseLevelId === id);
  const S = p => ({ x: p.x + shift.x, y: p.y + shift.y });
  const near = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
  const wallErr = ws(src).map(w => {
    const best = ws(dst).map(v => ({ v, e: Math.max(Math.min(near(S(w.a), v.a) + near(S(w.b), v.b), near(S(w.a), v.b) + near(S(w.b), v.a)), Math.abs(th(w) - th(v))) })).sort((p, q) => p.e - q.e)[0];
    return { id: w.id, e: best ? best.e : 1e9, got: best && { a: best.v.a, b: best.v.b, t: th(best.v) } };
  });
  const look = o => {
    const f = O.openingFrame(d, o), t = f.t, face = o.flipFacing ? -1 : 1, hs = o.flipHand ? f.s1 : f.s0;
    return { id: o.id, kind: o.kind, style: t.style, width: t.width, mid: f.mid, hinge: { x: f.ax.c0.x + f.ax.u.x * hs, y: f.ax.c0.y + f.ax.u.y * hs }, opens: { x: f.ax.n.x * face, y: f.ax.n.y * face } };
  };
  const os = id => d.openings.filter(o => d.walls.find(w => w.id === o.hostWallId)?.baseLevelId === id).map(look);
  const got = os(dst);
  const opErr = os(src).map(o => {
    const best = got.map(g => ({ g, e: near(S(o.mid), g.mid) })).sort((p, q) => p.e - q.e)[0];
    if (!best) return { id: o.id, e: 1e9 };
    const g = best.g, single = o.kind === "door" && o.style === "single";
    const sameOpen = !single || (near(S(o.hinge), g.hinge) < 1 && o.opens.x * g.opens.x + o.opens.y * g.opens.y > 0.99);
    return { id: o.id, e: +best.e.toFixed(3), width: g.width - o.width, kind: g.kind === o.kind, style: g.style === o.style ? true : `${o.style} came back as ${g.style}`, sameOpen };
  });
  const rooms = d.texts.filter(t => t.levelId === dst).map(t => t.text);
  return { walls: [ws(src).length, ws(dst).length], wallErr, ops: [os(src).length, got.length], opErr, rooms };
}, { shift: { x: (40 - house.box.x0 / 100) * 100, y: (40 - house.box.y0 / 100) * 100 } });
check(cmp.walls[0] === cmp.walls[1], `as many walls come back: ${cmp.walls[1]} of ${cmp.walls[0]}`);
for (const w of cmp.wallErr) check(w.e <= 1, `wall ${w.id} within 1 mm after scaling (${w.e.toFixed(3)})${w.e > 1 ? " " + JSON.stringify(w.got) : ""}`);
check(cmp.ops[0] === cmp.ops[1], `as many doors and windows come back: ${cmp.ops[1]} of ${cmp.ops[0]}`);
for (const o of cmp.opErr) check(o.e <= 1 && Math.abs(o.width) <= 1 && o.kind && o.style === true && o.sameOpen, `${o.id} within 1 mm, same width, kind, style, hinge and swing (${JSON.stringify(o)})`);
check(cmp.rooms.includes("Living room") && !cmp.rooms.some(t => /SCALE|OLLIC TEST/.test(t)), `the room name comes in; the title block's words do not (${JSON.stringify(cmp.rooms)})`);

// ------------------------------------------------------------------ no scale written: the dimensions give it; a wrong one is flagged
const pdf2 = vectorPdf(house, { texts: [[px(2500) - 4, py(-1500) + 1, 2.5, "5000"], [px(-1800), py(4000) - 4, 2.5, "9000", Math.PI / 2]],
  extraLines: [...dimLine, [px(-1800), py(0), px(-1800), py(9000)]] });
const r2 = await importPdf("No scale.pdf", pdf2);
check(r2.seen.scale === "100" && /dimensions point to 1:100/.test(r2.seen.dialog), `no scale written: 1:100 is worked out from the dimensions (${r2.seen.scale})`);
const pdf3 = vectorPdf(house, { texts: [[305, 30, 3.5, "SCALE 1:100"], [px(2500) - 4, py(-1500) + 1, 2.5, "5200"]], extraLines: dimLine });
const r3 = await importPdf("Wrong dimension.pdf", pdf3);
check(/dimension "5200" measures 5,000 mm at 1:100/.test(r3.report), `a dimension that does not match the scale is flagged ("${(r3.report.match(/The dimension[^.]*\./) || [""])[0]}")`);
const pdf4 = vectorPdf(house, { scale: 50, ox: 10, oy: 10, texts: [[305, 30, 3.5, "SCALE 1:50 @ A3"]] });
const r4 = await importPdf("Half scale.pdf", pdf4, { route: "trace" });
const tr = await page.evaluate(() => { const a = window.__sketch, r = a.doc.refImages.at(-1); return { w: r.pxW * r.mmPerPx, tool: a.tool?.name, walls: a.doc.walls.filter(w => w.baseLevelId === a.levelId).length }; });
check(r4.seen.scale === "50" && tr.tool === "wall" && tr.walls === 0 && Math.abs(tr.w - (house.box.x1 - house.box.x0 + 400)) < 60, `at 1:50 "Trace over it instead" places the drawing at its true size (${Math.round(tr.w)} mm wide)`);

// ------------------------------------------------------------------ a page with few lines (a scan or a sketch) goes the picture way
const few = vectorPdf({ segs: [[0, 0, 5000, 0], [5000, 0, 5000, 4000]], arcs: [], box: { x0: 0, y0: 0, x1: 5000, y1: 4000 } }, {});
const r5 = await importPdf("Scan.pdf", few);
check(!r5.seen.vector && /Trace over it/.test(r5.seen.dialog), "a page with only a few lines is placed as a picture to trace over");
await page.click("#ipCancel").catch(() => {});

const words = await page.evaluate(() => document.body.innerText);
check(!/claude|anthropic|openai|gpt/i.test(words), "Ollic names only on the page");
check(!errors.length, `no page errors${errors.length ? ": " + errors.slice(0, 3).join(" | ") : ""}`);
await browser.close();
srv.close();
if (fails.length) { console.log(`\n${fails.length} failed`); process.exit(1); }
console.log("\nImport plan, phase 3 (CAD-made PDF): all passed");
