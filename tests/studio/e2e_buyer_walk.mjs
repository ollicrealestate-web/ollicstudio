// Buyer page, walking in. A house with inside walls and doors (living room, kitchen and bedroom downstairs, a family
// room upstairs) on a phone: Enter goes in through the front door into the living room; every room can be reached
// from the room list and from the small plan; in each, the eyes are 1.6 m (within 2 cm) above the floor and the
// camera stands inside the room; every glide passes through doors, never through a wall (each step of the way is
// checked against the walls); the upstairs room, with no stair modelled, is reached by a fade, not a glide; the pad
// walks and turns and the walls stop the walker; Outside brings the building back.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { serve } from "../sketch/e2e_phase1.mjs";
import { testBox } from "../sketch/testbox.mjs";
import { addSpaces } from "./spaces.mjs";
import * as G from "../../web/assets/sketch/geom.js";
import { makeWall } from "../../web/assets/sketch/walls.js";
import { makeOpening } from "../../web/assets/sketch/openings.js";

const require = createRequire(import.meta.url);
const { chromium, devices } = require("playwright");
const OUT = process.argv[2] || "out/studio";
mkdirSync(OUT, { recursive: true });
const fails = [];
const check = (ok, msg) => { if (!ok) { fails.push(msg); console.log("FAIL", msg); } else console.log("ok  ", msg); };
const srv = await serve();
const base = `http://127.0.0.1:${srv.address().port}`;
const browser = await chromium.launch({ args: ["--use-gl=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist"] });

// the house: the test box with a partition at x = 6 m (two doors) and one at y = 4 m east of it (one door)
const doc = testBox();
const wall = (id, a, b) => { const w = makeWall(doc, { a: G.P(...a), b: G.P(...b), baseLevelId: "lv-1", topLevelId: "lv-2", unconnectedHeight: 3000, typeId: "wt-int100" }); w.id = id; doc.walls.push(w); };
wall("P1", [6000, 0], [6000, 8000]); wall("P2", [6000, 4000], [10000, 4000]);
const door = (wallId, pos, id) => { const o = makeOpening(doc, "door", "dt-900", wallId, pos); o.id = id; doc.openings.push(o); };
door("P1", 2000, "DP1a"); door("P1", 6000, "DP1b"); door("P2", 2000, "DP2");
const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
const errors = []; page.on("pageerror", x => errors.push(x.message));
await page.goto(`${base}/sketch.html`);
await page.waitForFunction(() => window.__sketch?.ready);
const ifc = await page.evaluate(async d => {
  const M = await import("./assets/sketch/model.js"), I = await import("./assets/sketch/ifc.js"), THREE = await import("three"), a = window.__sketch;
  a.loadDoc(M.normalize(d));
  return I.modelIfc(a, THREE, { name: "Walk test" }).text;
}, doc);
const i0 = 127.5, i1 = 10000 - 127.5, j1 = 8000 - 127.5;
const house = addSpaces(ifc, [
  { name: "G01", longName: "Living room", storey: "Level 1", poly: [[i0, i0], [5950, i0], [5950, j1], [i0, j1]] },
  { name: "G02", longName: "Kitchen", storey: "Level 1", poly: [[6050, i0], [i1, i0], [i1, 3950], [6050, 3950]] },
  { name: "G03", longName: "Bedroom", storey: "Level 1", poly: [[6050, 4050], [i1, 4050], [i1, j1], [6050, j1]] },
  { name: "F01", longName: "Family room", storey: "Level 2", poly: [[i0, i0], [i1, i0], [i1, j1], [i0, j1]] },
]);
const glb64 = await page.evaluate(async text => {
  const R = await import("./assets/ifcread.js");
  const r = await R.readIfc(new TextEncoder().encode(text));
  let bin = ""; const u8 = new Uint8Array(r.glb); for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(bin);
}, house);
const GLB = Buffer.from(glb64, "base64");
check(!errors.length, `the house is drawn and read (${errors.join(" | ")})`);

