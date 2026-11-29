// The Buyer page: one public link that shows the building in 3D, exactly as modelled, with its materials and light,
// in a simple setting, turning slowly until the buyer touches it; and the developer's contact. It reads only the
// page's public content (/api/public/buyer/<slug>): never anything else of the owner's.
import { createViewer } from "./viewer.js";
import { buildSetting } from "./setting.js";
import { createFloors, STATUS_COLOUR } from "./buyerfloors.js";
import { naira, STATUSES } from "./units.js";
import { createWalk } from "./buyerwalk.js";

const $ = s => document.querySelector(s);
const api = (window.OLLIC_CONFIG?.apiUrl || "").replace(/\/$/, "");
const slug = (location.pathname.match(/^\/p\/([a-z0-9-]{8,80})\/?$/) || [])[1] || new URLSearchParams(location.search).get("slug") || "";
const state = { ready: false, data: null, viewer: null, error: null, floors: null, walk: null };
window.__buyer = state;

/** A phone number as WhatsApp wants it: country code and digits only (a Nigerian 0815… becomes 234815…). */
export function waNumber(raw) {
  let d = String(raw || "").replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.length === 11 && d.startsWith("0")) d = "234" + d.slice(1);
  return d.length >= 8 ? d : "";
}
const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, v);
  e.append(...kids.filter(k => k != null));
  return e;
};

function gone() {
  $("#bpLoading").hidden = true; $("#bpGone").hidden = false;
  document.title = "Page not available";
}

function fillPage(s) {
  document.title = s.name + (s.city ? ` · ${s.city}` : "");
  document.documentElement.style.setProperty("--brand", s.brand?.colour || "#d42127");
  $("#bpBrand").textContent = s.brand?.name || "";
  $("#bpName").textContent = s.name;
  $("#bpTag").textContent = s.tagline || "";
  $("#bpWhere").textContent = [s.address, s.city].filter(Boolean).join(", ");
  const c = s.contact || {}, list = [];
  const wa = waNumber(c.whatsapp);
  if (wa) {
    const text = `Hello ${s.brand?.name || ""}, I'm interested in ${s.name}${s.city ? ` in ${s.city}` : ""}. Please send me details.`.replace(/\s+/g, " ");
    list.push(el("a", { class: "wa", href: `https://wa.me/${wa}?text=${encodeURIComponent(text)}`, target: "_blank", rel: "noopener" }, el("span", {}, "WhatsApp us", el("small", {}, c.whatsapp))));
  }
  if (c.phone) list.push(el("a", { href: `tel:${c.phone.replace(/[^\d+]/g, "")}` }, el("span", {}, "Call", el("small", {}, c.phone))));
  if (c.email) list.push(el("a", { href: `mailto:${c.email}?subject=${encodeURIComponent(s.name)}` }, el("span", {}, "Email", el("small", {}, c.email))));
  $("#bpContactList").replaceChildren(...list);
  $("#bpContactBtn").hidden = !list.length;
}

function sheet(id, open) {
  if (open) document.querySelectorAll(".bp-sheet:not([hidden])").forEach(p => { if (p.id !== id) sheet(p.id, false); });   // one at a time
  const p = document.getElementById(id), btn = document.querySelector(`[aria-controls="${id}"]`);
  p.hidden = !open; btn?.setAttribute("aria-expanded", String(open));
}
$("#bpContactBtn").onclick = () => sheet("bpContact", $("#bpContact").hidden);
$("#bpRoomsBtn").onclick = () => { const open = $("#bpRooms").hidden; sheet("bpRooms", open); if (open) drawRoomList(); };
$("#bpFloorsBtn").onclick = () => { const open = $("#bpFloors").hidden; sheet("bpFloors", open); if (open) drawFloorList(); };

