// Buyer page, floors and units. A test building with two flats on each floor, as Revit exports them (rooms named
// "Flat 1A Living room", or rooms grouped in apartments): the units are found with the right floor, bedrooms and area
// (within 1%); the Studio's Units table finds, edits and saves them; on the page, touching a floor lights it up at its
// level (within 5 cm) and fades the floors above, its units show in their colours, a unit's card shows its plan, rooms
// and the WhatsApp message; a unit sold in the Studio turns grey on the open page.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { serve } from "../sketch/e2e_phase1.mjs";
import { testBox } from "../sketch/testbox.mjs";
import { addSpaces, flatsOn } from "./spaces.mjs";

const require = createRequire(import.meta.url);
const { chromium, devices } = require("playwright");
const OUT = process.argv[2] || "out/studio";
mkdirSync(OUT, { recursive: true });
const fails = [];
const check = (ok, msg) => { if (!ok) { fails.push(msg); console.log("FAIL", msg); } else console.log("ok  ", msg); };
const srv = await serve();
const base = `http://127.0.0.1:${srv.address().port}`;
const browser = await chromium.launch({ args: ["--use-gl=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist"] });

// the building, read as the Studio reads it, twice: rooms named by flat, and rooms grouped in apartments (IfcZone)
const page = await browser.newPage({ viewport: { width: 1300, height: 1200 } });
const errors = [];
page.on("pageerror", e => errors.push(e.message));
await page.goto(`${base}/sketch.html`);
await page.waitForFunction(() => window.__sketch?.ready);
const ifc = await page.evaluate(async doc => {
  const M = await import("./assets/sketch/model.js"), I = await import("./assets/sketch/ifc.js"), THREE = await import("three"), a = window.__sketch;
  a.loadDoc(M.normalize(doc));
  return I.modelIfc(a, THREE, { name: "Units test" }).text;
}, testBox());
const named = addSpaces(ifc, [...flatsOn("Level 1", "1", 2, { w: 5000, d: 8000, bedrooms: [2, 1] }), ...flatsOn("Level 2", "2", 2, { w: 5000, d: 8000, bedrooms: [3, 2] })]);
const zoned = addSpaces(ifc, [...flatsOn("Level 1", "1", 2, { w: 5000, d: 8000, bedrooms: [2, 1], zones: true })]);
const read = await page.evaluate(async ({ named, zoned }) => {
  const R = await import("./assets/ifcread.js"), V = await import("./assets/viewer.js"), U = await import("./assets/units.js");
  const out = {};
  for (const [k, text] of Object.entries({ named, zoned })) {
    const r = await R.readIfc(new TextEncoder().encode(text));
    const host = document.createElement("div"); host.style.cssText = "position:fixed;left:0;top:0;width:500px;height:300px"; document.body.append(host);
    const v = V.createViewer(host); await v.load(URL.createObjectURL(new Blob([r.glb], { type: "model/gltf-binary" })));
    const sp = v.spaces();
    out[k] = { found: U.findUnits(sp, v.storeyLevels().map(l => l.name)), spaces: sp.map(s => ({ id: s.id, longName: s.longName, zones: s.zones, storey: s.storey, area: s.area })) };
    if (k === "named") { let bin = ""; const u8 = new Uint8Array(r.glb); for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode(...u8.subarray(i, i + 0x8000)); out.glb = btoa(bin); }
    v.dispose?.(); host.remove();
  }
  return out;
}, { named, zoned });
const GLB = Buffer.from(read.glb, "base64");
const living = read.named.spaces.find(s => s.longName === "Flat 1A Living room");
check(living && Math.abs(living.area - 13) / 13 < 0.01 && living.storey === "Level 1", `each room keeps its name and floor area from the IFC (Flat 1A living room: ${living?.area} m², 13 expected)`);
const u = read.named.found.units;
check(read.named.found.how === "names" && u.map(x => x.name).join() === "Flat 1A,Flat 1B,Flat 2A,Flat 2B", `units found from the rooms' names: ${u.map(x => x.name).join(", ")}`);
const want = { "Flat 1A": ["Level 1", 2], "Flat 1B": ["Level 1", 1], "Flat 2A": ["Level 2", 3], "Flat 2B": ["Level 2", 2] };
check(u.every(x => x.floor === want[x.name][0] && x.bedrooms === want[x.name][1] && Math.abs(x.area - 40) / 40 < 0.01), `with the right floor, bedrooms and area (${u.map(x => `${x.name}: ${x.floor}, ${x.bedrooms} bed, ${x.area} m²`).join("; ")})`);
const z = read.zoned.found;
check(z.how === "zones" && z.units.map(x => x.name).join() === "1A,1B" && z.units[0].bedrooms === 2 && Math.abs(z.units[0].area - 40) < 0.4, `and from apartments grouped in the IFC (${z.units.map(x => `${x.name} ${x.area} m²`).join(", ")})`);