// the Buyer page on a phone (4x slower processor)
const SLUG = "walk-test-k3x9q2m7ab";
const reply = { slug: SLUG, model_url: `${base}/stored/${SLUG}/model-1.glb`, units: [],
  settings: { name: "Ollic Homes Guzape", city: "Abuja", brand: { name: "OLLIC", colour: "#d42127" }, contact: { whatsapp: "08159998141" }, show: { walk: true }, setting: "estate" },
  scene: { front: [0, 1] } };
const ctx = await browser.newContext({ ...devices["Pixel 7"] });
const bp = await ctx.newPage(); const berrors = []; bp.on("pageerror", x => berrors.push(x.message));
const cdp = await ctx.newCDPSession(bp); await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
await bp.route("**/api/public/buyer/**", r => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(reply) }));
await bp.route("**/stored/**", r => r.fulfill({ status: 200, contentType: "model/gltf-binary", body: GLB }));
await bp.goto(`${base}/buyer.html?slug=${SLUG}`);
await bp.waitForFunction(() => window.__buyer?.ready || window.__buyer?.error, null, { timeout: 300000 });   // a slow test machine with the phone's 4x slower processor
check(await bp.isVisible("#bpEnterBtn"), "the page offers Enter");

// where the camera is: its room, its eyes above the floor underfoot (a ray down to the slab), and the glide's way
// checked against every wall, column and window (each step, at knee, chest and eye height)
bp.on('console', m => { if (m.text().startsWith('THROUGH')) console.log(m.text()); });
const where = () => bp.evaluate(() => {
  const B = window.__buyer, v = B.viewer, e = v.engine(), T = e.THREE, w = B.walk, c = e.camera.position;
  const slabs = e.elements.filter(o => o.userData.ifcType === "IfcSlab");
  const ray = new T.Raycaster(new T.Vector3(c.x, c.y, c.z), new T.Vector3(0, -1, 0)); ray.far = 3;
  const floor = ray.intersectObjects(slabs, false).find(h => h.face && h.face.normal.y > 0.7);
  const r = w.roomAt(c.x, v.look.feet + 0.1, c.z);
  const solid = new Set(["IfcWall", "IfcWallStandardCase", "IfcColumn", "IfcWindow", "IfcCurtainWall"]);
  const walls = e.elements.filter(o => solid.has(o.userData.ifcType));
  let through = 0;
  const t = w.trace;
  for (let i = 1; i < t.length; i++) {
    const a = new T.Vector3(...t[i - 1]), b = new T.Vector3(...t[i]), d = b.clone().sub(a), len = d.length();
    if (len < 1e-4) continue;
    for (const h of [-1.15, -0.4, 0]) {   // knee, chest, eyes
      const rr = new T.Raycaster(a.clone().setY(a.y + h), d.clone().normalize(), 0, len);
      const hh = rr.intersectObjects(walls, false);
      if (hh.length) { through++; console.log("THROUGH", i, hh[0].object.userData.ifcType, hh[0].point.toArray().map(v => v.toFixed(2)).join(",")); }
    }
  }
  return { mode: v.mode, room: r?.label || null, inside: !!r && w.inside(r, c.x, c.z), eye: floor ? c.y - floor.point.y : null, spaceEye: r ? c.y - r.floorY : null, steps: t.length, through, last: w.last };
});

