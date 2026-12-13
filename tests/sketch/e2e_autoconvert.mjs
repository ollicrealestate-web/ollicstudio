// Import plan, phase 4: Auto-convert with Ollic AI, with a stand-in for Ollic AI (no cost). The Sketch test house's
// plan is drawn to a picture at 1:100 and 150 dpi, then spoiled: turned 3 degrees, blurred, speckled with noise and
// saved as a JPEG. It goes through Import plan > Auto-convert: the lean is found and taken out, the scale is set from
// one known length, and the stand-in answers with the true walls, doors and windows plus errors of up to 8 pixels
// (as a rough reading would be). After the tidy-up, at least 95% of the true wall length is found within 50 mm, no
// wall is more than 100 mm off, and every door and window is found with its width within 50 mm. All of it is in the
// AI proposal: nothing joins the model until accepted; accept, discard and undo work. The scale from the written
// dimensions is shown with its evidence and confirmed; a dimension more than 2% off is listed and Fit to the written
// dimension meets it. A bad answer adds nothing and says so; not signed in says so. Ollic names only.
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { serve } from "./e2e_phase1.mjs";
import { testBox } from "./testbox.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const OUT = process.argv[2] || "out/sketch";
mkdirSync(join(OUT, "autoconvert"), { recursive: true });
const fails = [];
const check = (ok, msg) => { if (!ok) { fails.push(msg); console.log("FAIL", msg); } else console.log("ok  ", msg); };
const srv = await serve();
const browser = await chromium.launch({ args: ["--use-gl=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", e => errors.push(e.message));
await page.goto(`http://127.0.0.1:${srv.address().port}/sketch.html`);
await page.waitForFunction(() => window.__sketch?.ready);

// ------------------------------------------------------------------ the spoiled picture, and the truth
const pic = await page.evaluate(async doc => {
  const M = await import("./assets/sketch/model.js"), E = await import("./assets/sketch/exports.js"), O = await import("./assets/sketch/openings.js");
  const a = window.__sketch;
  a.loadDoc(M.normalize(doc));
  const d = a.doc, box = E.planBox(a, "lv-1"), cssPerMm = 96 / 25.4, dpr = 150 / 96, s = cssPerMm / 100;
  const w = (box.x1 - box.x0) * s, h = (box.y1 - box.y0) * s, cx = (box.x0 + box.x1) / 2, cy = (box.y0 + box.y1) / 2;
  const plan = document.createElement("canvas"); plan.width = Math.round(w * dpr); plan.height = Math.round(h * dpr);
  E.drawPlanOn(a, "lv-1", plan.getContext("2d"), { w, h, s, cx, cy, dpr });
  // on white paper, turned 3 degrees, blurred, with noise, as a JPEG
  const turn = (3 * Math.PI) / 180, W = Math.ceil(plan.width * Math.cos(turn) + plan.height * Math.sin(turn)) + 40, H = Math.ceil(plan.width * Math.sin(turn) + plan.height * Math.cos(turn)) + 40;
  const c = document.createElement("canvas"); c.width = W; c.height = H;
  const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, W, H);
  g.translate(W / 2, H / 2); g.rotate(turn); g.filter = "invert(1) hue-rotate(180deg) blur(0.6px)"; g.drawImage(plan, -plan.width / 2, -plan.height / 2); g.setTransform(1, 0, 0, 1, 0, 0); g.filter = "none";
  const im = g.getImageData(0, 0, W, H); let seed = 11; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let i = 0; i < im.data.length; i += 4) { const n = (rnd() - 0.5) * 50; for (let k = 0; k < 3; k++) im.data[i + k] = Math.max(0, Math.min(255, im.data[i + k] + n)); }
  g.putImageData(im, 0, 0);
  const blob = await new Promise(ok => c.toBlob(ok, "image/jpeg", 0.75));
  const u8 = new Uint8Array(await blob.arrayBuffer()); let str = ""; for (let i = 0; i < u8.length; i += 0x8000) str += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  // model mm -> picture pixel
  const P = { pxPerMm: s * dpr, cx, cy, pw: plan.width, ph: plan.height, W, H, turn };
  window.__toPic = p => { const u = ((p.x - P.cx) * s + w / 2) * dpr - P.pw / 2, v = (h / 2 - (p.y - P.cy) * s) * dpr - P.ph / 2, ca = Math.cos(P.turn), sa = Math.sin(P.turn); return { x: P.W / 2 + ca * u - sa * v, y: P.H / 2 + sa * u + ca * v }; };
  const walls = d.walls.filter(x => x.baseLevelId === "lv-1").map(x => ({ id: x.id, a: x.a, b: x.b, t: d.wallTypes.find(t => t.id === x.typeId).thickness }));
  const ops = d.openings.filter(o => walls.some(x => x.id === o.hostWallId)).map(o => {
    const f = O.openingFrame(d, o), face = o.flipFacing ? -1 : 1, hs = o.flipHand ? f.s1 : f.s0;
    const hinge = { x: f.ax.c0.x + f.ax.u.x * hs, y: f.ax.c0.y + f.ax.u.y * hs }, into = { x: f.mid.x + f.ax.n.x * face * 600, y: f.mid.y + f.ax.n.y * face * 600 };
    return { id: o.id, kind: o.kind, wall: walls.findIndex(x => x.id === o.hostWallId), mid: f.mid, width: f.t.width, style: f.t.style, hinge, into, s0: f.s0, s1: f.s1, a: { x: f.ax.c0.x + f.ax.u.x * f.s0, y: f.ax.c0.y + f.ax.u.y * f.s0 }, b: { x: f.ax.c0.x + f.ax.u.x * f.s1, y: f.ax.c0.y + f.ax.u.y * f.s1 } };
  });
  window.__truth = { walls, ops };
  a.loadDoc(M.normalize(M.newProject("Auto-convert test")));
  return { jpg: btoa(str), W, H, walls: walls.length, ops: ops.length, mmPerPx: 1 / P.pxPerMm };
}, testBox());
writeFileSync(join(OUT, "autoconvert", "house-spoiled.jpg"), Buffer.from(pic.jpg, "base64"));
console.log(`     the picture: ${pic.W} x ${pic.H} px, ${pic.mmPerPx.toFixed(2)} mm a pixel, turned 3°, blurred, noisy, JPEG`);

