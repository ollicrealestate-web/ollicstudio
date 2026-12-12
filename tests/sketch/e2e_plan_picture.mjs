// Import plan, phase 1: a plan picture to trace over. A test plan is drawn at a known scale (1 pixel = 10 mm): a
// 10 x 8 m house with 255 mm walls drawn as two face lines, a 5,000 mm dimension line and a 3,600 mm line. It is
// imported as PNG, JPEG and a PDF page; its scale is set on the 5,000 mm line, and the 3,600 mm line then reads within
// 0.5%. A copy turned 7 degrees comes square within 0.1 degrees. Drawing over it snaps to its lines (within 1 screen
// pixel of the face). The wall thickness is read from it. The picture is never in a plan sheet, DXF, IFC or 3D. Show,
// hide and fade work; undo removes an import in one step; a reload brings the picture back; on a phone, two taps set
// the scale. A DWG gets the "save as DXF" message.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { serve } from "./e2e_phase1.mjs";

const require = createRequire(import.meta.url);
const { chromium, devices } = require("playwright");
const OUT = process.argv[2] || "out/sketch";
mkdirSync(OUT, { recursive: true });
const fails = [];
const check = (ok, msg) => { if (!ok) { fails.push(msg); console.log("FAIL", msg); } else console.log("ok  ", msg); };
const srv = await serve();
const url = `http://127.0.0.1:${srv.address().port}/sketch.html`;
const browser = await chromium.launch({ args: ["--use-gl=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist"] });

// ------------------------------------------------------------------ the test plan, drawn in a browser
// pixel (u, v) of the plan for a point (x, y) in mm: 10 mm a pixel, origin at pixel (100, 1000), y up
const U = x => 100 + x / 10, V = y => 1000 - y / 10;
const PLAN = { w: 1300, h: 1100 };
const LINES = {
  dim5000: [[0, -600], [5000, -600]],        // a dimension line, 5,000 mm
  check3600: [[11000, 0], [11000, 3600]],    // another length, 3,600 mm
  outerSouth: [[0, 0], [10000, 0]],          // the south wall's outer face
  innerSouth: [[255, 255], [9745, 255]],     // its inner face
};
async function makePlans(page, turnDeg = 0) {
  return page.evaluate(async ({ PLAN, LINES, turnDeg }) => {
    const U = x => 100 + x / 10, V = y => 1000 - y / 10;
    const c = document.createElement("canvas"); c.width = PLAN.w; c.height = PLAN.h;
    const g = c.getContext("2d");
    g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
    g.translate(c.width / 2, c.height / 2); g.rotate((turnDeg * Math.PI) / 180); g.translate(-c.width / 2, -c.height / 2);
    g.strokeStyle = "#111"; g.lineWidth = 2; g.lineCap = "butt";
    const line = (a, b) => { g.beginPath(); g.moveTo(U(a[0]), V(a[1])); g.lineTo(U(b[0]), V(b[1])); g.stroke(); };
    const rect = (x0, y0, x1, y1) => { line([x0, y0], [x1, y0]); line([x1, y0], [x1, y1]); line([x1, y1], [x0, y1]); line([x0, y1], [x0, y0]); };
    rect(0, 0, 10000, 8000); rect(255, 255, 9745, 7745);            // the walls' two faces
    line([5000, 255], [5000, 7745]); line([5100, 255], [5100, 7745]); // an inside wall
    g.lineWidth = 1.5; line(...LINES.dim5000); line([0, -450], [0, -750]); line([5000, -450], [5000, -750]);
    line(...LINES.check3600);
    g.fillStyle = "#111"; g.font = "28px sans-serif"; g.fillText("5000", U(2200), V(-480));
    const out = {};
    for (const [k, type] of [["png", "image/png"], ["jpg", "image/jpeg"]]) {
      const b = await new Promise(r => c.toBlob(r, type, 0.9));
      const u8 = new Uint8Array(await b.arrayBuffer()); let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
      out[k] = btoa(s);
    }
    // a PDF of the same drawing (one page), made by Sketch's own PDF writer
    const E = await import("./assets/sketch/exports.js");
    const pdf = await E.pdfFromCanvas(c, 330, 279.4);
    const u8 = new Uint8Array(await pdf.arrayBuffer()); let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
    out.pdf = btoa(s);
    return out;
  }, { PLAN, LINES, turnDeg });
}

