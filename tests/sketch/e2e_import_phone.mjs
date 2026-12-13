// Import plan on a phone and a tablet: the DXF dialog, its report, and the Auto-convert dialog fit the screen and
// work by touch (drag a crop box, tap the buttons). Screenshots of each route are kept for review.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { serve } from "./e2e_phase1.mjs";

const require = createRequire(import.meta.url);
const { chromium, devices } = require("playwright");
const OUT = process.argv[2] || "out/sketch";
mkdirSync(join(OUT, "import_phone"), { recursive: true });
const fails = [];
const check = (ok, msg) => { if (!ok) { fails.push(msg); console.log("FAIL", msg); } else console.log("ok  ", msg); };
const srv = await serve();
const url = `http://127.0.0.1:${srv.address().port}/sketch.html`;
const browser = await chromium.launch({ args: ["--use-gl=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist"] });

for (const [label, dev] of [["phone", devices["Pixel 7"]], ["tablet", devices["iPad (gen 7)"]]]) {
  const ctx = await browser.newContext({ ...dev });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(url);
  await page.waitForFunction(() => window.__sketch?.ready);
  const vp = page.viewportSize();
  const inView = async sel => { const b = await page.locator(sel).boundingBox(); return !!b && b.x >= 0 && b.y >= 0 && b.x + b.width <= vp.width + 1 && b.y + b.height <= vp.height + 1; };

  // a small house as DXF, made by Sketch itself
  const dxf = await page.evaluate(async () => {
    const M = await import("./assets/sketch/model.js"), W = await import("./assets/sketch/walls.js"), O = await import("./assets/sketch/openings.js"), E = await import("./assets/sketch/exports.js");
    const a = window.__sketch, doc = M.newProject("Phone");
    const ring = [[0, 0], [0, 7000], [9000, 7000], [9000, 0]];
    ring.forEach((p, i) => { const w = W.makeWall(doc, { a: { x: p[0], y: p[1] }, b: { x: ring[(i + 1) % 4][0], y: ring[(i + 1) % 4][1] }, baseLevelId: "lv-1", typeId: "wt-ext225" }); w.id = "w" + i; doc.walls.push(w); });
    doc.openings.push(O.makeOpening(doc, "door", "dt-900", "w3", 4500), O.makeOpening(doc, "window", "wn-1200", "w1", 3000));
    a.loadDoc(M.normalize(doc));
    const text = E.planDxf(a, "lv-1").text;
    a.loadDoc(M.normalize(M.newProject("Phone import")));
    return text;
  });
  await page.setInputFiles("#planInput", { name: "House.dxf", mimeType: "application/dxf", buffer: Buffer.from(dxf) });
  await page.waitForSelector("#ipWalls", { timeout: 60000 });
  await page.locator("#ipWalls").scrollIntoViewIfNeeded();
  check(await inView("#ipWalls") && await inView("#ipTrace"), `${label}: the DXF dialog's buttons are on screen`);
  const wide = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  check(wide, `${label}: nothing runs off the side of the screen`);
  await page.screenshot({ path: join(OUT, "import_phone", `${label}-dxf-dialog.png`) });
  await page.locator("#ipWalls").tap();
  await page.waitForSelector("#ipDone", { timeout: 60000 });
  const rep = await page.evaluate(() => document.querySelector("#dialogWrap").innerText);
  check(/4 walls, 1 door, 1 window/.test(rep), `${label}: tapping Import as walls gives the report (${rep.replace(/\s+/g, " ").slice(0, 60)})`);
  await page.locator("#ipDone").scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(OUT, "import_phone", `${label}-dxf-report.png`) });
  await page.locator("#ipDone").tap();

  // a plan picture: Auto-convert's dialog (with a stand-in for Ollic AI)
  const png = await page.evaluate(async () => {
    const c = document.createElement("canvas"); c.width = 900; c.height = 700; const g = c.getContext("2d");
    g.fillStyle = "#fff"; g.fillRect(0, 0, 900, 700); g.strokeStyle = "#111"; g.lineWidth = 2;
    g.strokeRect(100, 100, 700, 500); g.strokeRect(115, 115, 670, 470);
    const b = await new Promise(ok => c.toBlob(ok, "image/png")), u8 = new Uint8Array(await b.arrayBuffer()); let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
    window.__sketch.autoConvertTransport = { available: () => true, estimate: async () => ({ low_usd: 0.03, high_usd: 0.1, left_today: 20, daily_limit: 20 }), read: async () => { throw new Error("stand-in: not reading"); } };
    return btoa(s);
  });
  await page.setInputFiles("#planInput", { name: "Plan.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
  await page.waitForSelector("#ipAuto", { timeout: 60000 });
  await page.locator("#ipAuto").scrollIntoViewIfNeeded();
  check(await inView("#ipAuto"), `${label}: Auto-convert is offered as the main choice for a picture`);
  await page.screenshot({ path: join(OUT, "import_phone", `${label}-picture-routes.png`) });
  await page.locator("#ipAuto").tap();
  await page.waitForSelector("#acGo", { timeout: 60000 });
  // drag a crop box by touch (pointer events) on the preview
  const box = await page.locator("#acPrev").boundingBox();
  const before = await page.evaluate(() => document.querySelector("#acPrev").toDataURL().length);
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.2); await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.7, { steps: 5 }); await page.mouse.up();
  const after = await page.evaluate(() => document.querySelector("#acPrev").toDataURL().length);
  check(before !== after, `${label}: a crop box can be dragged on the picture`);
  await page.locator("#acGo").scrollIntoViewIfNeeded();
  check(await inView("#acGo") && await inView("#acCancel"), `${label}: the Auto-convert dialog's buttons are on screen`);
  await page.screenshot({ path: join(OUT, "import_phone", `${label}-autoconvert.png`) });
  await page.locator("#acCancel").tap();
  check(!errors.length, `${label}: no page errors${errors.length ? ": " + errors.slice(0, 2).join(" | ") : ""}`);
  await ctx.close();
}
await browser.close();
srv.close();
if (fails.length) { console.log(`\n${fails.length} failed`); process.exit(1); }
console.log("\nImport plan on a phone and a tablet: all passed");
