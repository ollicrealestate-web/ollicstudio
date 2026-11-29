// The Studio's Buyer page panel: the form is checked before sending; Publish sends exactly the page's own fields (the
// words, contact and setting) and the model's materials, light and front as they are in the 3D view; the link and the
// QR code show; Unpublish hides them. The server's side is tested in backend/tests/test_buyer.py and the whole journey
// in backend/tests/e2e/test_buyer_flow.py.
import { createRequire } from "node:module";
import { serve } from "../sketch/e2e_phase1.mjs";
import { testBox } from "../sketch/testbox.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const fails = [];
const check = (ok, msg) => { if (!ok) { fails.push(msg); console.log("FAIL", msg); } else console.log("ok  ", msg); };
const srv = await serve();
const browser = await chromium.launch({ args: ["--use-gl=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist"] });
const page = await browser.newPage({ viewport: { width: 1300, height: 1300 } });
const errors = [];
page.on("pageerror", e => errors.push(e.message));
await page.goto(`http://127.0.0.1:${srv.address().port}/sketch.html`);
await page.waitForFunction(() => window.__sketch?.ready);
await page.evaluate(async doc => {
  const M = await import("./assets/sketch/model.js"), I = await import("./assets/sketch/ifc.js"), THREE = await import("three"), a = window.__sketch;
  a.loadDoc(M.normalize(doc));
  const css = document.createElement("link"); css.rel = "stylesheet"; css.href = "./assets/styles.css"; document.head.append(css);
  const R = await import("./assets/ifcread.js"), V = await import("./assets/viewer.js"), P = await import("./assets/buyerpanel.js");
  const r = await R.readIfc(new TextEncoder().encode(I.modelIfc(a, THREE, { name: "Panel test" }).text));
  const wrap = document.createElement("div"); wrap.style.cssText = "position:fixed;inset:0;z-index:50;background:#fff;overflow:auto;padding:16px"; document.body.append(wrap);
  const host = document.createElement("div"); host.style.cssText = "width:800px;height:420px;position:relative"; wrap.append(host);
  const root = document.createElement("section"); root.className = "card buyer-panel"; wrap.append(root);
  const v = window.__v = V.createViewer(host);
  await v.load(URL.createObjectURL(new Blob([r.glb], { type: "model/gltf-binary" })));
  const key = Object.keys(v.assignments()).length ? null : v.engine().elements.find(e => e.userData.ifcType === "IfcWall")?.userData.globalId + "#0";
  v.applyMaterial(key, { id: "mt-brick-red", tint: null, scale: 1, rotation: 0 }, "part");
  v.setLight({ preset: "golden" });
  window.__sent = [];
  let pub = null;
  window.__panel = P.createBuyerPanel({ root, viewer: () => v, modelId: () => "m1", projectName: () => "Katampe block", toast: () => {}, store: {
    get: async () => ({ page: pub }),
    publish: async (id, body) => { window.__sent.push(body); pub = { id: "p1", slug: "katampe-block-abcdefgh2k", path: "/p/katampe-block-abcdefgh2k", published: true, settings: body.settings }; return { page: pub }; },
    unpublish: async () => { pub = { ...pub, published: false }; return { page: pub }; },
    qr: async () => '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0h10v10H0z"/></svg>' } });
  await window.__panel.load();
}, testBox());

check(await page.inputValue("#bpfName") === "Katampe block" && await page.inputValue("#bpfWa") === "08159998141" && await page.inputValue("#bpfBrand") === "OLLIC",
  "the form starts with the project's name and OLLIC's contact");
await page.fill("#bpfName", "");
await page.click("#bpfPublish");
check(/name/.test(await page.textContent("#bpfMsg")) && await page.evaluate(() => window.__sent.length) === 0, "a page with no name is not sent");
await page.fill("#bpfName", "Ollic Apartments Katampe"); await page.fill("#bpfEmail", "not-an-email");
await page.click("#bpfPublish");
check(/email/.test(await page.textContent("#bpfMsg")) && await page.evaluate(() => window.__sent.length) === 0, "a wrong email is caught before sending");
await page.fill("#bpfEmail", "ollicrealestate@gmail.com"); await page.fill("#bpfCity", "Abuja"); await page.selectOption("#bpfSetting", "waterfront");
await page.click("#bpfPublish");
await page.waitForSelector("#bpfLive:not([hidden])");
const sent = await page.evaluate(() => window.__sent[0]);
const S = ["name", "tagline", "address", "city", "brand", "contact", "show", "setting"];
check(Object.keys(sent).sort().join() === "gallery,logo,remove_logo,scene,settings,views" && Object.keys(sent.settings).sort().join() === [...S].sort().join(), `only the page's own fields are sent (${Object.keys(sent.settings).join(", ")})`);
const a = Object.values(sent.scene.assignments);
check(a.length >= 1 && a.every(x => x.id === "mt-brick-red" && Object.keys(x).every(k => ["id", "tint", "scale", "rotation", "rough", "offset"].includes(k))), `the materials set in the 3D view go with it (${a.length})`);
check(sent.scene.light.preset === "golden" && Object.keys(sent.scene.light).every(k => ["preset", "place", "minutes", "day", "exposure", "ground", "apron"].includes(k)) && sent.scene.front?.length === 2,
  `and the light and front (${JSON.stringify(sent.scene.light)})`);
check(sent.settings.setting === "waterfront" && sent.settings.city === "Abuja", "the setting and city as chosen");
const link = await page.inputValue("#bpfLink");
check(link.endsWith("/p/katampe-block-abcdefgh2k") && (await page.getAttribute("#bpfOpen", "href")) === link, `the link shows, with Open (${link})`);
check((await page.getAttribute("#bpfQr", "src")).startsWith("data:image/svg+xml") && await page.textContent("#bpfPublish") === "Update the page", "the QR code shows; the button now updates the page");
await page.click("#bpfUnpublish");
await page.waitForSelector("#bpfLive", { state: "hidden" });
check(/no longer available/.test(await page.textContent("#bpfMsg")) && /Publish again/.test(await page.textContent("#bpfPublish")), "unpublishing hides the link and says what buyers will see");
check(!errors.length, `no page errors ${errors.join(" | ")}`);
await browser.close(); srv.close();
if (fails.length) { console.log(`\n${fails.length} failed`); process.exit(1); }
console.log("\nBuyer page panel: all passed");
