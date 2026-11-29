// Buyer page, gallery and polish. On a phone: the page opens with the developer's logo and the project's name and
// shows how much of the building has arrived; the header shows the logo, the name and the partner; the owner's own
// material (made from a photo) shows on the building as it does in the Studio; Gallery has the pictures (each opens
// large, with its "AI concept" label), the films and the saved views (a view moves the camera there); the gallery's
// files are not downloaded until it is opened; walking in, rooms get a plain white ceiling, gone again outside. In the
// Studio, the panel sends the chosen pictures, films and views and a new logo (redrawn at most 512 px), and can remove it.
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

const page = await browser.newPage({ viewport: { width: 1300, height: 1200 } });
const errors = []; page.on("pageerror", e => errors.push(e.message));
await page.goto(`${base}/sketch.html`);
await page.waitForFunction(() => window.__sketch?.ready);
const ifc = await page.evaluate(async doc => {
  const M = await import("./assets/sketch/model.js"), I = await import("./assets/sketch/ifc.js"), THREE = await import("three"), a = window.__sketch;
  a.loadDoc(M.normalize(doc));
  return I.modelIfc(a, THREE, { name: "Gallery test" }).text;
}, testBox());
// the model, pictures made in the browser: a logo, two renders, a stone photo
const made = await page.evaluate(async text => {
  const R = await import("./assets/ifcread.js"), r = await R.readIfc(new TextEncoder().encode(text));
  const b64 = u8 => { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
  const pic = (w, h, draw, type = "image/png") => { const c = document.createElement("canvas"); c.width = w; c.height = h; draw(c.getContext("2d"), w, h); return c.toDataURL(type, 0.85).split(",")[1]; };
  const V = await import("./assets/viewer.js"), host = document.createElement("div"); host.style.cssText = "position:fixed;left:0;top:0;width:400px;height:300px"; document.body.append(host);
  const v = V.createViewer(host); await v.load(URL.createObjectURL(new Blob([r.glb], { type: "model/gltf-binary" })));
  const wall = v.engine().elements.find(e => e.userData.ifcType === "IfcWall" && e.userData.storey === "Level 1").userData.globalId + "#0";
  v.dispose?.(); host.remove();
  return { glb: b64(new Uint8Array(r.glb)), wall,
    logo: pic(1200, 400, (g, w, h) => { g.fillStyle = "#d42127"; g.fillRect(0, 0, w * 0.3, h); g.fillStyle = "#fff"; g.font = "bold 220px sans-serif"; g.fillText("KH", w * 0.35, h * 0.75); }),
    render1: pic(900, 600, (g, w, h) => { const gr = g.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, "#9cc3e6"); gr.addColorStop(1, "#e8d7b8"); g.fillStyle = gr; g.fillRect(0, 0, w, h); g.fillStyle = "#555"; g.fillRect(250, 250, 400, 300); }, "image/jpeg"),
    render2: pic(900, 600, (g, w, h) => { g.fillStyle = "#2b3440"; g.fillRect(0, 0, w, h); g.fillStyle = "#f5c46b"; g.fillRect(300, 200, 300, 250); }, "image/jpeg"),
    stone: pic(256, 256, (g, w, h) => { for (let y = 0; y < h; y += 32) for (let x = 0; x < w; x += 64) { g.fillStyle = (x + y) % 128 ? "#a5432e" : "#8e3a28"; g.fillRect(x + ((y / 32) % 2) * 32, y, 62, 30); } }, "image/jpeg") };
}, addSpaces(ifc, flatsOn("Level 1", "1", 2, { w: 5000, d: 8000, bedrooms: [2, 1] })));
const buf = k => Buffer.from(made[k], "base64");

const SLUG = "gallery-test-k3x9q2m7ab", ST = `${base}/stored/${SLUG}`;
const reply = { slug: SLUG, model_url: `${ST}/model-1.glb`, units: [], logo_url: `${ST}/v1/logo.png`,
  settings: { name: "Ollic Homes Guzape", city: "Abuja", brand: { name: "OLLIC", colour: "#d42127", partner: "Katampe Homes" }, contact: { whatsapp: "08159998141" }, show: { gallery: true }, setting: "garden" },
  scene: { front: [0, 1], assignments: { [made.wall]: { id: "my-5b1c0d2e-1111-4222-8333-944455556666", scale: 1 } } },
  gallery: [{ kind: "render", url: `${ST}/v1/g0.jpg`, label: "AI concept — not to scale", w: 900, h: 600 }, { kind: "render", url: `${ST}/v1/g1.jpg`, label: "AI concept — not to scale", w: 900, h: 600 },
    { kind: "film", url: `${ST}/v1/g2.mp4`, title: "Walk through Flat 1A", label: "AI concept — not to scale", duration: 12.5, w: 1920, h: 1080 }],
  views: [{ name: "From the garden", pose: { position: [16, 4, 20], target: [5, 1.5, 4], fov: 50 } }],
  materials: [{ id: "my-5b1c0d2e-1111-4222-8333-944455556666", name: "Red brick", cls: "brick", size: 1.2, rough: 0.8, metal: 0, plain: "#9a3e2b", urls: { color: `${ST}/v1/m/5b1c/color.jpg` } }] };
