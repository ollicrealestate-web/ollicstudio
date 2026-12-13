// Import plan, phase 2: CAD drawings (DXF). A house is drawn in Ollic Sketch (outside walls, inside walls meeting
// them in T-junctions, single doors in all four hands and swings, a double door, a sliding door, casement, sliding and
// fixed windows), exported as a DXF plan, then imported through the Import plan dialog onto a new level. Every wall
// comes back within 1 mm (centreline and thickness) and every door and window within 1 mm (place, width, kind, style,
// hinge and swing). The import is one undo step; the drawing lies under it, locked, at its true scale; it gives 3D and
// IFC. Another DXF with no units, in metres, has its units guessed and shown. A 30 MB drawing is read away from the
// page: the page keeps answering while it is read. Ollic names only.
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { serve } from "./e2e_phase1.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const OUT = process.argv[2] || "out/sketch";
mkdirSync(OUT, { recursive: true });
const fails = [];
const check = (ok, msg) => { if (!ok) { fails.push(msg); console.log("FAIL", msg); } else console.log("ok  ", msg); };
const srv = await serve();
const url = `http://127.0.0.1:${srv.address().port}/sketch.html`;
const browser = await chromium.launch({ args: ["--use-gl=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", e => errors.push(e.message));
page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
await page.goto(url);
await page.waitForFunction(() => window.__sketch?.ready);

// ------------------------------------------------------------------ the house, drawn in Sketch, and its DXF
const made = await page.evaluate(async () => {
  const M = await import("./assets/sketch/model.js"), W = await import("./assets/sketch/walls.js"), O = await import("./assets/sketch/openings.js"), E = await import("./assets/sketch/exports.js");
  const a = window.__sketch, doc = M.newProject("Round trip");
  const P = (x, y) => ({ x, y });
  const wall = (id, p, q, typeId) => { const w = W.makeWall(doc, { a: P(...p), b: P(...q), typeId, baseLevelId: "lv-1", unconnectedHeight: 3000 }); w.id = id; doc.walls.push(w); };
  // clockwise outside walls (outside on the left): west, north, east, south; 14 x 9 m
  wall("W", [0, 0], [0, 9000], "wt-ext225"); wall("N", [0, 9000], [14000, 9000], "wt-ext225");
  wall("E", [14000, 9000], [14000, 0], "wt-ext225"); wall("S", [14000, 0], [0, 0], "wt-ext225");
  // inside walls, each end on an outside wall's centreline (T-junctions), and one meeting another inside wall
  wall("I1", [7000, 0], [7000, 9000], "wt-int150");
  wall("I2", [0, 4500], [7000, 4500], "wt-int100");
  const op = (id, kind, typeId, host, pos, flipFacing = false, flipHand = false) => { const o = O.makeOpening(doc, kind, typeId, host, pos, { flipFacing, flipHand }); o.id = id; doc.openings.push(o); };
  // the south wall runs from x = 14000 to 0
  op("D1", "door", "dt-900", "S", 1500); op("D2", "door", "dt-900", "S", 3200, true); op("D3", "door", "dt-900", "S", 4900, false, true); op("D4", "door", "dt-900", "S", 11000, true, true);
  op("D5", "door", "dt-1800", "N", 3500);                     // double
  op("D6", "door", "dt-slide2400", "N", 10500);               // sliding
  op("D7", "door", "dt-750", "I1", 2200, false, true);        // an inside door
  op("D8", "door", "dt-900", "I2", 2000, true);
  op("W1", "window", "wn-1200", "S", 8500); op("W2", "window", "wn-1500", "W", 2200); op("W3", "window", "wn-fixed", "E", 2500); op("W4", "window", "wn-1800", "E", 6500);
  a.loadDoc(M.normalize(doc));
  return { dxf: E.planDxf(a, "lv-1").text };
});
mkdirSync(join(OUT, "dxf_import"), { recursive: true });   // apart from the exports the sheet checker reads
writeFileSync(join(OUT, "dxf_import", "roundtrip.dxf"), made.dxf);
check(made.dxf.length > 1000, `the house exports as a DXF plan (${made.dxf.length.toLocaleString("en-GB")} characters)`);

/** Imports a DXF through the dialog. route: "walls" or "trace"; level: a level id or "new". */
async function importDxf(name, text, { route = "walls", level = "new", units = null, roles = null } = {}) {
  const pics = await page.evaluate(() => (window.__sketch.doc.refImages || []).length);
  await page.setInputFiles("#planInput", { name, mimeType: "application/dxf", buffer: Buffer.from(text) });
  await page.waitForSelector("#ipWalls", { timeout: 120000 });
  const seen = await page.evaluate(() => ({ units: document.querySelector("#ipUnits").value, size: document.querySelector("#ipSize").textContent, layers: document.querySelectorAll("[data-layer]").length, dialog: document.querySelector("#dialogWrap").innerText }));
  if (units) await page.selectOption("#ipUnits", units);
  for (const [layer, role] of Object.entries(roles || {})) await page.selectOption(`[data-layer="${layer}"]`, role);
  await page.selectOption("#ipLevel", level);
  await page.click(route === "walls" ? "#ipWalls" : "#ipTrace");
  if (route === "walls") await page.waitForSelector("#ipDone", { timeout: 120000 });
  else await page.waitForFunction(n => (window.__sketch.doc.refImages || []).length > n && document.querySelector("#dialogWrap").hidden, pics, { timeout: 120000 });
  const report = route === "walls" ? await page.evaluate(() => document.querySelector("#dialogWrap").innerText) : "";
  return { seen, report };
}

const before = await page.evaluate(() => ({ undo: window.__sketch.history?.undoStack?.length ?? null, walls: window.__sketch.doc.walls.length }));
const imp = await importDxf("Round trip.dxf", made.dxf, { roles: { PLAN: "walls" } });
check(imp.seen.units === "mm", `the units are read from the file: ${imp.seen.units}`);
const [sw, sh] = (imp.seen.size.match(/([\d.]+) m by ([\d.]+) m/) || []).slice(1).map(Number);
check(sw >= 14 && sw < 16 && sh >= 9 && sh < 12, `the size is shown, with the dimensions round it: "${imp.seen.size}"`);
console.log("     report:", imp.report.replace(/\s+/g, " ").slice(0, 300));
await page.click("#ipDone");

// ------------------------------------------------------------------ compare
const cmp = await page.evaluate(async () => {
  const a = window.__sketch, d = a.doc, LV = await import("./assets/sketch/levels.js"), O = await import("./assets/sketch/openings.js");
  const lvs = LV.sorted(d), src = lvs[0].id, dst = lvs.at(-1).id;
  const th = w => d.wallTypes.find(t => t.id === w.typeId).thickness;
  const ws = id => d.walls.filter(w => w.baseLevelId === id);
  const near = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
  const wallErr = ws(src).map(w => {
    const best = ws(dst).map(v => ({ v, e: Math.max(Math.min(near(w.a, v.a) + near(w.b, v.b), near(w.a, v.b) + near(w.b, v.a)), Math.abs(th(w) - th(v))) })).sort((p, q) => p.e - q.e)[0];
    return { id: w.id, e: best ? best.e : 1e9, got: best && { a: best.v.a, b: best.v.b, t: th(best.v) } };
  });
  // an opening by where it is: centre, width, hinge and the side it opens to
  const look = o => {
    const f = O.openingFrame(d, o), t = f.t, w = f.w;
    const n = { x: f.ax.n.x, y: f.ax.n.y }, face = o.flipFacing ? -1 : 1;
    const hingeS = o.flipHand ? f.s1 : f.s0, hinge = { x: f.ax.c0.x + f.ax.u.x * hingeS, y: f.ax.c0.y + f.ax.u.y * hingeS };
    return { id: o.id, kind: o.kind, style: t.style, width: t.width, mid: f.mid, hinge, opens: { x: n.x * face, y: n.y * face }, wallT: th(w) };
  };
  const os = id => d.openings.filter(o => d.walls.find(w => w.id === o.hostWallId)?.baseLevelId === id).map(look);
  const got = os(dst);
  const opErr = os(src).map(o => {
    const best = got.map(g => ({ g, e: near(o.mid, g.mid) })).sort((p, q) => p.e - q.e)[0];
    if (!best) return { id: o.id, e: 1e9 };
    const g = best.g, single = o.kind === "door" && o.style === "single";
    const sameOpen = !single || (near(o.hinge, g.hinge) < 1 && o.opens.x * g.opens.x + o.opens.y * g.opens.y > 0.99);
    return { id: o.id, e: best.e, width: g.width - o.width, kind: g.kind === o.kind, style: g.style === o.style ? true : `${o.style} came back as ${g.style}`, sameOpen };
  });
  const pic = (d.refImages || []).find(r => r.levelId === dst);
  return { walls: [ws(src).length, ws(dst).length], wallErr, ops: [os(src).length, got.length], opErr, pic: pic && { locked: pic.locked, kind: pic.kind, mmPerPx: pic.mmPerPx, scaled: pic.scaled } };
});
check(cmp.walls[0] === cmp.walls[1], `as many walls come back: ${cmp.walls[1]} of ${cmp.walls[0]}`);
for (const w of cmp.wallErr) check(w.e <= 1, `wall ${w.id} within 1 mm (${w.e.toFixed(3)})${w.e > 1 ? " " + JSON.stringify(w.got) : ""}`);
check(cmp.ops[0] === cmp.ops[1], `as many doors and windows come back: ${cmp.ops[1]} of ${cmp.ops[0]}`);
for (const o of cmp.opErr) check(o.e <= 1 && Math.abs(o.width) <= 1 && o.kind && o.style === true && o.sameOpen, `${o.id} within 1 mm, same width, kind and style, same hinge and swing (${JSON.stringify(o)})`);
check(cmp.pic?.locked && cmp.pic.kind === "dxf" && cmp.pic.scaled, `the drawing is under the plan, locked, at its true scale (${JSON.stringify(cmp.pic)})`);

const src = await page.evaluate(() => { const a = window.__sketch, lv = a.levelId; return a.doc.walls.filter(w => w.baseLevelId === lv).map(w => w.source?.file); });
check(src.length && src.every(f => f === "Round trip"), `each imported wall notes the file it came from, and nothing else marks it (${src[0]})`);
// one undo step takes it all away; redo brings it back
const und = await page.evaluate(() => {
  const a = window.__sketch, n = a.doc.walls.length, levels = a.doc.levels.length;
  a.history.undo(); a.refresh?.(); const after = { walls: a.doc.walls.length, levels: a.doc.levels.length, pics: (a.doc.refImages || []).length };
  a.history.redo(); return { n, levels, after, back: a.doc.walls.length };
});
check(und.after.walls === und.n - cmp.walls[1] && und.after.levels === und.levels - 1 && und.back === und.n, `one undo removes the whole import, redo brings it back (${JSON.stringify(und)})`);

// it is a real model: 3D and IFC have the imported walls
const real = await page.evaluate(async () => {
  const a = window.__sketch, I = await import("./assets/sketch/ifc.js"), THREE = await import("three");
  const ifc = I.modelIfc(a, THREE, { name: "Round trip" });
  const text = typeof ifc === "string" ? ifc : ifc.text || "";
  return { walls: (text.match(/IFCWALL/g) || []).length, doors: (text.match(/IFCDOOR\(/g) || []).length, windows: (text.match(/IFCWINDOW\(/g) || []).length, ollicOnly: !/claude|anthropic/i.test(text) };
});
check(real.walls >= cmp.walls[0] * 2 && real.doors >= 16 && real.windows >= 8, `the IFC has both levels' walls, doors and windows (${JSON.stringify(real)})`);

// ------------------------------------------------------------------ no units, in metres: guessed and shown
const metres = ["0", "SECTION", "2", "ENTITIES",
  ...[[0, 0, 12, 0], [12, 0, 12, 9], [12, 9, 0, 9], [0, 9, 0, 0], [0.2, 0.2, 11.8, 0.2], [11.8, 0.2, 11.8, 8.8], [11.8, 8.8, 0.2, 8.8], [0.2, 8.8, 0.2, 0.2]]
    .flatMap(([ax, ay, bx, by]) => ["0", "LINE", "8", "0", "10", ax, "20", ay, "11", bx, "21", by]), "0", "ENDSEC", "0", "EOF"].join("\n");
const m = await importDxf("No units.dxf", metres);
check(m.seen.units === "m" && /guess/i.test(m.seen.dialog) && /12 m by 9 m/.test(m.seen.size), `units missing: metres guessed and said so ("${m.seen.size}")`);
const mw = await page.evaluate(() => { const a = window.__sketch; return a.doc.walls.filter(w => w.baseLevelId === a.levelId).length; });
check(mw === 4, `the metre drawing gives 4 walls (${mw})`);
await page.click("#ipDone");

// ------------------------------------------------------------------ only part of the drawing: a box dragged on the picture
await page.setInputFiles("#planInput", { name: "Part.dxf", mimeType: "application/dxf", buffer: Buffer.from(made.dxf) });
await page.waitForSelector("#ipWalls", { timeout: 120000 });
const bb = await page.locator("#ipPrev").boundingBox();
await page.mouse.move(bb.x + 4, bb.y + 4); await page.mouse.down();
await page.mouse.move(bb.x + bb.width * 0.3, bb.y + bb.height * 0.5, { steps: 6 }); await page.mouse.move(bb.x + bb.width * 0.45, bb.y + bb.height - 4, { steps: 6 }); await page.mouse.up();
const remembered = await page.evaluate(() => document.querySelector('[data-layer="PLAN"]').value);
check(remembered === "walls", `the layer roles chosen last time are remembered (PLAN: ${remembered})`);
const part = await page.evaluate(() => ({ note: document.querySelector("#ipRegionNote").textContent, whole: !document.querySelector("#ipWhole").hidden, size: document.querySelector("#ipSize").textContent }));
await page.selectOption("#ipLevel", "new");
await page.click("#ipWalls");
await page.waitForSelector("#ipDone", { timeout: 120000 });
await page.click("#ipDone");
const pw = await page.evaluate(() => { const a = window.__sketch; return a.doc.walls.filter(w => w.baseLevelId === a.levelId).map(w => [w.a, w.b]); });
const xs = pw.flatMap(([a, b]) => [a.x, b.x]);
check(part.whole && /part/i.test(part.note) && pw.length >= 2 && pw.length < 6 && Math.max(...xs) <= 7100,
  `a box dragged on the picture imports only that part (${pw.length} walls, up to x = ${Math.round(Math.max(...xs))}; "${part.size}")`);

// ------------------------------------------------------------------ a broken file says so plainly
await page.setInputFiles("#planInput", { name: "Broken.dxf", mimeType: "application/dxf", buffer: Buffer.from("0\nSECTION\n2\nENTITIES\n0\nLINE\n8\n0\n10\nabc\n0\nENDSEC\n0\nEOF\n") });
await page.waitForFunction(() => /nothing drawn|could not be read/i.test(document.querySelector(".toast, #toast")?.textContent || document.body.innerText), null, { timeout: 30000 }).catch(() => {});
const brokenMsg = await page.evaluate(() => document.body.innerText.match(/[^\n]*(nothing drawn|could not be read)[^\n]*/i)?.[0] || "");
check(/nothing drawn in this DXF file's model space|could not be read/i.test(brokenMsg), `a broken DXF says so plainly ("${brokenMsg}")`);

// ------------------------------------------------------------------ trace over it instead
const t = await importDxf("Trace.dxf", made.dxf, { route: "trace", level: "new" });
const tr = await page.evaluate(() => { const a = window.__sketch, r = a.doc.refImages.at(-1); return { tool: a.tool?.name, levelWalls: a.doc.walls.filter(w => w.baseLevelId === a.levelId).length, pic: { locked: r.locked, scaled: r.scaled, level: r.levelId === a.levelId } }; });
check(tr.levelWalls === 0 && tr.tool === "wall" && tr.pic.locked && tr.pic.scaled && tr.pic.level, `"Trace over it instead" places the drawing at its true scale with no walls (${JSON.stringify(tr)})`);
void t;

// ------------------------------------------------------------------ a 30 MB drawing: the page keeps answering while it is read
// the file is made in the page first, so only the reading is timed
const big = await page.evaluate(() => {
  const parts = ["0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n4\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n"];
  let n = 0, size = parts[0].length;
  for (let i = 0; size < 30e6; i++) {
    const x = (i % 400) * 3000, y = Math.floor(i / 400) * 3000;
    for (const [ax, ay, bx, by] of [[x, y, x + 3000, y], [x, y + 150, x + 3000, y + 150], [x, y, x, y + 3000], [x + 150, y, x + 150, y + 3000], [x + 500, y + 500, x + 900, y + 2300]]) {
      const s = `0\nLINE\n8\nA-WALL\n10\n${ax}\n20\n${ay}\n11\n${bx}\n21\n${by}\n`; parts.push(s); size += s.length; n++;
    }
  }
  parts.push("0\nENDSEC\n0\nEOF\n");
  window.__bigFile = new File([parts.join("")], "Big.dxf", { type: "application/dxf" });
  return { size, n };
});
await page.evaluate(() => {
  window.__gaps = []; let last = performance.now();
  window.__tick = setInterval(() => { const t = performance.now(); window.__gaps.push(t - last); last = t; }, 50);
  const dt = new DataTransfer(); dt.items.add(window.__bigFile);
  const inp = document.querySelector("#planInput"); inp.files = dt.files; inp.dispatchEvent(new Event("change"));
});
const t0 = Date.now();
await page.waitForSelector("#ipWalls", { timeout: 300000 });
const readMs = Date.now() - t0;
const gaps = await page.evaluate(() => { clearInterval(window.__tick); const g = window.__gaps; return { max: Math.max(...g), n: g.length }; });
check(gaps.max < 1000, `a ${(big.size / 1e6).toFixed(1)} MB drawing (${big.n.toLocaleString("en-GB")} lines) is read in ${(readMs / 1000).toFixed(1)} s away from the page; the page's longest pause was ${Math.round(gaps.max)} ms`);
await page.click("#ipCancel");

// ------------------------------------------------------------------ the DWG message stays; Ollic names only
const words = await page.evaluate(() => document.body.innerText + [...document.querySelectorAll("[title]")].map(e => e.title).join(" "));
check(!/claude|anthropic|openai|gpt/i.test(words), "Ollic names only on the page");
await page.screenshot({ path: join(OUT, "dxf_import.png") });
check(!errors.length, `no page errors${errors.length ? ": " + errors.slice(0, 3).join(" | ") : ""}`);

await browser.close();
srv.close();
if (fails.length) { console.log(`\n${fails.length} failed`); process.exit(1); }
console.log("\nall passed");