// ------------------------------------------------------------------ helpers on the Sketch page
async function openSketch(p) {
  await p.goto(url);
  await p.waitForFunction(() => window.__sketch?.ready && window.__sketch.plan.w > 10);
}
async function fresh(p) {
  await p.evaluate(async () => { const M = await import("./assets/sketch/model.js"); window.__sketch.store.startNew(M.newProject("Picture test")); window.__sketch.setTool("select"); });
}
async function importFile(p, name, b64, mime) {
  await p.setInputFiles("#planInput", { name, mimeType: mime, buffer: Buffer.from(b64, "base64") });
}
async function importAndTrace(p, name, b64, mime) {
  await importFile(p, name, b64, mime);
  await p.waitForSelector("#ipTrace", { timeout: 30000 });
  await p.click("#ipTrace");
  await p.waitForFunction(() => window.__sketch.tool.name === "pictureScale" && (window.__sketch.doc.refImages || []).length > 0, null, { timeout: 30000 });
  await p.waitForFunction(() => { const a = window.__sketch, r = a.doc.refImages.at(-1); return !!a.pictures.bitmap(r); }, null, { timeout: 30000 });
}
/** Screen position (in the page) of a plan picture's pixel; the last picture unless `id`. Picture pixels scale with
 *  its own size (a PDF page is drawn at a different size than the test plan). */
async function screenOf(p, u, v, id) {
  return p.evaluate(async ([u, v, id]) => {
    const a = window.__sketch, R = await import("./assets/sketch/refimage.js");
    const r = id ? a.doc.refImages.find(x => x.id === id) : a.doc.refImages.at(-1);
    const k = r.pxW / 1300, s = a.plan.toScreen(R.pxToModel(r, u * k, v * k)), box = a.plan.canvas.getBoundingClientRect();
    return { x: box.left + s.x, y: box.top + s.y };
  }, [u, v, id]);
}
async function clickPx(p, u, v) { const s = await screenOf(p, u, v); await p.mouse.move(s.x, s.y); await p.mouse.click(s.x, s.y); }
async function answer(p, text) { await p.waitForSelector("#askIn"); await p.fill("#askIn", text); await p.click("#askYes"); }
async function setScaleAndCheck(p, label) {
  // the 5,000 mm dimension line's two ticks, then 5000
  const [a, b] = LINES.dim5000;
  await clickPx(p, U(a[0]), V(a[1])); await clickPx(p, U(b[0]), V(b[1]));
  await answer(p, "5000");
  await p.waitForFunction(() => window.__sketch.doc.refImages.at(-1).scaled);
  // the 3,600 mm line: read with the check
  const [c, d] = LINES.check3600;
  await p.evaluate(() => { window.__sketch.lastPictureReading = null; });
  await clickPx(p, U(c[0]), V(c[1])); await clickPx(p, U(d[0]), V(d[1]));
  await p.waitForFunction(() => window.__sketch.lastPictureReading != null);
  const read = await p.evaluate(() => window.__sketch.lastPictureReading);
  check(Math.abs(read - 3600) / 3600 <= 0.005, `${label}: scale set on the 5,000 mm line; the 3,600 mm line reads ${read.toFixed(1)} mm (${((Math.abs(read - 3600) / 3600) * 100).toFixed(2)}% off, 0.5% allowed)`);
  await p.keyboard.press("Escape");
}

const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", e => errors.push(e.message));
await openSketch(page);
const plans = await makePlans(page), turned = await makePlans(page, 7);

// ------------------------------------------------------------------ scale, on PNG, JPEG and a PDF page
await fresh(page);
await importAndTrace(page, "Ground floor plan.png", plans.png, "image/png");
const placed = await page.evaluate(() => { const r = window.__sketch.doc.refImages[0]; return { ...r, tool: window.__sketch.tool.name }; });
check(placed.pxW === 1300 && placed.pxH === 1100 && placed.opacity === 0.5 && placed.visible && placed.file === null && placed.levelId === "lv-1",
  `the plan is placed under the drawing on Level 1, faded to 50%, kept in this browser (${placed.pxW} x ${placed.pxH})`);
await page.screenshot({ path: join(OUT, "plan-picture-placed.png") });
await setScaleAndCheck(page, "PNG");
await page.screenshot({ path: join(OUT, "plan-picture-scaled.png") });

await fresh(page);
await importAndTrace(page, "Ground floor plan.jpg", plans.jpg, "image/jpeg");
await setScaleAndCheck(page, "JPEG");

await fresh(page);
await importAndTrace(page, "Ground floor plan.pdf", plans.pdf, "application/pdf");
const pdfPic = await page.evaluate(() => { const r = window.__sketch.doc.refImages[0]; return { w: r.pxW, h: r.pxH, paper: r.paperMm }; });
check(pdfPic.w > 1300 && Math.abs(pdfPic.paper.w - 330) < 0.5, `a PDF page is drawn at 200 dpi (${pdfPic.w} x ${pdfPic.h} pixels, paper ${pdfPic.paper.w.toFixed(0)} x ${pdfPic.paper.h.toFixed(0)} mm)`);
await setScaleAndCheck(page, "PDF page");