await bp.click("#bpEnterBtn");
await bp.waitForFunction(() => window.__buyer.walk.last && !window.__buyer.walk.busy, null, { timeout: 60000 });
let w = await where();
check(w.mode === "walk" && w.last.entered && w.last.how === "glide" && w.room === "Living room" && w.inside, `Enter goes in through the front door into the living room (${w.last.how}, in ${w.room})`);
check(w.steps > 3 && w.through === 0, `the way in passes through the door, not a wall (${w.steps} steps, ${w.through} through a wall)`);
check(w.eye !== null && Math.abs(w.eye - 1.6) <= 0.02, `eyes 1.6 m above the floor (${w.eye?.toFixed(3)} m)`);
// the wall check itself: a straight line from the living room's spot to the kitchen's (through the wall) is caught
const control = await bp.evaluate(() => {
  const B = window.__buyer, e = B.viewer.engine(), T = e.THREE, w = B.walk;
  const L = w.spotOf(w.rooms.find(r => r.label === "Living room")), K = w.spotOf(w.rooms.find(r => r.label === "Kitchen"));
  const walls = e.elements.filter(o => /^Ifc(Wall|WallStandardCase)$/.test(o.userData.ifcType));
  const a = new T.Vector3(L.x, L.feet + 1.2, L.z), b = new T.Vector3(K.x, K.feet + 1.2, K.z), d = b.clone().sub(a);
  return new T.Raycaster(a, d.clone().normalize(), 0, d.length()).intersectObjects(walls, false).length;
});
check(control > 0, `(the wall check catches a straight line through the wall: ${control} hit)`);
check(await bp.evaluate(() => window.__buyer.walk.openDoors) === 0, "the doors passed are closed again after the glide");
const view = await bp.evaluate(() => { const B = window.__buyer, e = B.viewer.engine(), T = e.THREE, c = e.camera.position, d = new T.Vector3(); e.camera.getWorldDirection(d);
  const h = new T.Raycaster(c.clone(), d).intersectObjects(e.elements.filter(o => o.visible && o.userData.ifcType !== "IfcSpace"), false)[0]; return h ? +h.distance.toFixed(2) : 99; });
check(view > 2.5, `the room is seen across its length, not from a door or wall in front (${view} m clear ahead)`);
check(await bp.isVisible(".bp-mini svg") && await bp.textContent("#bpHere") === "Living room", "the small plan and the room's name show");
await bp.screenshot({ path: join(OUT, "buyer-walk-living-phone.png") });

// every room, from the room list
const targets = ["Kitchen", "Bedroom", "Living room", "Bedroom", "Kitchen", "Family room", "Living room"];
let prev = "Living room";
for (const name of targets) {
  await bp.click("#bpRoomsBtn");
  await bp.click(`#bpRoomList button:has-text("${name}")`);
  await bp.waitForFunction(n => { const w = window.__buyer.walk; return !w.busy && w.here?.label === n; }, name, { timeout: 30000 });
  w = await where();
  const sameFloor = name !== "Family room" && prev !== "Family room";
  prev = name;
  check(w.inside && w.room === name, `${name}: the camera stands in the room`);
  check(Math.abs(w.eye - 1.6) <= 0.02 && Math.abs(w.spaceEye - 1.6) <= 0.02, `${name}: eyes ${w.eye.toFixed(3)} m above the floor`);
  if (sameFloor) check(w.last.how === "glide" && w.through === 0 && w.steps > 2, `${name}: glided through the doors (${w.steps} steps, ${w.through} through a wall)`);
  else check(w.last.how === "fade", `${name}: another floor with no stair, so the view fades across (${w.last.how})`);
  if (name === "Kitchen" && !fails.length) await bp.screenshot({ path: join(OUT, "buyer-walk-kitchen-phone.png") });
}