// ------------------------------------------------------------------ the stand-in for Ollic AI
// It answers with the truth, seen through the page's own preparation of the picture, plus errors of up to 8 px.
await page.evaluate(() => {
  window.__standIn = { calls: [], mode: "good", dims: [] };
  let seed = 3; const e = k => { seed = (seed * 16807) % 2147483647; return ((seed / 2147483647) * 2 - 1) * k; };
  window.__sketch.autoConvertTransport = {
    available: () => true,
    estimate: async tiles => ({ low_usd: 0.03 * tiles, high_usd: 0.11 * tiles, left_today: 19, daily_limit: 20 }),
    read: async (body, meta) => {
      const S = window.__standIn; S.calls.push({ tile: body.tile, tiles: body.tiles, w: meta.width, h: meta.height, size: body.image.length });
      if (S.mode === "bad") throw new Error("Ollic AI's reading was not usable (walls.0.x1: outside the picture). Nothing was added; the picture stays placed: trace over it, or try again.");
      const L = window.__sketch.lastConvert, tl = meta.tile;
      // original picture pixel -> work pixel (the preparation is a turn and a crop: affine), then -> this tile's pixel
      const o0 = L.origOf(0, 0), o1 = L.origOf(1000, 0), o2 = L.origOf(0, 1000);
      const ax = { x: (o1.x - o0.x) / 1000, y: (o1.y - o0.y) / 1000 }, ay = { x: (o2.x - o0.x) / 1000, y: (o2.y - o0.y) / 1000 }, det = ax.x * ay.y - ax.y * ay.x;
      const toWork = q => { const dx = q.x - o0.x, dy = q.y - o0.y; return { x: (dx * ay.y - dy * ay.x) / det, y: (ax.x * dy - ax.y * dx) / det }; };
      const px = p => { const wk = toWork(window.__toPic(p)); return { x: (wk.x - tl.x) * tl.k, y: (wk.y - tl.y) * tl.k }; };
      const T = window.__truth, err = 8;
      const walls = T.walls.map(w => {
        const A = px(w.a), B = px(w.b), L2 = Math.hypot(B.x - A.x, B.y - A.y), n = { x: -(w.b.y - w.a.y), y: w.b.x - w.a.x }, nl = Math.hypot(n.x, n.y);
        const tpx = Math.hypot(px({ x: w.a.x + (n.x / nl) * w.t, y: w.a.y + (n.y / nl) * w.t }).x - A.x, px({ x: w.a.x + (n.x / nl) * w.t, y: w.a.y + (n.y / nl) * w.t }).y - A.y);
        void L2;
        return { x1: A.x + e(err), y1: A.y + e(err), x2: B.x + e(err), y2: B.y + e(err), thickness: Math.max(2, tpx + e(3)) };
      });
      const one = o => { const m = px(o.mid), wpx = Math.hypot(px(o.b).x - px(o.a).x, px(o.b).y - px(o.a).y); return { wall: o.wall, x: m.x + e(6), y: m.y + e(6), width: Math.max(4, wpx + e(5)) }; };
      const doors = T.ops.filter(o => o.kind === "door").map(o => ({ ...one(o), hinge: px(o.hinge), into: px(o.into), style: o.style === "sliding" ? "sliding" : o.style === "double" ? "double" : "single" }));
      const windows = T.ops.filter(o => o.kind === "window").map(o => ({ ...one(o), style: o.style === "sliding" ? "sliding" : "casement" }));
      const dimensions = S.dims.map(d => { const a = px(d.a), b = px(d.b); return { text: d.text, value_mm: d.value, x1: a.x, y1: a.y, x2: b.x, y2: b.y }; });
      const centre = px({ x: 5000, y: 4000 });
      return { session_id: "standin-1", cost_usd: 0.07, session_cost_usd: 0.07 * (body.tile + 1), reading: { walls, doors, windows, columns: [], rooms: [{ name: "Living", x: centre.x, y: centre.y }], dimensions } };
    },
  };
});