// ---------------------------------------------------------------- floors and units
function drawFloorList() {
  const f = state.floors; if (!f) return;
  const show = state.data.settings?.show || {};
  $("#bpFloorList").replaceChildren(...f.levels.map(l => {
    const c = f.counts(l.name);
    const b = el("button", { type: "button", "aria-pressed": String(f.floor === l.name), "data-floor": l.name },
      el("span", {}, f.prettyFloor(l.name)), c.all ? el("small", {}, show.availability === false ? `${c.all} unit${c.all === 1 ? "" : "s"}` : `${c.available} of ${c.all} available`) : null);
    b.onclick = () => { stopTurning(); f.show(f.floor === l.name ? null : l.name); drawFloorList(); };
    return el("li", {}, b);
  }));
  $("#bpAllFloors").hidden = !f.floor;
  $("#bpLegend").hidden = show.availability === false || !f.units.length;
}
$("#bpAllFloors").onclick = () => { state.floors?.show(null); drawFloorList(); firstView(state.viewer); };

// ---------------------------------------------------------------- walking in
/** The unit a room belongs to, if any (to say "Flat 1A · Kitchen"). */
const unitOfRoom = id => (state.data?.units || []).find(u => (u.spaces || []).includes(id));
function roomTitle(r) {
  if (!r) return "";
  const u = unitOfRoom(r.id), name = u ? r.label.replace(new RegExp(`^${u.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*[-–:]?\\s*`, "i"), "") : r.label;
  return u ? `${u.name} · ${name}` : name;
}
function drawRoomList() {
  const w = state.walk; if (!w) return;
  const levels = state.viewer.storeyLevels().slice().reverse(), groups = [];
  const byFloor = new Map();
  for (const r of w.rooms) byFloor.set(r.storey, [...(byFloor.get(r.storey) || []), r]);
  const order = [...levels.map(l => l.name).filter(n => byFloor.has(n)), ...[...byFloor.keys()].filter(n => !levels.some(l => l.name === n))];
  for (const f of order) {
    const list = byFloor.get(f).slice().sort((a, b) => roomTitle(a).localeCompare(roomTitle(b), undefined, { numeric: true }));
    groups.push(el("h3", {}, f || "Rooms"), el("ul", { class: "bp-room-list" }, ...list.map(r => {
      const b = el("button", { type: "button", "data-room": r.id, "aria-current": String(w.here === r) }, roomTitle(r), r.area ? el("small", {}, `${r.area.toFixed(1)} m²`) : null);
      b.onclick = () => { sheet("bpRooms", false); goRoom(r); };
      return el("li", {}, b);
    })));
  }
  $("#bpRoomList").replaceChildren(...groups);
}
async function goRoom(r) { await state.walk?.go(r); }
async function enterBuilding() {
  const v = state.viewer, w = state.walk; if (!w) return;
  stopTurning(); sheet("bpFloors", false); sheet("bpUnit", false); state.floors?.show(null);
  $("#bp").classList.add("walking");
  $("#bpEnterBtn").hidden = true; $("#bpFloorsBtn").hidden = true; $("#bpRoomsBtn").hidden = false; $("#bpOutBtn").hidden = false;
  $("#bpWalk").hidden = false; $("#bpHint").hidden = true;
  await w.enter();
  if (v.mode === "walk") { $("#bpHint").textContent = "Drag to look round · tap a room on the plan"; $("#bpHint").hidden = false; setTimeout(() => { $("#bpHint").hidden = true; }, 5000); }
}
function leaveBuilding() {
  const v = state.viewer, w = state.walk; if (!w) return;
  w.leave(); sheet("bpRooms", false);
  $("#bp").classList.remove("walking");
  $("#bpWalk").hidden = true; $("#bpHere").textContent = "";
  $("#bpEnterBtn").hidden = false; $("#bpRoomsBtn").hidden = true; $("#bpOutBtn").hidden = true;
  $("#bpFloorsBtn").hidden = !state.floorsShown;
  v.leaveWalk(); firstView(v);
}
$("#bpEnterBtn").onclick = () => enterBuilding();
$("#bpOutBtn").onclick = () => leaveBuilding();
// the walking pad: hold to walk or turn (phones); arrow keys and W/S do the same on a keyboard
for (const b of document.querySelectorAll(".bp-padb")) {
  const on = ev => { ev.preventDefault(); state.walk?.stop(); b.classList.add("on"); state.viewer?.hold(+b.dataset.f, +b.dataset.t); try { b.setPointerCapture(ev.pointerId); } catch { /* not a real pointer */ } };
  const off = () => { b.classList.remove("on"); state.viewer?.hold(0, 0); };
  b.addEventListener("pointerdown", on);
  for (const ev of ["pointerup", "pointercancel", "lostpointercapture"]) b.addEventListener(ev, off);
  b.addEventListener("contextmenu", ev => ev.preventDefault());
}