const files = { "model-1.glb": [buf("glb"), "model/gltf-binary"], "v1/logo.png": [buf("logo"), "image/png"], "v1/g0.jpg": [buf("render1"), "image/jpeg"],
  "v1/g1.jpg": [buf("render2"), "image/jpeg"], "v1/g2.mp4": [Buffer.from("not really a film"), "video/mp4"], "v1/m/5b1c/color.jpg": [buf("stone"), "image/jpeg"] };
const ctx = await browser.newContext({ ...devices["Pixel 7"] });
const bp = await ctx.newPage(); const berrors = []; bp.on("pageerror", e => berrors.push(e.message));
const asked = [];
await bp.route(`**/api/public/buyer/${SLUG}`, r => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(reply) }));
await bp.route("**/api/public/buyer/*/event", r => r.fulfill({ status: 204 }));
await bp.route("**/stored/**", async r => {
  const key = r.request().url().split(`/stored/${SLUG}/`)[1].split("#")[0];
  asked.push(key);
  if (key === "model-1.glb") await new Promise(res => setTimeout(res, 600));   // a slow line: the loading screen is seen
  const f = files[key];
  await r.fulfill(f ? { status: 200, contentType: f[1], body: f[0], headers: { "content-length": String(f[0].length) } } : { status: 404 });
});
await bp.goto(`${base}/buyer.html?slug=${SLUG}`);
await bp.waitForFunction(() => document.querySelector("#bpLoadName").textContent && !document.querySelector("#bpLoadLogo").hidden && document.querySelector("#bpLoadLogo").naturalWidth > 0, null, { timeout: 20000 });
check(await bp.textContent("#bpLoadName") === "Ollic Homes Guzape", "while it opens: the developer's logo and the project's name");
await bp.screenshot({ path: join(OUT, "buyer-loading-phone.png") });
await bp.waitForFunction(() => window.__buyer?.ready || window.__buyer?.error, null, { timeout: 60000 });
const head = await bp.evaluate(() => ({ bar: document.querySelector("#bpLoadBar").style.width, logo: document.querySelector("#bpLogo").naturalWidth > 0 && !document.querySelector("#bpLogo").hidden,
  name: document.querySelector("#bpBrandName").textContent, partner: getComputedStyle(document.querySelector("#bpPartner"), "::before").content + document.querySelector("#bpPartner").textContent }));
check(head.bar === "100%", `the loading bar shows the building's file arriving, to the end (${head.bar})`);
check(head.logo && head.name === "OLLIC" && head.partner === '"with "Katampe Homes', `the header: logo, developer and partner (${head.partner})`);
check(!asked.some(k => k.startsWith("v1/g")), `the gallery's files wait until it is opened (asked for: ${asked.join(", ")})`);
// the owner's own material on the wall
const wallLook = await bp.evaluate(async key => {
  const v = window.__buyer.viewer, e = v.engine(), [gid] = key.split("#");
  for (let i = 0; i < 100; i++) { const m = e.elements.find(x => x.userData.globalId === gid)?.material; if (m?.map?.image?.src || m?.map?.image?.currentSrc) return m.map.image.src || m.map.image.currentSrc; await new Promise(r => setTimeout(r, 100)); }
  return null;
}, made.wall);
check(wallLook && wallLook.endsWith("/v1/m/5b1c/color.jpg"), `the owner's own material shows on the wall, from the page's copy (${wallLook})`);
await bp.screenshot({ path: join(OUT, "buyer-branded-phone.png") });