// the Studio's Units table: find, set prices and status, save
await page.evaluate(async glb => {
  const V = await import("./assets/viewer.js"), P = await import("./assets/buyerpanel.js");
  const css = document.createElement("link"); css.rel = "stylesheet"; css.href = "./assets/styles.css"; document.head.append(css);
  const wrap = document.createElement("div"); wrap.style.cssText = "position:fixed;inset:0;z-index:50;background:#fff;overflow:auto;padding:16px"; document.body.append(wrap);
  const host = document.createElement("div"); host.style.cssText = "width:700px;height:360px;position:relative"; wrap.append(host);
  const root = document.createElement("section"); root.className = "card buyer-panel"; wrap.append(root);
  const bytes = Uint8Array.from(atob(glb), c => c.charCodeAt(0));
  const v = window.__v = V.createViewer(host); await v.load(URL.createObjectURL(new Blob([bytes], { type: "model/gltf-binary" })));
  window.__saved = null;
  window.__panel = P.createBuyerPanel({ root, viewer: () => v, modelId: () => "m1", projectName: () => "Units test", store: {
    get: async () => ({ page: null }), publish: async () => ({ page: null }), unpublish: async () => ({ page: null }), qr: async () => "",
    getUnits: async () => ({ units: [] }), putUnits: async (id, units) => { window.__saved = units; return { units }; } } });
  await window.__panel.load();
}, read.glb);
await page.click("#bpuFind");
check(await page.locator("#bpuTable tbody tr").count() === 4 && /4 units found from the rooms' names/.test(await page.textContent("#bpuMsg")), "the Studio finds the 4 units in the model");
await page.fill("#bpuTable tr[data-unit=u-flat-1a] input[aria-label='Flat 1A: price']", "85000000");
await page.selectOption("#bpuTable tr[data-unit=u-flat-1b] select[aria-label='Flat 1B: status']", "reserved");
await page.selectOption("#bpuTable tr[data-unit=u-flat-2b] select[aria-label='Flat 2B: status']", "sold");
await page.click("#bpuSave");
await page.waitForFunction(() => window.__saved);
const saved = await page.evaluate(() => window.__saved);
check(saved.length === 4 && saved[0].price === 85000000 && saved[1].status === "reserved" && saved[3].status === "sold" && saved[0].spaces.length === 4, "prices and status are saved with each unit's rooms");
// a unit made from rooms the owner ticks
await page.click("#bpuTable tr[data-unit=u-flat-2a] button"); await page.click("#bpuPick");
await page.selectOption("#bpuPickBox select", "Level 2");
for (const label of await page.locator("#bpuPickBox label:has-text('Flat 2A')").all()) await label.locator("input").check();
await page.fill("#bpuPickBox input[aria-label=\"New unit's name\"]", "Penthouse 2A"); await page.click("#bpuPickBox button:has-text('Add the unit')");
const pent = await page.evaluate(() => window.__panel.units.find(x => x.name === "Penthouse 2A"));
check(pent && pent.floor === "Level 2" && pent.bedrooms === 3 && Math.abs(pent.area - 40) < 0.4, `a unit made from ticked rooms (${pent && `${pent.floor}, ${pent.bedrooms} bed, ${pent.area} m²`})`);
check(!errors.length, `no page errors ${errors.join(" | ")}`);

// the Buyer page on a phone
const SLUG = "units-test-k3x9q2m7ab";
let units = saved.map(x => ({ ...x, price: undefined }));   // prices not shown (as published)
const reply = () => ({ slug: SLUG, model_url: `${base}/stored/${SLUG}/model-1.glb`, units,
  settings: { name: "Ollic Apartments Katampe", city: "Abuja", brand: { name: "OLLIC", colour: "#d42127" }, contact: { whatsapp: "08159998141" },
    show: { floors: true, availability: true, prices: false }, setting: "estate" }, scene: { front: [0, 1] } });
const ctx = await browser.newContext({ ...devices["Pixel 7"] });
const bp = await ctx.newPage(); const berrors = []; bp.on("pageerror", e => berrors.push(e.message));
await bp.route("**/api/public/buyer/**", r => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(reply()) }));
await bp.route("**/stored/**", r => r.fulfill({ status: 200, contentType: "model/gltf-binary", body: GLB }));
await bp.goto(`${base}/buyer.html?slug=${SLUG}`);
await bp.waitForFunction(() => window.__buyer?.ready || window.__buyer?.error, null, { timeout: 60000 });
await bp.click("#bpFloorsBtn");
const floors = await bp.locator("#bpFloorList button").allTextContents();
check(floors.length === 2 && floors[0].startsWith("Level 2") && floors[1].includes("1 of 2 available"), `the floors, top first, with what is available (${floors.join(" | ")})`);
await bp.click("#bpFloorList button[data-floor='Level 1']");
await bp.waitForTimeout(400);
const lit = await bp.evaluate(() => {
  const v = window.__buyer.viewer, e = v.engine(), lv = v.storeyLevels().find(l => l.name === "Level 1");
  const layer = e.scene.children.find(o => o.name === "floor-highlight");
  const glowY = Math.min(...layer.children.filter(m => !m.userData.unit).map(m => m.position.y - 0.09));
  const above = e.elements.filter(x => x.userData.storey === "Level 2" && x.userData.ifcType !== "IfcSpace");
  const shapes = layer.children.filter(m => m.userData.unit).map(m => [m.userData.unit, "#" + m.material.color.getHexString()]);
  return { glowY, level: lv.y, faded: above.every(x => x.material.transparent && x.material.opacity <= 0.1), n: above.length, shapes, tags: [...document.querySelectorAll(".bp-unit-tag")].map(t => t.textContent) };
});
check(Math.abs(lit.glowY - lit.level) < 0.05, `the floor lights up at its level (glow at ${lit.glowY.toFixed(3)} m, floor at ${lit.level.toFixed(3)} m)`);
check(lit.faded && lit.n > 0, `the floor above fades (${lit.n} parts)`);
check(lit.shapes.length === 2 && lit.shapes.find(s => s[0] === "u-flat-1a")[1] === "#2fa35a" && lit.shapes.find(s => s[0] === "u-flat-1b")[1] === "#e0a020", `its units in their colours (${JSON.stringify(lit.shapes)})`);
check(lit.tags.length === 2 && lit.tags[0].includes("Flat 1A") && lit.tags[0].includes("2 bed") && lit.tags[0].includes("40 m²"), `with their names (${lit.tags.join(" | ")})`);
await bp.click("[data-close=bpFloors]");
await bp.screenshot({ path: join(OUT, "buyer-floor-phone.png") });
await bp.click(".bp-unit-tag[data-unit=u-flat-1a]");
await bp.waitForSelector("#bpUnit:not([hidden])");
const card = await bp.evaluate(() => ({ name: document.querySelector("#bpUnitName").textContent, facts: document.querySelector("#bpUnitFacts").textContent,
  rooms: [...document.querySelectorAll("#bpUnitRooms li")].map(l => l.textContent), plan: document.querySelectorAll("#bpUnitPlan path.bp-plan-room").length, wa: document.querySelector("#bpUnitAsk").href }));