async function importPicture() {
  await page.setInputFiles("#planInput", { name: "House plan (photo).jpg", mimeType: "image/jpeg", buffer: Buffer.from(pic.jpg, "base64") });
  await page.waitForSelector("#ipAuto", { timeout: 60000 });
  await page.click("#ipAuto");
  await page.waitForSelector("#acGo", { timeout: 60000 });
}
/** The page position of a true model point (seen through the picture and its preparation). */
const screenOf = p => page.evaluate(p => {
  const a = window.__sketch, L = a.lastConvert, o0 = L.origOf(0, 0), o1 = L.origOf(1000, 0), o2 = L.origOf(0, 1000);
  const ax = { x: (o1.x - o0.x) / 1000, y: (o1.y - o0.y) / 1000 }, ay = { x: (o2.x - o0.x) / 1000, y: (o2.y - o0.y) / 1000 }, det = ax.x * ay.y - ax.y * ay.x;
  const q = window.__toPic(p), dx = q.x - o0.x, dy = q.y - o0.y, wk = { x: (dx * ay.y - dy * ay.x) / det, y: (ax.x * dy - ax.y * dx) / det };
  const m = L.workToModel(wk.x, wk.y), s = a.plan.toScreen(m), box = a.plan.canvas.getBoundingClientRect();
  return { x: box.left + s.x, y: box.top + s.y };
}, p);
/** The true walls and openings in the plan's mm now (through the picture as placed and scaled). */
const truthNow = () => page.evaluate(() => {
  const a = window.__sketch, L = a.lastConvert, o0 = L.origOf(0, 0), o1 = L.origOf(1000, 0), o2 = L.origOf(0, 1000);
  const ax = { x: (o1.x - o0.x) / 1000, y: (o1.y - o0.y) / 1000 }, ay = { x: (o2.x - o0.x) / 1000, y: (o2.y - o0.y) / 1000 }, det = ax.x * ay.y - ax.y * ay.x;
  const M = p => { const q = window.__toPic(p), dx = q.x - o0.x, dy = q.y - o0.y; return L.workToModel((dx * ay.y - dy * ay.x) / det, (ax.x * dy - ax.y * dx) / det); };
  const T = window.__truth;
  return { walls: T.walls.map(w => ({ a: M(w.a), b: M(w.b), t: w.t })), ops: T.ops.map(o => ({ kind: o.kind, mid: M(o.mid), width: o.width, a: M(o.a), b: M(o.b) })) };
});
const proposal = () => page.evaluate(async () => {
  const a = window.__sketch, d = a.doc, O = await import("./assets/sketch/openings.js");
  const walls = d.walls.filter(w => w.option === "ai-proposal").map(w => ({ a: w.a, b: w.b, t: d.wallTypes.find(t => t.id === w.typeId).thickness, id: w.id }));
  const ops = d.openings.filter(o => o.option === "ai-proposal").map(o => { const f = O.openingFrame(d, o); return { kind: o.kind, mid: f.mid, width: f.t.width }; });
  return { walls, ops, all: d.walls.length, mine: d.walls.filter(w => w.option !== "ai-proposal").length, texts: d.texts.filter(t => t.option === "ai-proposal").map(t => t.text) };
});
function accuracy(truth, got) {
  const segDist = (p, a, b) => { const d = { x: b.x - a.x, y: b.y - a.y }, L2 = d.x * d.x + d.y * d.y, t = Math.max(0, Math.min(1, ((p.x - a.x) * d.x + (p.y - a.y) * d.y) / L2)); return Math.hypot(p.x - a.x - d.x * t, p.y - a.y - d.y * t); };
  let total = 0, found = 0;
  for (const w of truth.walls) {
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y), n = Math.ceil(L / 100);
    for (let i = 0; i <= n; i++) { const p = { x: w.a.x + ((w.b.x - w.a.x) * i) / n, y: w.a.y + ((w.b.y - w.a.y) * i) / n }; total++; if (got.walls.some(g => segDist(p, g.a, g.b) <= 50)) found++; }
  }
  let worst = 0;
  for (const g of got.walls) {
    const L = Math.hypot(g.b.x - g.a.x, g.b.y - g.a.y), n = Math.ceil(L / 100);
    for (let i = 0; i <= n; i++) { const p = { x: g.a.x + ((g.b.x - g.a.x) * i) / n, y: g.a.y + ((g.b.y - g.a.y) * i) / n }; worst = Math.max(worst, Math.min(...truth.walls.map(w => segDist(p, w.a, w.b)))); }
  }
  const opErr = truth.ops.map(o => { const best = got.ops.filter(x => x.kind === o.kind).map(x => ({ x, d: Math.hypot(x.mid.x - o.mid.x, x.mid.y - o.mid.y) })).sort((p, q) => p.d - q.d)[0]; return { kind: o.kind, d: best ? best.d : 1e9, dw: best ? Math.abs(best.x.width - o.width) : 1e9 }; });
  return { share: found / total, worst, opErr };
}