// ------------------------------------------------------------------ straighten a picture turned 7 degrees
await fresh(page);
await importAndTrace(page, "Turned plan.png", turned.png, "image/png");
await page.keyboard.press("Escape");
await page.evaluate(() => window.__sketch.setTool("pictureStraighten"));
// two points along the south wall's outer face, where the turned drawing has them
const turnedPx = (x, y) => { const cx = PLAN.w / 2, cy = PLAN.h / 2, a = (7 * Math.PI) / 180, dx = U(x) - cx, dy = V(y) - cy; return [cx + dx * Math.cos(a) - dy * Math.sin(a), cy + dx * Math.sin(a) + dy * Math.cos(a)]; };
for (const x of [1000, 9000]) { const [u, v] = turnedPx(x, 0); await clickPx(page, u, v); }
await page.waitForFunction(() => Math.abs(window.__sketch.doc.refImages[0].rotationDeg || 0) > 1);
const square = await page.evaluate(async ([a, b]) => {
  const R = await import("./assets/sketch/refimage.js"), r = window.__sketch.doc.refImages[0], p = R.pxToModel(r, ...a), q = R.pxToModel(r, ...b);
  return (Math.atan2(q.y - p.y, q.x - p.x) * 180) / Math.PI;
}, [turnedPx(1000, 0), turnedPx(9000, 0)]);
check(Math.abs(square) <= 0.1, `a picture turned 7° comes square: its wall is now ${square.toFixed(3)}° off level (0.1° allowed)`);

// ------------------------------------------------------------------ drawing over it: snapping to its lines
await fresh(page);
await importAndTrace(page, "Ground floor plan.png", plans.png, "image/png");
await setScaleAndCheck(page, "PNG again");
await page.evaluate(() => window.__sketch.setTool("wall"));
const near = await screenOf(page, U(3000), V(255) - 3);     // 3 picture pixels off the inner face, inside the room
await page.mouse.move(near.x, near.y);
await page.mouse.move(near.x + 1, near.y);
const snapped = await page.evaluate(async y => {
  const a = window.__sketch, R = await import("./assets/sketch/refimage.js"), r = a.doc.refImages[0], s = a.snap;
  if (!s) return null;
  const face = R.pxToModel(r, 100 + 3000 / 10, y);    // where the inner face is drawn, on the plan
  const onePx = a.plan.px(1);
  return { kind: s.kind, offMm: Math.abs(s.point.y - face.y), onePx };
}, V(255));
check(snapped?.kind === "picture" && snapped.offMm <= snapped.onePx, `drawing a wall snaps to the picture's line, ${snapped ? (snapped.offMm / snapped.onePx).toFixed(2) : "?"} screen pixels from the face (1 allowed)`);
await page.screenshot({ path: join(OUT, "plan-picture-snap.png") });
await page.keyboard.press("Escape"); await page.keyboard.press("Escape");

// the wall's thickness, read from the picture: 255 mm, the 225 mm block wall type
await page.evaluate(() => window.__sketch.setTool("pictureThickness"));
await clickPx(page, U(3000), V(0)); await clickPx(page, U(3000), V(255));
await page.waitForFunction(() => window.__sketch.tool.name === "wall");
const wt = await page.evaluate(() => window.__sketch.tool.typeId);
check(wt === "wt-ext225", `Wall Thickness reads the drawn wall and picks the 255 mm wall type (${wt})`);
await page.keyboard.press("Escape");

// ------------------------------------------------------------------ never part of the building
const exportsSame = await page.evaluate(async () => {
  const a = window.__sketch, E = await import("./assets/sketch/exports.js"), I = await import("./assets/sketch/ifc.js"), THREE = await import("three");
  // a wall, so there is a building to export
  const W = await import("./assets/sketch/walls.js"), G = await import("./assets/sketch/geom.js");
  a.commit("wall", doc => { doc.walls.push(W.makeWall(doc, { a: G.P(0, 0), b: G.P(10000, 0), baseLevelId: "lv-1", topLevelId: null, unconnectedHeight: 3000, typeId: "wt-ext225" })); });
  // every export, watched: none of them may draw or even look at the picture
  let touched = 0;
  const bitmap = a.pictures.bitmap.bind(a.pictures);
  a.pictures.bitmap = r => { touched++; return bitmap(r); };
  const sheet = E.planSheet(a, "lv-1", "100"), dxf = E.planDxf(a, "lv-1").text, ifc = I.modelIfc(a, THREE, { name: "x" }).text;
  a.pictures.bitmap = bitmap;
  const name = a.doc.refImages[0].name;
  const scene3d = []; a.view3d?.scene?.traverse(o => { const im = o.material?.map?.image; if (im && (im.width === 1300 || im.width === 2598)) scene3d.push(o.name); });
  return { touched, sheet: !!sheet.canvas, dxfClean: !dxf.includes(name), ifcClean: !ifc.includes(name) && !/refImage|picture/i.test(ifc), in3d: scene3d.length, json: !JSON.stringify(a.doc).includes("data:image") };
});
check(exportsSame.touched === 0 && exportsSame.sheet && exportsSame.dxfClean && exportsSame.ifcClean && exportsSame.in3d === 0 && exportsSame.json,
  `the picture is not in the plan sheet, DXF, IFC or 3D, and its pixels are not in the sketch file (${JSON.stringify(exportsSame)})`);

