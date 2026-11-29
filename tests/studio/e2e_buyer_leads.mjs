// Buyer page, contact and leads. On a phone: Contact shows WhatsApp, call and email, and Book an inspection; the form
// asks for a name and a phone or email (checked before sending, in plain words), offers the units (not the sold ones)
// and a day from today; it sends only its own fields, with the hidden field empty and the time taken; the thanks say
// when they will be called; a refusal from the server (too many requests) is shown as it is. A unit's card books that
// unit. The page counts what buyers do (opened once, walked in, units, WhatsApp), nothing about them. In the Studio,
// the requests arrive in a table (new ones marked), their status can be changed, they download as a spreadsheet file,
// and the numbers show. The server's side (owner only, limits, robots) is tested in backend/tests/test_buyer.py.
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

// a building with two flats on Level 1 (Flat 1B sold)
const page = await browser.newPage({ viewport: { width: 1300, height: 1200 } });
const errors = []; page.on("pageerror", e => errors.push(e.message));
await page.goto(`${base}/sketch.html`);
await page.waitForFunction(() => window.__sketch?.ready);
const ifc = await page.evaluate(async doc => {
  const M = await import("./assets/sketch/model.js"), I = await import("./assets/sketch/ifc.js"), THREE = await import("three"), a = window.__sketch;
  a.loadDoc(M.normalize(doc));
  return I.modelIfc(a, THREE, { name: "Leads test" }).text;
}, testBox());
const glb64 = await page.evaluate(async text => {
  const R = await import("./assets/ifcread.js"); const r = await R.readIfc(new TextEncoder().encode(text));
  let bin = ""; const u8 = new Uint8Array(r.glb); for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(bin);
}, addSpaces(ifc, flatsOn("Level 1", "1", 2, { w: 5000, d: 8000, bedrooms: [2, 1] })));
const GLB = Buffer.from(glb64, "base64");

const SLUG = "leads-test-k3x9q2m7ab";
const units = [{ id: "u-flat-1a", name: "Flat 1A", floor: "Level 1", bedrooms: 2, area: 40, status: "available", spaces: [] },
  { id: "u-flat-1b", name: "Flat 1B", floor: "Level 1", bedrooms: 1, area: 40, status: "sold", spaces: [] }];
const reply = { slug: SLUG, model_url: `${base}/stored/${SLUG}/model-1.glb`, units,
  settings: { name: "Ollic Apartments Katampe", city: "Abuja", brand: { name: "OLLIC", colour: "#d42127" },
    contact: { whatsapp: "08159998141", phone: "+234 815 999 8141", email: "ollicrealestate@gmail.com" }, show: { floors: true, walk: true }, setting: "estate" },
  scene: { front: [0, 1] } };
const ctx = await browser.newContext({ ...devices["Pixel 7"] });
const bp = await ctx.newPage(); const berrors = []; bp.on("pageerror", e => berrors.push(e.message));
const leads = [], events = [];
let leadReply = { status: 200, body: { ok: true } };
await bp.route("**/api/public/buyer/*/lead", async r => { leads.push(JSON.parse(r.request().postData())); await r.fulfill({ status: leadReply.status, contentType: "application/json", body: JSON.stringify(leadReply.body) }); });
await bp.route("**/api/public/buyer/*/event", async r => { events.push(JSON.parse(r.request().postData()).kind); await r.fulfill({ status: 204 }); });
await bp.route(`**/api/public/buyer/${SLUG}`, r => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(reply) }));
await bp.route("**/stored/**", r => r.fulfill({ status: 200, contentType: "model/gltf-binary", body: GLB }));
await bp.goto(`${base}/buyer.html?slug=${SLUG}`);
await bp.waitForFunction(() => window.__buyer?.ready || window.__buyer?.error, null, { timeout: 60000 });
await bp.evaluate(() => window.__buyer.refresh());   // a second look at the page's data is not a second "opened"


await bp.click("#bpContactBtn");
const contact = await bp.evaluate(() => [...document.querySelectorAll("#bpContactList a")].map(a => [a.dataset.ev, a.href.slice(0, 20)]));
check(contact.map(c => c[0]).join() === "whatsapp,call,email" && await bp.isVisible("#bpBookBtn"), `Contact: WhatsApp, call, email and Book an inspection (${contact.map(c => c[1]).join(" | ")})`);
const wa = await bp.getAttribute("#bpContactList a.wa", "href");
check(wa.startsWith("https://wa.me/2348159998141?text=") && decodeURIComponent(wa).includes("interested in Ollic Apartments Katampe in Abuja"), "WhatsApp opens a chat with OLLIC's number and the message written");
await bp.evaluate(() => document.querySelector("#bpContactList a.wa").addEventListener("click", e => e.preventDefault(), { once: true }));
await bp.click("#bpContactList a.wa");

await bp.click("#bpBookBtn");
await bp.waitForSelector("#bpBook:not([hidden])");
const form = await bp.evaluate(() => ({ units: [...document.querySelectorAll("#bpbUnit option")].map(o => o.textContent), min: document.querySelector("#bpbDate").min,
  hp: getComputedStyle(document.querySelector(".bp-hp")).position, hpTab: document.querySelector("#bpbWebsite").tabIndex, focus: document.activeElement?.id }));