// ------------------------------------------------------------------ 1. scale from a known length
await importPicture();
const dlg = await page.evaluate(() => document.querySelector("#dialogWrap").innerText);
check(/lean 3\.0°|lean 2\.9°|lean 3\.1°/.test(dlg), `the 3° lean is found (${(dlg.match(/lean [\d.]+°/) || ["?"])[0]})`);
check(/About \$0\.03 to \$0\.11 for this plan\. 19 of 20 left today/.test(dlg), "the cost estimate and today's allowance are shown before anything is sent");
check(/recommended/.test(dlg) && /Fix perspective/.test(dlg), "scale from a known length is offered first (recommended); Fix perspective is offered");
await page.screenshot({ path: join(OUT, "autoconvert", "dialog.png") });
await page.click("#acGo");
await page.waitForFunction(() => window.__sketch.tool?.name === "pictureScale", null, { timeout: 60000 });
check(await page.evaluate(() => window.__standIn.calls.length === 0), "nothing is sent to Ollic AI before the scale is set");
const prepared = await page.evaluate(() => { const r = window.__sketch.doc.refImages.at(-1); return { prepared: r.prepared, rot: r.rotationDeg, w: r.pxW, h: r.pxH }; });
check(prepared.prepared && Math.abs(prepared.prepared.lean - 3) < 0.15 && prepared.rot === 0 && prepared.w < pic.W, `the picture is prepared: straightened, cropped (${prepared.w} x ${prepared.h}), square to the plan`);
// the south wall's outer face, corner to corner: 10,255 mm
for (const p of [{ x: -127.5, y: -127.5 }, { x: 10127.5, y: -127.5 }]) { const s = await screenOf(p); await page.mouse.move(s.x, s.y); await page.mouse.click(s.x, s.y); }
await page.waitForSelector("#askIn"); await page.fill("#askIn", "10255"); await page.click("#askYes");
await page.waitForFunction(() => window.__sketch.doc.walls.some(w => w.option === "ai-proposal"), null, { timeout: 60000 });
const calls = await page.evaluate(() => window.__standIn.calls);
check(calls.length === 1 && calls[0].w <= 2000 && calls[0].h <= 2000, `one picture is sent, at most 2,000 px a side (${calls[0]?.w} x ${calls[0]?.h})`);
const got = await proposal(), truth = await truthNow(), acc = accuracy(truth, got);
check(acc.share >= 0.95, `${(acc.share * 100).toFixed(1)}% of the true wall length is found within 50 mm (95% needed)`);
check(acc.worst <= 100, `no wall is more than 100 mm off (worst ${acc.worst.toFixed(1)} mm)`);
check(acc.opErr.every(o => o.d <= 100) && got.ops.length === truth.ops.length, `every door and window is found (${got.ops.length} of ${truth.ops.length}; furthest ${Math.max(...acc.opErr.map(o => o.d)).toFixed(0)} mm)`);
check(acc.opErr.every(o => o.dw <= 50), `door and window widths within 50 mm (${acc.opErr.map(o => o.dw).join(", ")})`);
check(got.mine === 0 && got.walls.length === got.all && got.texts.includes("Living"), "everything is in the AI proposal; nothing has joined the model");
const panel = await page.evaluate(() => document.querySelector("#aiPanel")?.innerText || "");
check(/Read from the plan picture/.test(panel) && /4 walls, 1 door, 3 windows/.test(panel) && /Accept all/.test(panel), `the Ollic AI panel lists what was added (${panel.replace(/\s+/g, " ").slice(0, 120)})`);
await page.screenshot({ path: join(OUT, "autoconvert", "proposal.png") });
const ifcRefused = await page.evaluate(async () => { const I = await import("./assets/sketch/ifc.js"), T = await import("three"); try { I.modelIfc(window.__sketch, T); return false; } catch (e) { return /AI proposal/.test(e.message); } });
check(ifcRefused, "exports wait until the proposal is accepted or discarded");
// Before shows the model without it
const before = await page.evaluate(() => { const a = window.__sketch; a.showProposal = false; const n = a.wallsOnLevel().length, fp = a.footprints(a.levelId).size; a.showProposal = true; return { n, fp }; });
check(before.n === 0 && before.fp === 0, "Before shows the plan without the proposal");
// accept all, undo, discard all, undo
const flow = await page.evaluate(async () => {
  const a = window.__sketch, OP = await import("./assets/sketch/options.js"), n = () => ({ mine: a.doc.walls.filter(w => w.option !== "ai-proposal").length, prop: a.doc.walls.filter(w => w.option === "ai-proposal").length, ops: a.doc.openings.length });
  const start = n();
  a.commit("Accept all", d => OP.acceptAll(d)); const acc = n();
  a.history.undo(); const back = n();
  a.commit("Discard", d => OP.discardAll(d)); const gone = n();
  a.history.undo(); const again = n();
  return { start, acc, back, gone, again };
});
check(flow.acc.mine === flow.start.prop && flow.acc.prop === 0 && flow.back.prop === flow.start.prop && flow.gone.prop === 0 && flow.gone.ops === 0 && flow.again.prop === flow.start.prop,
  `accept all, discard all and undo each work in one step (${JSON.stringify(flow)})`);