/** The words a buyer sends about one unit (WhatsApp). */
export function unitMessage(s, u) {
  const facts = [u.bedrooms ? `${u.bedrooms} bedroom${u.bedrooms === 1 ? "" : "s"}` : null, u.area ? `${Math.round(u.area)} m²` : null].filter(Boolean).join(", ");
  return `Hello ${s.brand?.name || ""}, I'm interested in ${u.name} at ${s.name}${facts ? ` (${facts})` : ""}. Please send me details.`.replace(/\s+/g, " ");
}
function openUnit(u) {
  const f = state.floors, s = state.data.settings || {};
  $("#bpUnitName").textContent = u.name;
  const st = u.status ? el("span", { class: "st", style: `background:${STATUS_COLOUR[u.status] || "#666"}` }, STATUSES[u.status] || u.status) : null;
  $("#bpUnitFacts").replaceChildren(...[st, [f.prettyFloor(u.floor), u.bedrooms ? `${u.bedrooms} bedroom${u.bedrooms === 1 ? "" : "s"}` : null, u.area ? `${Math.round(u.area)} m²` : null, u.price ? naira(u.price) : null].filter(Boolean).join(" · ")].filter(Boolean));
  const plan = f.plan(u);
  $("#bpUnitPlan").replaceChildren(...(plan ? [plan] : []));
  $("#bpUnitRooms").replaceChildren(...f.roomsOf(u).map(r => el("li", {}, el("span", {}, r.name), el("span", {}, r.area ? `${r.area.toFixed(1)} m²` : ""))));
  const wa = waNumber(s.contact?.whatsapp);
  $("#bpUnitAsk").hidden = !wa;
  if (wa) $("#bpUnitAsk").href = `https://wa.me/${wa}?text=${encodeURIComponent(unitMessage(s, u))}`;
  state.unit = u.id;
  sheet("bpUnit", true);
}
function stopTurning() { const v = state.viewer; if (v?.turning) { v.autoTurn(false); $("#bpHint").hidden = true; } }

/** Units and their status as the Studio has them now (checked every 30 seconds while the page is open). */
async function refresh() {
  if (document.hidden || !state.ready) return;
  try {
    const r = await fetch(`${api}/api/public/buyer/${encodeURIComponent(slug)}`, { headers: { Accept: "application/json" }, cache: "no-cache" });
    if (r.status === 404) { gone(); return; }
    if (!r.ok) return;
    const d = await r.json();
    if (JSON.stringify(d.units || []) !== JSON.stringify(state.data.units || [])) {
      state.data.units = d.units || [];
      state.floors?.update(state.data.units);
      if (!$("#bpFloors").hidden) drawFloorList();
      const open = state.unit && !$("#bpUnit").hidden && state.data.units.find(u => u.id === state.unit);
      if (open) openUnit(open);
    }
  } catch { /* offline for a moment: next time */ }
}
state.refresh = refresh;
document.addEventListener("click", e => { const x = e.target.closest("[data-close]"); if (x) sheet(x.dataset.close, false); });
document.addEventListener("keydown", e => { if (e.key === "Escape") document.querySelectorAll(".bp-sheet:not([hidden])").forEach(p => sheet(p.id, false)); });