check(form.units.join() === "Any unit,Flat 1A", `the units offered leave out the sold one (${form.units.join(", ")})`);
check(/^\d{4}-\d\d-\d\d$/.test(form.min) && form.hp === "absolute" && form.hpTab === -1 && form.focus === "bpbName", "a day from today on; the hidden field is out of sight and out of the tab order; the name is ready to type");
await bp.click("#bpbSend");
check(/your name/.test(await bp.textContent("#bpbOut")) && leads.length === 0, "no name: asked in plain words, nothing sent");
await bp.fill("#bpbName", "Ada Obi");
await bp.click("#bpbSend");
check(/phone number or an email/.test(await bp.textContent("#bpbOut")) && leads.length === 0, "no phone or email: asked for one, nothing sent");
await bp.fill("#bpbPhone", "call me");
await bp.click("#bpbSend");
check(/digits only/.test(await bp.textContent("#bpbOut")) && await bp.getAttribute("#bpbPhone", "aria-invalid") === "true" && leads.length === 0, "a wrong phone number is caught and marked");
await bp.fill("#bpbPhone", "0803 123 4567");
check(await bp.getAttribute("#bpbPhone", "aria-invalid") === null && await bp.textContent("#bpbOut") === "", "correcting it clears the mark and the message");
check(!(await bp.isVisible(".bp-name")), "on a phone the page's title steps aside while the form is open");
await bp.selectOption("#bpbUnit", "u-flat-1a");
const day = await bp.evaluate(() => { const d = new Date(Date.now() + 3600000 + 3 * 86400000); return d.toISOString().slice(0, 10); });
await bp.fill("#bpbDate", day);
await bp.fill("#bpbMsg", "Can I come on Saturday morning?");
await bp.screenshot({ path: join(OUT, "buyer-book-phone.png") });
await bp.waitForTimeout(2100);
await bp.click("#bpbSend");
await bp.waitForSelector("#bpbThanks:not([hidden])");
const sent = leads[0];
check(Object.keys(sent).sort().join() === "elapsed_ms,email,kind,message,name,phone,unit_id,visit_date,website" && sent.name === "Ada Obi" && sent.phone === "0803 123 4567"
  && sent.unit_id === "u-flat-1a" && sent.visit_date === day && sent.website === null && sent.elapsed_ms >= 2000, `the form sends only its own fields, the hidden field empty and the time taken (${JSON.stringify(sent)})`);
const thanks = await bp.textContent("#bpbThanksText");
check(/OLLIC will call you shortly to fix the time on \w+day/.test(thanks), `thanks, and when (${thanks})`);
await bp.screenshot({ path: join(OUT, "buyer-book-thanks-phone.png") });

// too many: the server's words are shown
leadReply = { status: 429, body: { detail: "Too many requests from here. Please try again in a few minutes, or use WhatsApp." } };
await bp.click("#bpContactBtn"); await bp.click("#bpBookBtn");
await bp.fill("#bpbName", "Ada Obi"); await bp.fill("#bpbEmail", "ada@example.com");
await bp.waitForTimeout(2100);
await bp.click("#bpbSend");
await bp.waitForFunction(() => /Too many/.test(document.querySelector("#bpbOut").textContent));
check(await bp.isHidden("#bpbThanks"), "a refusal from the server is shown in its own words, and the form stays");
leadReply = { status: 200, body: { ok: true } };
await bp.click("[data-close=bpBook]");

// a unit's card books that unit; walking in and the units are counted
const rooms = await bp.evaluate(() => window.__buyer.viewer.spaces().map(x => [x.id, x.longName]));
for (const u of units) u.spaces = rooms.filter(r => r[1].startsWith(u.name + " ")).map(r => r[0]);
await bp.evaluate(() => window.__buyer.refresh());
await bp.click("#bpFloorsBtn"); await bp.click("#bpFloorList button[data-floor='Level 1']"); await bp.click("[data-close=bpFloors]");
await bp.evaluate(() => document.querySelector(".bp-unit-tag[data-unit=u-flat-1a]")?.click());
const unitOpen = await bp.isVisible("#bpUnit");
if (unitOpen) {
  await bp.click("#bpUnitBook");
  check(await bp.inputValue("#bpbUnit") === "u-flat-1a", "Book an inspection on Flat 1A's card picks Flat 1A");
  await bp.click("[data-close=bpBook]");
} else check(false, "the unit card opens from its label");
await bp.click("#bpEnterBtn");
await bp.waitForFunction(() => window.__buyer.walk?.last && !window.__buyer.walk.busy, null, { timeout: 60000 }).catch(() => {});
await bp.waitForTimeout(300);
const n = k => events.filter(e => e === k).length;
check(n("view") === 1 && n("whatsapp") === 1 && n("unit") >= 1 && n("enter") === 1, `the page counts what buyers do (${events.join(", ")})`);
check(!berrors.length, `no page errors on the Buyer page ${berrors.join(" | ")}`);

