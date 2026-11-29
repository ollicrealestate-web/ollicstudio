// The Buyer page as a buyer opens it: no sign-in, the building exactly as modelled (same size and parts as in the
// Studio), its materials, in the chosen setting, turning slowly until touched, the contact buttons, and the speed on a
// phone (4G and a 4x slower processor: the first view in under 8 seconds, under 15 MB). The page reads only the
// public reply (stood in here with page.route); the server side is tested in backend/tests/test_buyer.py.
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

// the test building: the Studio's own model of it (the GLB the server keeps), and its size and parts as the Studio sees them
const maker = await browser.newPage();
await maker.goto(`${base}/sketch.html`);
await maker.waitForFunction(() => window.__sketch?.ready);
const made = await maker.evaluate(async doc => {
  const M = await import("./assets/sketch/model.js"), T = await import("./assets/sketch/aitools.js"), I = await import("./assets/sketch/ifc.js"), THREE = await import("three"), a = window.__sketch;
  a.loadDoc(M.normalize(doc));
  T.runTool(a.history, "set_material", { element_ids: ["E1"], material: "mt-brick-red" });
  const R = await import("./assets/ifcread.js"), V = await import("./assets/viewer.js");
  const r = await R.readIfc(new TextEncoder().encode(I.modelIfc(a, THREE, { name: "Buyer page test" }).text));
  const host = document.createElement("div"); host.style.cssText = "position:fixed;left:0;top:0;width:600px;height:400px"; document.body.append(host);
  const v = V.createViewer(host);
  const url = URL.createObjectURL(new Blob([r.glb], { type: "model/gltf-binary" }));
  const info = await v.load(url);
  const b = v.engine().frame;
  let bin = ""; const u8 = new Uint8Array(r.glb); for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return { glb: btoa(bin), count: info.count, box: [...b.min.toArray(), ...b.max.toArray()] };
}, testBox());
await maker.close();
const GLB = Buffer.from(made.glb, "base64");