// the gallery
check(await bp.isVisible("#bpGalleryBtn"), "the page offers Gallery");
await bp.click("#bpGalleryBtn");
const tabs = await bp.locator("#bpGalleryTabs button").allTextContents();
check(tabs.join() === "Pictures (2),Films (1),Views (1)", `pictures, films and views (${tabs.join(", ")})`);
await bp.waitForFunction(() => [...document.querySelectorAll("#bpGalleryBody img")].every(i => i.complete && i.naturalWidth > 0));
await bp.screenshot({ path: join(OUT, "buyer-gallery-phone.png") });
await bp.click("#bpGalleryBody button >> nth=1");
await bp.waitForSelector("#bpLightbox:not([hidden])");
let lbx = await bp.evaluate(() => ({ src: document.querySelector("#bpLbImg").src, cap: document.querySelector("#bpLbCap").textContent }));
check(lbx.src.endsWith("/v1/g1.jpg") && lbx.cap === "AI concept — not to scale", `a picture opens large, with its label (${lbx.cap})`);
await bp.click("#bpLbNext");
lbx = await bp.evaluate(() => document.querySelector("#bpLbImg").src);
check(lbx.endsWith("/v1/g0.jpg"), "the next picture");
await bp.keyboard.press("Escape");
check(await bp.isHidden("#bpLightbox"), "Escape closes it");
await bp.click("#bpGalleryTabs [data-tab=films]");
await bp.click("#bpGalleryBody button");
const film = await bp.evaluate(() => ({ src: document.querySelector("#bpLbVideo").src, shown: !document.querySelector("#bpLbVideo").hidden, img: document.querySelector("#bpLbImg").hidden, cap: document.querySelector("#bpLbCap").textContent }));
check(film.shown && film.img && film.src.endsWith("/v1/g2.mp4") && film.cap.startsWith("Walk through Flat 1A"), `a film plays in the same viewer (${film.cap})`);
await bp.click("#bpLbClose");
await bp.click("#bpGalleryTabs [data-tab=views]");
await bp.click("#bpGalleryBody button:has-text('From the garden')");
await bp.waitForTimeout(300);
const pose = await bp.evaluate(() => window.__buyer.viewer.engine().camera.position.toArray().map(x => +x.toFixed(2)));
check(pose.join() === "16,4,20" && await bp.isHidden("#bpGallery"), `a saved view moves the camera there (${pose.join(", ")})`);

// walking in: white ceilings in the rooms; gone again outside
await bp.click("#bpEnterBtn");
await bp.waitForFunction(() => window.__buyer.walk?.last && !window.__buyer.walk.busy, null, { timeout: 60000 });
const ceil = await bp.evaluate(() => { const B = window.__buyer, c = B.walk.ceilings, cam = B.viewer.engine().camera.position, T = B.viewer.engine().THREE;
  const up = new T.Raycaster(cam.clone(), new T.Vector3(0, 1, 0)).intersectObject(c, true)[0];
  return { n: c?.children.length, rooms: B.walk.rooms.length, above: up ? +(up.distance + 1.6).toFixed(2) : null, colour: up ? "#" + up.object.material.color.getHexString() : null }; });
check(ceil.n === ceil.rooms && ceil.above > 2 && ceil.colour === "#f3f1ec", `walking in, each room has a plain white ceiling (${ceil.n} rooms, ${ceil.above} m above the floor)`);
await bp.screenshot({ path: join(OUT, "buyer-walk-ceiling-phone.png") });
const fits = await bp.evaluate(() => { const b = document.querySelector("#bpBar"); return [b.scrollWidth <= b.clientWidth + 1, b.getBoundingClientRect().right <= innerWidth]; });
check(fits[0] && fits[1], "all four buttons fit across a phone, none cut off");
await bp.click("#bpOutBtn");
check(await bp.evaluate(() => !window.__buyer.viewer.engine().scene.getObjectByName("ceilings")), "outside, the ceilings are gone (the building looks as modelled)");
check(!berrors.length, `no page errors on the Buyer page ${berrors.join(" | ")}`);