// the Studio: the requests and the numbers
await page.evaluate(async () => {
  const P = await import("./assets/buyerpanel.js");
  const css = document.createElement("link"); css.rel = "stylesheet"; css.href = "./assets/styles.css"; document.head.append(css);
  const wrap = document.createElement("div"); wrap.style.cssText = "position:fixed;inset:0;z-index:50;background:#fff;overflow:auto;padding:16px"; document.body.append(wrap);
  const root = document.createElement("section"); root.className = "card buyer-panel"; wrap.append(root);
  const today = new Date(); const day = i => new Date(today.getTime() - (29 - i) * 86400000).toISOString().slice(0, 10);
  const days = Array.from({ length: 30 }, (_, i) => ({ day: day(i), view: i % 5 === 0 ? 0 : (i * 7) % 13, enter: i % 3, unit: 1, whatsapp: i % 4 === 0 ? 1 : 0, call: 0, email: 0, lead: i === 29 ? 2 : 0 }));
  const totals = Object.fromEntries(["view", "enter", "unit", "whatsapp", "call", "email", "lead"].map(k => [k, days.reduce((s, d) => s + d[k], 0)]));
  window.__leads = [
    { id: "l1", kind: "inspection", name: "Ada Obi", phone: "0803 123 4567", email: null, message: "Can I come on Saturday?", unit_id: "u-flat-1a", unit_name: "Flat 1A", visit_date: day(29), status: "new", created_at: new Date().toISOString() },
    { id: "l2", kind: "inspection", name: "Bayo Ade", phone: null, email: "bayo@example.com", message: "=HYPERLINK(\"x\")", unit_id: null, unit_name: null, visit_date: null, status: "contacted", created_at: new Date(Date.now() - 86400000).toISOString() }];
  window.__status = [];
  window.__panel = P.createBuyerPanel({ root, viewer: () => null, modelId: () => "m1", projectName: () => "Katampe", toast: () => {}, store: {
    get: async () => ({ page: { id: "p1", slug: "katampe-abcdefgh2k", path: "/p/katampe-abcdefgh2k", published: true, settings: { name: "Ollic Apartments Katampe" } } }),
    publish: async () => ({}), unpublish: async () => ({}), qr: async () => "<svg xmlns='http://www.w3.org/2000/svg'/>",
    getUnits: async () => ({ units: [] }), putUnits: async () => ({ units: [] }),
    leads: async () => ({ leads: window.__leads }),
    setLeadStatus: async (id, leadId, status) => { window.__status.push([leadId, status]); return { lead: { ...window.__leads.find(x => x.id === leadId), status } }; },
    leadsCsv: async () => "﻿Received,Name\n2026-11-29 10:00,Ada Obi\n",
    numbers: async () => ({ days, totals }) } });
  await window.__panel.load();
});
const studio = await page.evaluate(() => ({
  rows: [...document.querySelectorAll("#bplTable tbody tr")].map(r => r.textContent), fresh: document.querySelector("#bplNew").textContent,
  marked: document.querySelectorAll("#bplTable tr.is-new").length, tel: document.querySelector("#bplTable a[href^='tel:']")?.getAttribute("href"),
  wa: document.querySelector("#bplTable a[href^='https://wa.me/']")?.getAttribute("href"), mail: document.querySelector("#bplTable a[href^='mailto:']")?.getAttribute("href"),
  tiles: Object.fromEntries([...document.querySelectorAll(".bpl-tile")].map(t => [t.dataset.k, +t.querySelector("b").textContent])), bars: document.querySelectorAll(".bpl-bar").length }));
check(studio.rows.length === 2 && studio.rows[0].includes("Ada Obi") && studio.rows[0].includes("Flat 1A") && studio.fresh === "1 new" && studio.marked === 1, `the requests arrive in the Studio, the new one marked (${studio.fresh})`);
check(studio.tel === "tel:08031234567" && studio.wa === "https://wa.me/2348031234567" && studio.mail === "mailto:bayo@example.com", "each one can be called, messaged on WhatsApp or emailed in one touch");
check(studio.tiles.lead === 2 && studio.tiles.view > 0 && studio.bars === 30, `the numbers: ${JSON.stringify(studio.tiles)}, a bar a day`);
await page.selectOption("#bplTable select[aria-label='Ada Obi: status']", "contacted");
await page.waitForFunction(() => document.querySelector("#bplNew").textContent === "");
check(await page.evaluate(() => JSON.stringify(window.__status)) === JSON.stringify([["l1", "contacted"]]), "marking a request as contacted is saved");
const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#bplCsv")]);
check(/Ollic-Apartments-Katampe-requests\.csv$/.test(dl.suggestedFilename()), `the requests download as a spreadsheet file (${dl.suggestedFilename()})`);
await page.locator("#bplBox").screenshot({ path: join(OUT, "buyer-leads-studio.png") });
check(!errors.length, `no page errors in the Studio ${errors.join(" | ")}`);
await browser.close(); srv.close();
if (fails.length) { console.log(`\n${fails.length} failed`); process.exit(1); }
console.log("\nBuyer page contact and leads: all passed");
