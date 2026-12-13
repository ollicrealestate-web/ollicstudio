// Plan pictures: their real size typed before import (width and length, proportions kept or not), and after import
// the picture is clicked on the plan: its width and length changed in Properties, moved by its edge, locked, and
// deleted (what was traced stays). Each change is one undo step. A wall on top of the picture still wins the click;
// dragging inside the picture still draws a selection window.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { serve } from "./e2e_phase1.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const OUT = process.argv[2] || "out/sketch";
mkdirSync(join(OUT, "picture_size"), { recursive: true });
const fails = [];
const check = (ok, msg) => { if (!ok) { fails.push(msg); console.log("FAIL", msg); } else console.log("ok  ", msg); };
const srv = await serve();
const browser = await chromium.launch({ args: ["--use-gl=swiftshader"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", e => errors.push(e.message));
await page.goto(`http://127.0.0.1:${srv.address().port}/sketch.html`);
await page.waitForFunction(() => window.__sketch?.ready);

// a 900 x 700 pixel plan: a double-lined rectangle
const png = await page.evaluate(async () => {
  const c = document.createElement("canvas"); c.width = 900; c.height = 700; const g = c.getContext("2d");
  g.fillStyle = "#fff"; g.fillRect(0, 0, 900, 700); g.strokeStyle = "#111"; g.lineWidth = 3;
  g.strokeRect(100, 100, 700, 500); g.strokeRect(115, 115, 670, 470);
  const b = await new Promise(ok => c.toBlob(ok, "image/png")), u8 = new Uint8Array(await b.arrayBuffer()); let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
});
const buf = Buffer.from(png, "base64");
const pics = () => page.evaluate(async () => { const R = await import("./assets/sketch/refimage.js"); return window.__sketch.doc.refImages.map(r => ({ id: r.id, ...R.sizeOf(r), scaled: !!r.scaled, x: r.x, y: r.y, locked: !!r.locked })); });
async function openImport(name) {
  await page.setInputFiles("#planInput", { name, mimeType: "image/png", buffer: buf });
  await page.waitForSelector("#ipW", { timeout: 30000 });
}

// ------------------------------------------------------------------ before import: width typed, proportions kept
await openImport("Plan A.png");
await page.fill("#ipW", "9 m");
const followed = await page.inputValue("#ipL");
check(followed === "7 m", `typing the width fills in the length with the picture's proportions ("9 m" -> "${followed}")`);
await page.screenshot({ path: join(OUT, "picture_size", "before-import.png") });
await page.click("#ipTrace");
await page.waitForFunction(() => window.__sketch.doc.refImages.length === 1);
let p = await pics();
check(Math.abs(p[0].w - 9000) < 0.01 && Math.abs(p[0].l - 7000) < 0.01 && p[0].scaled, `placed at its typed size: ${p[0].w.toFixed(1)} x ${p[0].l.toFixed(1)} mm, scale set`);
check(await page.evaluate(() => window.__sketch.tool?.name === "wall"), "with its size known, the Wall tool is ready (no scale step)");

// ------------------------------------------------------------------ before import: width and length apart
await openImport("Plan B.png");
await page.uncheck("#ipKeep");
await page.fill("#ipW", "12000 mm"); await page.fill("#ipL", "6 m");
await page.selectOption("#ipLevel", "new");
await page.click("#ipTrace");
await page.waitForFunction(() => window.__sketch.doc.refImages.length === 2);
p = await pics();
check(Math.abs(p[1].w - 12000) < 0.01 && Math.abs(p[1].l - 6000) < 0.01, `width and length set apart: ${p[1].w.toFixed(1)} x ${p[1].l.toFixed(1)} mm`);
const corners = await page.evaluate(async () => { const R = await import("./assets/sketch/refimage.js"), r = window.__sketch.doc.refImages[1]; const c = R.corners(r); return { across: Math.hypot(c[1].x - c[0].x, c[1].y - c[0].y), down: Math.hypot(c[3].x - c[0].x, c[3].y - c[0].y) }; });
check(Math.abs(corners.across - 12000) < 0.01 && Math.abs(corners.down - 6000) < 0.01, "the stretched picture is drawn and measured at that size");
// a size that is not a length says so
await openImport("Plan C.png");
await page.fill("#ipW", "big");
await page.click("#ipTrace");
const warn = await page.textContent("#ipSizeNote");
check(/Type a length like 12 m/.test(warn) && await page.isVisible("#ipW"), `a size that is not a length says so ("${warn}")`);
await page.click("#ipCancel");

// ------------------------------------------------------------------ after import: click it, change its size
await page.evaluate(() => { const a = window.__sketch; a.setLevel(a.doc.refImages[0].levelId); a.setTool("select"); a.plan.fit({ x0: -6000, y0: -5000, x1: 6000, y1: 5000 }); a.redraw(); });
const scr = pt => page.evaluate(p => { const a = window.__sketch, s = a.plan.toScreen(p), b = a.plan.canvas.getBoundingClientRect(); return { x: b.left + s.x, y: b.top + s.y }; }, pt);
const A = (await pics())[0];
// a point inside the picture, away from its lines
let s = await scr({ x: A.x + 1000, y: A.y + 500 });
await page.mouse.move(s.x, s.y); await page.mouse.down(); await page.mouse.up();
const sel = await page.evaluate(() => [...window.__sketch.selection]);
check(sel.length === 1 && sel[0] === A.id && await page.isVisible("#ppW"), "clicking the picture selects it and shows its size in Properties");
await page.screenshot({ path: join(OUT, "picture_size", "selected.png") });
check(await page.inputValue("#ppW") === "9000" && await page.inputValue("#ppL") === "7000", "Properties shows its width 9000 and length 7000 mm");
await page.fill("#ppW", "10800"); await page.press("#ppW", "Enter");
p = await pics();
check(Math.abs(p[0].w - 10800) < 0.01 && Math.abs(p[0].l - 8400) < 0.01 && Math.abs(p[0].x - A.x) < 1e-6, `width changed with proportions kept: ${p[0].w.toFixed(0)} x ${p[0].l.toFixed(0)} mm, centre unmoved`);
await page.uncheck("#ppKeep");
await page.fill("#ppL", "8000"); await page.press("#ppL", "Enter");
p = await pics();
check(Math.abs(p[0].w - 10800) < 0.01 && Math.abs(p[0].l - 8000) < 0.01, `length changed on its own: ${p[0].w.toFixed(0)} x ${p[0].l.toFixed(0)} mm`);
await page.evaluate(() => window.__sketch.history.undo());
p = await pics();
check(Math.abs(p[0].l - 8400) < 0.01, "each size change is one undo step");

// ------------------------------------------------------------------ move by its edge; locked stays put
const edge = async () => { const r = (await pics())[0]; return scr({ x: r.x - r.w / 2, y: r.y }); };
s = await edge();
const sc = await page.evaluate(() => window.__sketch.plan.s);
await page.mouse.move(s.x, s.y); await page.mouse.down(); await page.mouse.move(s.x + 60, s.y + 30, { steps: 6 }); await page.mouse.up();
const moved = (await pics())[0], want = { x: 60 / sc, y: -30 / sc };
check(Math.hypot(moved.x - A.x - want.x, moved.y - A.y - want.y) < 0.2 * Math.hypot(want.x, want.y), `dragging its edge moves it with the pointer (${Math.round(moved.x - A.x)}, ${Math.round(moved.y - A.y)} mm; the pointer moved ${Math.round(want.x)}, ${Math.round(want.y)} mm)`);
await page.check("#ppLock");
s = await edge();
await page.mouse.move(s.x, s.y); await page.mouse.down(); await page.mouse.move(s.x + 60, s.y + 30, { steps: 6 }); await page.mouse.up();
const still = (await pics())[0];
check(Math.abs(still.x - moved.x) < 1e-6 && still.locked && await page.locator("#ppW").getAttribute("readonly") !== null, "locked: it does not move and its size cannot be typed");
await page.uncheck("#ppLock");

// ------------------------------------------------------------------ a wall on top wins the click; a drag inside is a window
await page.evaluate(async () => { const a = window.__sketch, W = await import("./assets/sketch/walls.js"), R = await import("./assets/sketch/refimage.js"), r = a.doc.refImages[0];
  a.plan.fit(R.boxOf(r)); a.redraw();
  a.commit("Trace", doc => { const w = W.makeWall(doc, { a: { x: r.x - 3000, y: r.y }, b: { x: r.x + 3000, y: r.y }, baseLevelId: a.levelId, typeId: "wt-ext225" }); w.id = "traced"; doc.walls.push(w); }); a.selection.clear(); a.selectionChanged(); });
const R0 = (await pics())[0];
s = await scr({ x: R0.x, y: R0.y });
await page.mouse.move(s.x, s.y); await page.mouse.down(); await page.mouse.up();
const dbg = await page.evaluate(() => ({ s: window.__sketch.plan.s, w: window.__sketch.plan.w, on: window.__sketch.wallsOnLevel().map(w => w.id + JSON.stringify(w.a)), fp: window.__sketch.footprints(window.__sketch.levelId).size, R: JSON.stringify(window.__sketch.doc.refImages[0].x), sel: [...window.__sketch.selection].join(), hov: window.__sketch.hoverId, lv: window.__sketch.levelId, wl: window.__sketch.doc.walls.map(w => w.baseLevelId + ":" + w.id).join(), tool: window.__sketch.tool?.name }));
check(dbg.sel === "traced", `a wall drawn over the picture is selected, not the picture ${JSON.stringify(dbg)}`);
const a1 = await scr({ x: R0.x - 4000, y: R0.y + 1500 }), a2 = await scr({ x: R0.x + 4000, y: R0.y - 1500 });
await page.mouse.move(a1.x, a1.y); await page.mouse.down(); await page.mouse.move(a2.x, a2.y, { steps: 8 }); await page.mouse.up();
const win = await page.evaluate(() => ({ sel: [...window.__sketch.selection], x: window.__sketch.doc.refImages[0].x }));
check(win.sel.includes("traced") && Math.abs(win.x - R0.x) < 1e-6, "dragging inside the picture draws a selection window and does not move it");

// ------------------------------------------------------------------ delete it: the traced walls stay
s = await scr({ x: R0.x + 1500, y: R0.y + 2500 });
await page.mouse.move(s.x, s.y); await page.mouse.down(); await page.mouse.up();
await page.keyboard.press("Delete");
const after = await page.evaluate(() => ({ pics: window.__sketch.doc.refImages.length, walls: window.__sketch.doc.walls.map(w => w.id) }));
check(after.pics === 1 && after.walls.includes("traced"), `Delete removes the picture; the traced wall stays (${after.pics} picture left)`);
await page.evaluate(() => window.__sketch.history.undo());
check(await page.evaluate(() => window.__sketch.doc.refImages.length) === 2, "Undo brings the picture back");
await page.evaluate(() => { const a = window.__sketch; a.selection.clear(); a.selection.add(a.doc.refImages[0].id); a.selectionChanged(); });
await page.click("#ppDel");
check(await page.evaluate(() => window.__sketch.doc.refImages.length) === 1, "the Delete picture button removes it too");

check(!errors.length, `no page errors${errors.length ? ": " + errors.slice(0, 3).join(" | ") : ""}`);
await browser.close();
srv.close();
if (fails.length) { console.log(`\n${fails.length} failed`); process.exit(1); }
console.log("\nPlan picture size, select and delete: all passed");