const SLUG = "buyer-test-k3x9q2m7ab";
const REPLY = {
  slug: SLUG, published_at: "2026-11-29T08:00:00Z", model_url: `${base}/stored/${SLUG}/model-1.glb`,
  settings: { name: "Ollic Apartments Katampe", tagline: "Two- and one-bedroom flats", address: "Plot 2681, Katampe", city: "Abuja",
    brand: { name: "OLLIC", colour: "#d42127" }, contact: { whatsapp: "08159998141", phone: "+234 815 999 8141", email: "ollicrealestate@gmail.com" },
    show: { floors: true, walk: true, gallery: true, prices: false, availability: true }, setting: "estate" },
  scene: { assignments: {}, light: { preset: "golden" }, front: [0, 1] },
};
async function openAs(context, slug = SLUG, reply = REPLY) {
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/api/public/buyer/**", r => (r.request().url().includes(`/${SLUG}`) && reply
    ? r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(reply) })
    : r.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ detail: "This page is no longer available." }) })));
  await page.route("**/stored/**", r => r.fulfill({ status: 200, contentType: "model/gltf-binary", body: GLB }));
  return { page, errors, go: () => page.goto(`${base}/buyer.html?slug=${slug}`) };
}

// 1. a phone on 4G with a slower processor: time to the first view, and what it downloads
const phone = await browser.newContext({ ...devices["Pixel 7"] });
const { page, errors, go } = await openAs(phone);
const cdp = await phone.newCDPSession(page);
await cdp.send("Network.enable");
await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 70, downloadThroughput: (9 * 1024 * 1024) / 8, uploadThroughput: (1.5 * 1024 * 1024) / 8 });
await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
let bytes = 0;
cdp.on("Network.loadingFinished", e => { bytes += e.encodedDataLength || 0; });
const t0 = Date.now();
await go();
await page.waitForFunction(() => window.__buyer?.ready || window.__buyer?.error, null, { timeout: 60000 });
const ms = Date.now() - t0, mb = bytes / 1024 / 1024;
const err = await page.evaluate(() => window.__buyer.error);
check(!err, `the page opens without signing in ${err || ""}`);
console.log(`     first view after ${(ms / 1000).toFixed(1)} s, ${mb.toFixed(1)} MB downloaded`);
check(ms < 8000, `on a phone with 4G, the first view shows in under 8 seconds (${(ms / 1000).toFixed(1)} s)`);
check(mb < 15, `and downloads under 15 MB (${mb.toFixed(1)} MB)`);
await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });

// 2. the building is exactly the model: the same parts and size as in the Studio (within 1 mm)
const shown = await page.evaluate(() => { const e = window.__buyer.viewer.engine(); return { count: e.elements.length, box: [...e.frame.min.toArray(), ...e.frame.max.toArray()], kids: e.scene.children.length }; });
check(shown.count === made.count && shown.box.every((x, i) => Math.abs(x - made.box[i]) < 0.001), `the building is the model exactly (${shown.count} parts; box within 1 mm)`);
const setting = await page.evaluate(() => { const g = window.__buyer.viewer.engine().scene.children.find(o => o.name === "setting"); return g ? g.userData.counts : null; });
check(setting && setting.trees + setting.palms > 10 && setting.cars > 0 && setting.blocks > 0, `the estate setting is round it (${JSON.stringify(setting)})`);

// 3. the words and the contact
const head = await page.evaluate(() => ({ title: document.title, name: document.querySelector("#bpName").textContent, where: document.querySelector("#bpWhere").textContent, brand: getComputedStyle(document.documentElement).getPropertyValue("--brand").trim() }));
check(head.name === "Ollic Apartments Katampe" && head.where === "Plot 2681, Katampe, Abuja" && head.title.startsWith("Ollic Apartments Katampe") && head.brand === "#d42127", `the name, address and brand show (${JSON.stringify(head)})`);
await page.click("#bpContactBtn");
const wa = await page.getAttribute("#bpContactList a.wa", "href");
check(wa?.startsWith("https://wa.me/2348159998141?text=") && decodeURIComponent(wa).includes("Ollic Apartments Katampe"), `WhatsApp opens with the number and the project in the message (${wa?.slice(0, 60)}…)`);
check(await page.locator("#bpContactList a[href^='tel:+2348159998141']").count() === 1 && await page.locator("#bpContactList a[href^='mailto:ollicrealestate@gmail.com']").count() === 1, "call and email are there");
await page.click("[data-close=bpContact]");

// 4. it turns slowly by itself, and stops when the buyer touches it
const a1 = await page.evaluate(() => window.__buyer.viewer.engine().camera.position.toArray());
await page.waitForTimeout(1500);
const a2 = await page.evaluate(() => window.__buyer.viewer.engine().camera.position.toArray());
check(Math.hypot(a1[0] - a2[0], a1[2] - a2[2]) > 0.05, "the building turns slowly by itself");
await page.screenshot({ path: join(OUT, "buyer-page-phone.png") });
const vb = await page.locator("#bpView").boundingBox();
await page.touchscreen.tap(vb.x + vb.width / 2, vb.y + vb.height / 2);
await page.waitForTimeout(300);
check(await page.evaluate(() => !window.__buyer.viewer.turning), "and stops when the buyer touches it");
check(!errors.length, `no page errors ${errors.join(" | ")}`);

// 5. a computer, and each setting
const desk = await browser.newContext({ viewport: { width: 1440, height: 900 } });
for (const kind of ["street", "waterfront", "garden", "plain"]) {
  const o = await openAs(desk, SLUG, { ...REPLY, settings: { ...REPLY.settings, setting: kind } });
  await o.go();
  await o.page.waitForFunction(() => window.__buyer?.ready || window.__buyer?.error, null, { timeout: 60000 });
  const n = await o.page.evaluate(() => window.__buyer.viewer.engine().scene.children.find(x => x.name === "setting")?.children.length || 0);
  check(kind === "plain" ? n === 0 : n > 3, `the ${kind} setting (${n} pieces)`);
  await o.page.evaluate(() => window.__buyer.viewer.autoTurn(false));
  await o.page.waitForTimeout(800);
  await o.page.screenshot({ path: join(OUT, `buyer-page-${kind}.png`) });
  check(!o.errors.length, `no page errors ${o.errors.join(" | ")}`);
  await o.page.close();
}

// 6. a page that was taken down
const g = await openAs(desk, "taken-down-page-0000", null);
await g.go();
await g.page.waitForSelector("#bpGone:not([hidden])");
check((await g.page.textContent("#bpGone h1")) === "This page is no longer available", "a page that was taken down says so");
await browser.close(); srv.close();
if (fails.length) { console.log(`\n${fails.length} failed`); process.exit(1); }
console.log("\nBuyer page: all passed");