// the Studio panel: choosing the gallery, views and a logo
await page.evaluate(async logo => {
  const P = await import("./assets/buyerpanel.js");
  const css = document.createElement("link"); css.rel = "stylesheet"; css.href = "./assets/styles.css"; document.head.append(css);
  const wrap = document.createElement("div"); wrap.style.cssText = "position:fixed;inset:0;z-index:50;background:#fff;overflow:auto;padding:16px"; document.body.append(wrap);
  const root = document.createElement("section"); root.className = "card buyer-panel"; wrap.append(root);
  const img = `data:image/png;base64,${logo}`;
  window.__sent = [];
  let pub = { id: "p1", slug: "guzape-abcdefgh2k", path: "/p/guzape-abcdefgh2k", published: true, settings: { name: "Ollic Homes Guzape", brand: { name: "OLLIC", colour: "#d42127", partner: "Katampe Homes" }, contact: { whatsapp: "08159998141" } },
    gallery: [{ kind: "film", id: "v1" }], views: [{ name: "Front" }], logo_url: img, has_logo: true };
  window.__panel = P.createBuyerPanel({ root, viewer: () => null, modelId: () => "m1", projectId: () => "p1", projectName: () => "Guzape", toast: () => {}, store: {
    get: async () => ({ page: pub }), publish: async (id, body) => { window.__sent.push(body); pub = { ...pub, settings: body.settings }; return { page: pub }; }, unpublish: async () => ({ page: pub }), qr: async () => "<svg xmlns='http://www.w3.org/2000/svg'/>",
    getUnits: async () => ({ units: [] }), putUnits: async () => ({ units: [] }), leads: async () => ({ leads: [] }), numbers: async () => ({ days: [], totals: {} }), setLeadStatus: async () => ({}), leadsCsv: async () => "",
    outputs: async () => ({ images: [{ id: "r1", kind: "concept", label: "AI concept — not to scale", url: img }, { id: "r2", kind: "model", label: "Model render", url: img }] }),
    videos: async () => [{ id: "v1", title: "Walk through", url: "data:video/mp4;base64,AAAA" }],
    cameras: async () => ({ views: [{ id: "a", name: "Front", pose: { position: [1, 2, 3], target: [0, 0, 0], fov: 40, aspect: 1.5 } }, { id: "b", name: "Garden", pose: { position: [4, 5, 6], target: [0, 1, 0], fov: 55 } }] }) } });
  await window.__panel.load();
}, made.logo);
const panel = await page.evaluate(() => ({ items: [...document.querySelectorAll("#bpgList .bpg-item")].map(l => `${l.dataset.kind}:${l.dataset.id}:${l.querySelector("input").checked}`),
  views: [...document.querySelectorAll("#bpvList [data-view]")].map(l => `${l.textContent.trim()}:${l.querySelector("input").checked}`), logo: !document.querySelector("#bpfLogoImg").hidden, partner: document.querySelector("#bpfPartner").value }));
check(panel.items.join() === "film:v1:true,render:r1:false,render:r2:false" && panel.views.join() === "Front:true,Garden:false" && panel.logo && panel.partner === "Katampe Homes",
  `the panel shows what is on the page now, first, and the rest to choose (${panel.items.join(" | ")})`);
await page.check("#bpgList .bpg-item[data-id=r2] input");
await page.check("#bpvList [data-view='1'] input");
await page.setInputFiles("#bpfLogo", { name: "logo.png", mimeType: "image/png", buffer: buf("logo") });
await page.waitForFunction(() => document.querySelector("#bpfLogoImg").src.startsWith("data:image/png"));
await page.click("#bpfPublish");
await page.waitForFunction(() => window.__sent.length === 1);
const body = await page.evaluate(() => window.__sent[0]);
const logoSize = await page.evaluate(async src => { const i = new Image(); i.src = src; await i.decode(); return [i.naturalWidth, i.naturalHeight]; }, body.logo);
check(JSON.stringify(body.gallery) === JSON.stringify([{ kind: "film", id: "v1" }, { kind: "render", id: "r2" }]), `the ticked pictures and films go, in order (${JSON.stringify(body.gallery)})`);
check(body.views.length === 2 && body.views[1].name === "Garden" && JSON.stringify(body.views[1].pose) === JSON.stringify({ position: [4, 5, 6], target: [0, 1, 0], fov: 55 }), "the ticked views go, with only their position, target and lens");
check(body.logo.startsWith("data:image/png;base64,") && logoSize[0] === 512 && logoSize[1] === 171 && body.remove_logo === false && body.settings.brand.partner === "Katampe Homes", `the new logo goes, redrawn at most 512 px (${logoSize.join(" x ")})`);
await page.locator("section.buyer-panel").screenshot({ path: join(OUT, "buyer-panel-gallery.png") });
await page.click("#bpfLogoOff");
await page.click("#bpfPublish");
await page.waitForFunction(() => window.__sent.length === 2);
const body2 = await page.evaluate(() => window.__sent[1]);
check(body2.remove_logo === true && body2.logo === null, "Remove the logo removes it on the next update");
check(!errors.length, `no page errors in the Studio ${errors.join(" | ")}`);
await browser.close(); srv.close();
if (fails.length) { console.log(`\n${fails.length} failed`); process.exit(1); }
console.log("\nBuyer page gallery and polish: all passed");