check(card.name === "Flat 1A" && /Available/.test(card.facts) && /2 bedrooms/.test(card.facts) && /40 m²/.test(card.facts), `the unit's card (${card.facts})`);
check(card.rooms.length === 4 && card.rooms.some(r => r.startsWith("Living room") && r.includes("13.0 m²")) && card.plan === 4, `its rooms with sizes and its plan (${card.rooms.join(", ")})`);
check(decodeURIComponent(card.wa).includes("Flat 1A at Ollic Apartments Katampe (2 bedrooms, 40 m²)"), "Ask about this unit writes the WhatsApp message with the unit");
await bp.screenshot({ path: join(OUT, "buyer-unit-card-phone.png") });
// sold in the Studio: the page turns it grey on its next check (every 30 seconds; asked for at once here)
units = units.map(x => (x.id === "u-flat-1a" ? { ...x, status: "sold" } : x));
await bp.evaluate(() => window.__buyer.refresh());
await bp.waitForFunction(() => /Sold/.test(document.querySelector("#bpUnitFacts").textContent));
const grey = await bp.evaluate(() => "#" + window.__buyer.viewer.engine().scene.children.find(o => o.name === "floor-highlight").children.find(m => m.userData.unit === "u-flat-1a").material.color.getHexString());
check(grey === "#8b8f94", "a unit sold in the Studio turns grey on the open page, without publishing again");
check(!berrors.length, `no page errors ${berrors.join(" | ")}`);
await browser.close(); srv.close();
if (fails.length) { console.log(`\n${fails.length} failed`); process.exit(1); }
console.log("\nBuyer page floors and units: all passed");