// ------------------------------------------------------------------ show, hide, fade; undo
await page.keyboard.press("P"); await page.keyboard.press("V");
await page.waitForSelector(".ip-pic");
await page.uncheck('.ip-pic [data-k="visible"]');
check(await page.evaluate(() => window.__sketch.pictures.shown().length === 0 && window.__sketch.doc.refImages[0].visible === false), "Pictures > Show off hides it");
await page.check('.ip-pic [data-k="visible"]');
await page.evaluate(() => { const f = document.querySelector('.ip-pic [data-k="opacity"]'); f.value = "80"; f.dispatchEvent(new Event("input")); f.dispatchEvent(new Event("change")); });
check(await page.evaluate(() => window.__sketch.doc.refImages[0].opacity === 0.8 && window.__sketch.pictures.shown().length === 1), "shown again, and faded to 80%");
await page.click("#ipDone");

await fresh(page);
await importAndTrace(page, "Undo me.png", plans.png, "image/png");
await page.keyboard.press("Escape");
await page.evaluate(() => window.__sketch.setTool("select"));
await page.click("#planCanvas", { position: { x: 5, y: 5 } }).catch(() => {});
await page.keyboard.press("Control+z");
check(await page.evaluate(() => window.__sketch.doc.refImages.length === 0), "one Undo removes the import");
await page.keyboard.press("Control+y");
check(await page.evaluate(() => window.__sketch.doc.refImages.length === 1), "Redo brings it back");

// ------------------------------------------------------------------ a reload brings it back (kept in this browser)
await page.waitForTimeout(900);                          // the browser copy is written 0.6 s after a change
await openSketch(page);
await page.waitForFunction(() => window.__sketch.doc.refImages?.length === 1 && !!window.__sketch.pictures.bitmap(window.__sketch.doc.refImages[0]), null, { timeout: 20000 });
check(true, "after a reload the picture is back, from this browser");

// ------------------------------------------------------------------ DWG
await page.setInputFiles("#planInput", { name: "House.dwg", mimeType: "application/acad", buffer: Buffer.from("AC1032\0\0\0\0\0\0binary drawing") });
await page.waitForSelector("#ipOk");
const dwgText = await page.textContent("#dialog");
check(/Save As/.test(dwgText) && /DXF/.test(dwgText) && await page.evaluate(() => window.__sketch.doc.refImages.length === 1), "a DWG gets the plain \"save as DXF\" message, and nothing is imported");
await page.click("#ipOk");
const shown = await page.evaluate(() => document.body.innerText);
check(!/claude|anthropic/i.test(shown), "only Ollic names are shown");
check(!errors.length, `no page errors ${errors.join(" | ")}`);

// ------------------------------------------------------------------ a phone: two taps set the scale
const phone = await browser.newContext({ ...devices["Pixel 7"] });
const pp = await phone.newPage(); const perr = []; pp.on("pageerror", e => perr.push(e.message));
await openSketch(pp);
await fresh(pp);
await importAndTrace(pp, "Phone plan.jpg", plans.jpg, "image/jpeg");
const [a5, b5] = LINES.dim5000;
for (const [x, y] of [a5, b5]) { const s = await screenOf(pp, U(x), V(y)); await pp.touchscreen.tap(s.x, s.y); await pp.waitForTimeout(150); }
await answer(pp, "5 m");
await pp.waitForFunction(() => window.__sketch.doc.refImages[0].scaled);
const phoneLen = await pp.evaluate(async ([a, b]) => {
  const R = await import("./assets/sketch/refimage.js"), r = window.__sketch.doc.refImages[0], p = R.pxToModel(r, ...a), q = R.pxToModel(r, ...b);
  return Math.hypot(q.x - p.x, q.y - p.y);
}, [[U(a5[0]), V(a5[1])], [U(b5[0]), V(b5[1])]]);
check(Math.abs(phoneLen - 5000) <= 25, `on a phone, two taps and "5 m" set the scale (the line is now ${phoneLen.toFixed(0)} mm)`);
await pp.screenshot({ path: join(OUT, "plan-picture-phone.png") });
check(!perr.length, `no page errors on the phone ${perr.join(" | ")}`);

await browser.close(); srv.close();
if (fails.length) { console.log(`\n${fails.length} failed`); process.exit(1); }
console.log("\nImport plan, phase 1 (reference pictures and scale): all passed");