/** The first view: a raised three-quarter view of the front-right corner, the whole building in sight. */
export function firstView(v) {
  const e = v.engine(), THREE = e.THREE, box = e.frame, c = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
  const [fx, fz] = v.front.dir, dir = new THREE.Vector3(fx - fz, 0, fz + fx).normalize();   // half-way between the front and its right side
  dir.y = 0.5; dir.normalize();
  const fov = e.camera.fov * Math.PI / 180, aspect = e.camera.aspect || 1;
  const r = size.length() / 2, d = r / Math.sin(Math.min(fov, 2 * Math.atan(Math.tan(fov / 2) * aspect)) / 2) * 1.25;
  v.showPose({ position: c.clone().addScaledVector(dir, d).toArray(), target: c.toArray(), fov: e.camera.fov });
}

async function start() {
  if (!slug) { gone(); return; }
  let res;
  try { res = await fetch(`${api}/api/public/buyer/${encodeURIComponent(slug)}`, { headers: { Accept: "application/json" }, cache: "no-cache" }); }
  catch { $("#bpLoadMsg").textContent = "The page could not be reached. Check your connection and try again."; return; }
  if (res.status === 404) { gone(); return; }
  if (!res.ok) { $("#bpLoadMsg").textContent = "The page could not be opened just now. Please try again in a minute."; return; }
  const data = state.data = await res.json();
  fillPage(data.settings || {});
  $("#bpLoadMsg").textContent = "Loading the building in 3D…";

  const v = state.viewer = createViewer($("#bpView"), { readOnly: true });
  await v.load(data.model_url);
  const scene = data.scene || {};
  if (scene.assignments && Object.keys(scene.assignments).length) v.setAssignments(scene.assignments);
  if (scene.front?.length === 2) v.setFront(scene.front, "you");
  const light = Object.fromEntries(Object.entries(scene.light || {}).filter(([, x]) => x != null));
  if (Object.keys(light).length) v.setLight(light);
  // the setting round the building, by its front
  const e = v.engine();
  const kind = data.settings?.setting || "estate";
  v.addScenery(buildSetting(kind, { box: e.frame, groundY: e.groundY, front: v.front.dir, quality: e.quality }));
  firstView(v);
  v.autoTurn(true);
  const stop = () => { if (v.turning) { v.autoTurn(false); $("#bpHint").hidden = true; } };
  for (const ev of ["pointerdown", "wheel", "touchstart", "keydown"]) $("#bpView").addEventListener(ev, stop, { passive: true });

  // floors and units
  const show = data.settings?.show || {};
  state.floors = createFloors({ viewer: v, data, el, onUnit: openUnit });
  state.floorsShown = show.floors !== false && (state.floors.levels.length > 1 || (data.units || []).length > 0);
  $("#bpFloorsBtn").hidden = !state.floorsShown;
  // walking in, room to room
  state.walk = createWalk({ viewer: v, el, onRoom: r => { $("#bpHere").textContent = roomTitle(r); if (!$("#bpRooms").hidden) drawRoomList(); } });
  $("#bp").append(state.walk.planBox);
  $("#bpEnterBtn").hidden = show.walk === false || !state.walk.rooms.length;
  $("#bpView").addEventListener("pointerdown", () => state.walk?.stop());
  let down = null;
  $("#bpView").addEventListener("pointerdown", ev => { down = [ev.clientX, ev.clientY]; });
  $("#bpView").addEventListener("pointerup", ev => {
    if (!down || Math.hypot(ev.clientX - down[0], ev.clientY - down[1]) > 6) return;
    const u = state.floors.unitAt(ev.clientX, ev.clientY);
    if (u) openUnit(u);
  });
  setInterval(refresh, 30000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });

  $("#bpLoading").hidden = true; $("#bpBar").hidden = false; $("#bpHint").hidden = false;
  setTimeout(() => { $("#bpHint").hidden = true; }, 6000);
  state.ready = true;
}
start().catch(err => { state.error = String(err?.message || err); $("#bpLoadMsg").textContent = "The building could not be shown on this device."; console.error(err); });
