// Buyer page from Ollic Sketch. In Sketch, "Buyer page" sends the design to the Studio as an IFC (in this tab, nothing
// uploaded until the Studio reads it into a project) and opens the Studio; a sketch with no walls is told what to do
// first. The design, as the Studio reads it, makes a page on a phone: the building in 3D, and Enter (a sketch has no
// rooms) goes in at the most open spot of a floor, eyes 1.6 m above it, inside the building, to walk freely (the
// arrows walk, the walls stop them); no room list or plan is offered. The Studio's side of the hand-over (a project
// named after the sketch, the model read, the Buyer page form opened) runs in backend/tests/e2e/test_buyer_flow.py.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { serve } from "../sketch/e2e_phase1.mjs";
import { testBox } from "../sketch/testbox.mjs";

const require = createRequire(import.meta.url);
const { chromium, devices } = require("playwright");
const OUT = process.argv[2] || "out/studio";
mkdirSync(OUT, { recursive: true });
const fails = [];
const check = (ok, msg) => { if (!ok) { fails.push(msg); console.log("FAIL", msg); } else console.log("ok  ", msg); };
const srv = await serve();
const base = `http://127.0.0.1:${srv.address().port}`;
const browser = await chromium.launch({ args: ["--use-gl=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist"] });

const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = []; page.on("pageerror", e => errors.push(e.message));
await page.route("**/app.html*", r => r.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>Studio</title><p id=studio>Studio</p>" }));
await page.goto(`${base}/sketch.html`);
await page.waitForFunction(() => window.__sketch?.ready);
// an empty sketch: told to draw the walls first, and stays
await page.evaluate(async () => { const M = await import("./assets/sketch/model.js"); window.__sketch.loadDoc(M.normalize(M.newProject("Empty"))); });
await page.click("#fileBuyer");
await page.waitForTimeout(300);
check(page.url().includes("sketch.html") && /walls first/i.test(await page.evaluate(() => document.body.innerText)), "an empty sketch is told to draw the walls first, and stays in Sketch");
// the test house
await page.evaluate(async doc => { const M = await import("./assets/sketch/model.js"); const d = M.normalize(doc); d.name = "Guzape Duplex"; window.__sketch.loadDoc(d); }, testBox());
await Promise.all([page.waitForURL("**/app.html#buyer-from-sketch"), page.click("#fileBuyer")]);
const handed = await page.evaluate(() => JSON.parse(sessionStorage.getItem("ollic.sketchToBuyer") || "null"));
check(handed?.name === "Guzape Duplex" && /^ISO-10303-21;/.test(handed.ifc) && (handed.ifc.match(/IFCWALL/g) || []).length >= 8 && Date.now() - handed.at < 60000,
  `"Buyer page" sends the design to the Studio as an IFC, named after the sketch (${handed?.name}, ${(handed?.ifc.match(/IFCWALL\(/g) || []).length} walls)`);

// the design as the Studio reads it, on a Buyer page on a phone
await page.goto(`${base}/sketch.html`);
await page.waitForFunction(() => window.__sketch?.ready);
const glb64 = await page.evaluate(async text => {
  const R = await import("./assets/ifcread.js"); const r = await R.readIfc(new TextEncoder().encode(text));
  let s = ""; const u8 = new Uint8Array(r.glb); for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}, handed.ifc);
const SLUG = "guzape-duplex-k3x9q2m7ab";
const reply = { slug: SLUG, model_url: `${base}/stored/${SLUG}/model-1.glb`, units: [],
  settings: { name: "Guzape Duplex", city: "Abuja", brand: { name: "OLLIC", colour: "#d42127" }, contact: { whatsapp: "08159998141" }, show: {}, setting: "estate" }, scene: { front: [0, 1] } };
const ctx = await browser.newContext({ ...devices["Pixel 7"] });
const bp = await ctx.newPage(); const berrors = []; bp.on("pageerror", e => berrors.push(e.message));
await bp.route(`**/api/public/buyer/${SLUG}`, r => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(reply) }));
await bp.route("**/api/public/buyer/*/event", r => r.fulfill({ status: 204 }));
await bp.route("**/stored/**", r => r.fulfill({ status: 200, contentType: "model/gltf-binary", body: Buffer.from(glb64, "base64") }));
await bp.goto(`${base}/buyer.html?slug=${SLUG}`);
await bp.waitForFunction(() => window.__buyer?.ready || window.__buyer?.error, null, { timeout: 60000 });
const shown = await bp.evaluate(() => ({ err: window.__buyer.error, walls: window.__buyer.viewer.engine().elements.filter(e => /^IfcWall/.test(e.userData.ifcType)).length, rooms: window.__buyer.walk.rooms.length }));
check(!shown.err && shown.walls >= 8 && shown.rooms === 0, `the sketch's building shows on the page (${shown.walls} walls; a sketch has no rooms)`);
check(await bp.isVisible("#bpEnterBtn"), "Enter is offered even without rooms");
await bp.click("#bpEnterBtn");
await bp.waitForFunction(() => window.__buyer.walk.last && !window.__buyer.walk.busy, null, { timeout: 60000 });
const where = () => bp.evaluate(() => {
  const B = window.__buyer, e = B.viewer.engine(), T = e.THREE, c = e.camera.position, f = e.frame;
  const slabs = e.elements.filter(o => o.userData.ifcType === "IfcSlab");
  const hit = new T.Raycaster(c.clone(), new T.Vector3(0, -1, 0), 0, 3).intersectObjects(slabs, false).find(h => h.face && h.face.normal.y > 0.7);
  return { mode: B.viewer.mode, eye: hit ? +(c.y - hit.point.y).toFixed(3) : null, inside: c.x > f.min.x && c.x < f.max.x && c.z > f.min.z && c.z < f.max.z };
});
let w = await where();
check(w.mode === "walk" && w.inside && w.eye !== null && Math.abs(w.eye - 1.6) <= 0.02, `Enter goes in at an open spot inside the building, eyes ${w.eye} m above the floor`);
check(await bp.isHidden("#bpRoomsBtn") && await bp.isHidden(".bp-mini") && await bp.isVisible("#bpPad"), "with no rooms: no room list or plan, the arrows to walk");
await bp.waitForTimeout(400);
const dim = await bp.evaluate(() => { const b = document.querySelector("#bpOutBtn").getBoundingClientRect(); const top = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2); return top?.id || top?.className; });
check(dim === "bpOutBtn", `the buttons stay on top of the 3D view's fade (${dim})`);
await bp.screenshot({ path: join(OUT, "buyer-sketch-walk-phone.png") });
const hold = async (sel, ms) => { const b = await bp.locator(sel).boundingBox(); await bp.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await bp.mouse.down(); await bp.waitForTimeout(ms); await bp.mouse.up(); };
const p0 = await bp.evaluate(() => window.__buyer.viewer.engine().camera.position.toArray());
await hold(".bp-padb.up", 9000);
w = await where();
const p1 = await bp.evaluate(() => window.__buyer.viewer.engine().camera.position.toArray());
check(Math.hypot(p1[0] - p0[0], p1[2] - p0[2]) > 0.5 && w.inside && Math.abs(w.eye - 1.6) <= 0.05, `the arrows walk, and the walls keep the walker inside (${Math.hypot(p1[0] - p0[0], p1[2] - p0[2]).toFixed(2)} m)`);
await bp.click("#bpOutBtn");
check(await bp.evaluate(() => window.__buyer.viewer.mode !== "walk") && await bp.isVisible("#bpEnterBtn"), "Outside brings the building back");
check(!errors.length && !berrors.length, `no page errors ${[...errors, ...berrors].join(" | ")}`);
await browser.close(); srv.close();
if (fails.length) { console.log(`\n${fails.length} failed`); process.exit(1); }
console.log("\nBuyer page from Ollic Sketch: all passed");