// ------------------------------------------------------------------ 2. scale from the written dimensions, and fit to one
await page.evaluate(async () => { const M = await import("./assets/sketch/model.js"); window.__sketch.loadDoc(M.normalize(M.newProject("Auto-convert test 2"))); window.__sketch.convertReport = null; window.__standIn.calls = [];
  // written: the south wall 10,255 outside to outside (true), the east wall 8,600 (drawn 8,255: 4% off)
  window.__standIn.dims = [{ text: "10255", value: 10255, a: { x: -127.5, y: -1200 }, b: { x: 10127.5, y: -1200 } }, { text: "8600", value: 8600, a: { x: 11300, y: -127.5 }, b: { x: 11300, y: 8127.5 } }]; });
await importPicture();
await page.check('input[name=acMode][value="dims"]');
await page.click("#acGo");
await page.waitForSelector("#acYes", { timeout: 60000 });
const conf = await page.evaluate(() => document.querySelector("#dialogWrap").innerText);
check(/1 of the 2 dimensions/.test(conf) && /10255/.test(conf) && /8600/.test(conf) && /\+?-?4%|−4%|-4%/.test(conf), `the scale from the written dimensions is shown with its evidence (${conf.replace(/\s+/g, " ").slice(0, 160)})`);
await page.click("#acYes");
await page.waitForFunction(() => window.__sketch.doc.walls.some(w => w.option === "ai-proposal"), null, { timeout: 60000 });
const dimPanel = await page.evaluate(() => document.querySelector("#aiPanel").innerText);
check(/1 of 2 written dimensions agree/.test(dimPanel) && /"8600" is 8,2\d\d mm/.test(dimPanel), `the 8,600 mm dimension, 4% off, is listed to check (${(dimPanel.match(/"8600"[^)]*\)/) || ["?"])[0]})`);
const truth2 = await truthNow(), acc2 = accuracy(truth2, await proposal());
check(acc2.share >= 0.95, `with the scale from the dimensions: ${(acc2.share * 100).toFixed(1)}% of the wall length within 50 mm`);
await page.click("[data-fit]");
const fitted = await page.evaluate(() => { const a = window.__sketch, c = a.convertReport, m = c.checked.find(x => x.text === "8600"), sq = a.doc.walls.filter(w => w.option === "ai-proposal").every(w => Math.abs(w.a.x - w.b.x) < 1e-6 || Math.abs(w.a.y - w.b.y) < 1e-6); return { measured: m?.measured, sq, panel: document.querySelector("#aiPanel").innerText }; });
check(Math.abs(fitted.measured - 8600) <= 2 && fitted.sq && /2 of 2 written dimensions agree/.test(fitted.panel), `Fit to the written dimension: it now measures ${fitted.measured?.toFixed(1)} mm, right angles kept`);
const undoFit = await page.evaluate(() => { const a = window.__sketch; const before = a.doc.walls.filter(w => w.option === "ai-proposal").map(w => w.a.y + w.b.y).reduce((s, v) => s + v, 0); a.history.undo(); const after = a.doc.walls.filter(w => w.option === "ai-proposal").map(w => w.a.y + w.b.y).reduce((s, v) => s + v, 0); a.history.redo(); return before !== after; });
check(undoFit, "the fit is one undo step");