// the small plan: you are here, and tapping a room goes there
const mini = await bp.evaluate(() => {
  const g = document.querySelector(".bp-mini g.here"), you = document.querySelector(".bp-you");
  const yb = you.getBoundingClientRect(), gb = g?.getBoundingClientRect();
  const cx = yb.left + yb.width / 2, cy = yb.top + yb.height / 2;
  return { here: g?.getAttribute("data-room"), inRoom: !!gb && cx > gb.left - 6 && cx < gb.right + 6 && cy > gb.top - 6 && cy < gb.bottom + 6, rooms: document.querySelectorAll(".bp-mini g[data-room]").length };
});
check(mini.rooms === 3 && mini.inRoom, `the plan shows the floor's 3 rooms and you are in the living room on it (${JSON.stringify(mini)})`);
const bedId = await bp.evaluate(() => window.__buyer.walk.rooms.find(r => r.label === "Bedroom").id);
await bp.click(`.bp-mini g[data-room="${bedId}"]`);
await bp.waitForFunction(() => { const w = window.__buyer.walk; return !w.busy && w.here?.label === "Bedroom"; }, null, { timeout: 30000 });
w = await where();
check(w.room === "Bedroom" && w.last.how === "glide" && w.through === 0, "tapping the bedroom on the plan walks there through the doors");

// the pad: turn, walk; the wall stops the walker
// the page's own clock: how long each button was really held
await bp.evaluate(() => { window.__held = []; for (const b of document.querySelectorAll(".bp-padb")) { b.addEventListener("pointerdown", () => { window.__t0 = performance.now(); }); b.addEventListener("pointerup", () => window.__held.push((performance.now() - window.__t0) / 1000)); } });
const yaw0 = await bp.evaluate(() => window.__buyer.viewer.look.yaw);
const hold = async (sel, ms) => { const b = await bp.locator(sel).boundingBox(); await bp.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await bp.mouse.down(); await bp.waitForTimeout(ms); await bp.mouse.up(); };
await hold(".bp-padb.left", 1500);
const yaw1 = await bp.evaluate(() => window.__buyer.viewer.look.yaw);
await hold(".bp-padb.right", 1500);
const yaw2 = await bp.evaluate(() => window.__buyer.viewer.look.yaw);
const held = await bp.evaluate(() => window.__held);
// 1.6 rad a second for as long as it was held, however few frames this slow test phone draws
// (within 0.25 rad, or 15% when a slow test machine stalls between frames)
const near = (got, want) => Math.abs(got - want) < Math.max(0.25, Math.abs(want) * 0.15);
check(near(yaw1 - yaw0, 1.6 * held[0]) && near(yaw2 - yaw1, -1.6 * held[1]),
  `◀ turns left and ▶ right by the time held (${(yaw1 - yaw0).toFixed(2)} rad in ${held[0].toFixed(2)} s, ${(yaw2 - yaw1).toFixed(2)} rad in ${held[1].toFixed(2)} s)`);
const p0 = await bp.evaluate(() => window.__buyer.viewer.engine().camera.position.toArray());
await hold(".bp-padb.up", 8000);   // long enough to reach a wall (where the turns end varies a little on a slow test machine, so the way ahead can be short)
const after = await bp.evaluate(() => { const B = window.__buyer, c = B.viewer.engine().camera.position; return { p: c.toArray(), room: B.walk.roomAt(c.x, B.viewer.look.feet + 0.1, c.z)?.label || null }; });
const moved = Math.hypot(after.p[0] - p0[0], after.p[2] - p0[2]);
check(moved > 0.25 && after.room !== null, `▲ walks (${moved.toFixed(2)} m) and the walls stop it: still inside (${after.room})`);

// back outside
await bp.click("#bpOutBtn");
await bp.waitForTimeout(400);
const out = await bp.evaluate(() => ({ mode: window.__buyer.viewer.mode, enter: !document.querySelector("#bpEnterBtn").hidden, mini: document.querySelector(".bp-mini").hidden, pad: document.querySelector("#bpWalk").hidden }));
check(out.mode !== "walk" && out.enter && out.mini && out.pad, "Outside brings the whole building back, and Enter again");
check(!berrors.length, `no page errors ${berrors.join(" | ")}`);
await browser.close(); srv.close();
if (fails.length) { console.log(`\n${fails.length} failed`); process.exit(1); }
console.log("\nBuyer page walking: all passed");