// ------------------------------------------------------------------ 3. a bad answer; not signed in
await page.evaluate(async () => { const M = await import("./assets/sketch/model.js"); window.__sketch.loadDoc(M.normalize(M.newProject("Auto-convert test 3"))); window.__sketch.convertReport = null; window.__standIn.mode = "bad"; window.__standIn.dims = []; });
await importPicture();
await page.check("#acWarp");   // Fix perspective: the four corners (left at the crop box's corners here)
const warpNote = await page.isVisible("#acWarpNote");
await page.check('input[name=acMode][value="dims"]');
await page.click("#acGo");
await page.waitForSelector("#acOk", { timeout: 60000 });
const bad = await page.evaluate(() => ({ text: document.querySelector("#dialogWrap").innerText, walls: window.__sketch.doc.walls.length, pics: window.__sketch.doc.refImages.length, warp: window.__sketch.doc.refImages[0].prepared?.warp }));
check(warpNote && bad.warp === true, "Fix perspective warns that more checking is needed, and the picture is put square from its four corners");
check(/not usable/.test(bad.text) && /Nothing was added/.test(bad.text) && bad.walls === 0 && bad.pics === 1, `a bad answer adds nothing, says so plainly, and leaves the picture placed ("${bad.text.replace(/\s+/g, " ").slice(0, 110)}")`);
await page.click("#acOk");
await page.evaluate(() => { window.__sketch.autoConvertTransport.available = () => false; });
await page.evaluate(async () => { const A = await import("./assets/sketch/autoconvertui.js"); A.startAutoConvert(window.__sketch, window.__sketch.ui || { openDialog: () => {} }, window.__sketch.doc.refImages[0].id); });
await page.waitForSelector("#acOk", { timeout: 20000 }).catch(() => {});
const out = await page.evaluate(() => document.querySelector("#dialogWrap").innerText);
check(/Sign in and save this sketch/.test(out), "not signed in: says to sign in and save; the plan stays to trace over");

const words = await page.evaluate(() => document.body.innerText + [...document.querySelectorAll("[title]")].map(e => e.title).join(" "));
check(!/claude|anthropic|openai|gpt/i.test(words), "Ollic names only on the page");
check(!errors.length, `no page errors${errors.length ? ": " + errors.slice(0, 3).join(" | ") : ""}`);
await browser.close();
srv.close();
if (fails.length) { console.log(`\n${fails.length} failed`); process.exit(1); }
console.log("\nImport plan, phase 4 (Auto-convert with Ollic AI, stand-in): all passed");
