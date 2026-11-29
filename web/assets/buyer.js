// The Buyer page: one public link that shows the building in 3D, exactly as modelled, with its materials and light,
// in a simple setting, turning slowly until the buyer touches it; and the developer's contact. It reads only the
// page's public content (/api/public/buyer/<slug>): never anything else of the owner's.
import { createViewer } from "./viewer.js";
import { buildSetting } from "./setting.js";
import { createFloors, STATUS_COLOUR } from "./buyerfloors.js";
import { naira, STATUSES } from "./units.js";
import { createWalk } from "./buyerwalk.js";
import { registerMaterial } from "./materials/look.js";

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
  $("#bpBrandName").textContent = s.brand?.name || "";
  $("#bpPartner").textContent = s.brand?.partner || "";
  $("#bpLoadName").textContent = s.name || "";
  $("#bpName").textContent = s.name;
  $("#bpTag").textContent = s.tagline || "";
  $("#bpWhere").textContent = [s.address, s.city].filter(Boolean).join(", ");
  const c = s.contact || {}, list = [];
  const wa = waNumber(c.whatsapp);
  if (wa) {
    const text = `Hello ${s.brand?.name || ""}, I'm interested in ${s.name}${s.city ? ` in ${s.city}` : ""}. Please send me details.`.replace(/\s+/g, " ");
    list.push(el("a", { class: "wa", "data-ev": "whatsapp", href: `https://wa.me/${wa}?text=${encodeURIComponent(text)}`, target: "_blank", rel: "noopener" }, el("span", {}, "WhatsApp us", el("small", {}, c.whatsapp))));
  }
  if (c.phone) list.push(el("a", { "data-ev": "call", href: `tel:${c.phone.replace(/[^\d+]/g, "")}` }, el("span", {}, "Call", el("small", {}, c.phone))));
  if (c.email) list.push(el("a", { "data-ev": "email", href: `mailto:${c.email}?subject=${encodeURIComponent(s.name)}` }, el("span", {}, "Email", el("small", {}, c.email))));
  $("#bpContactList").replaceChildren(...list);
  $("#bpContactBtn").hidden = false;     // booking an inspection is always there
}

function sheet(id, open) {
  if (open) document.querySelectorAll(".bp-sheet:not([hidden])").forEach(p => { if (p.id !== id) sheet(p.id, false); });   // one at a time
  const p = document.getElementById(id), btn = document.querySelector(`[aria-controls="${id}"]`);
  p.hidden = !open; btn?.setAttribute("aria-expanded", String(open));
  // a tall sheet on a phone: the page's title steps aside rather than show half-covered behind it
  $("#bp").classList.toggle("sheet-tall", [...document.querySelectorAll(".bp-sheet:not([hidden])")].some(x => ["bpBook", "bpUnit", "bpRooms", "bpGallery"].includes(x.id)));
}
$("#bpContactBtn").onclick = () => sheet("bpContact", $("#bpContact").hidden);
$("#bpRoomsBtn").onclick = () => { const open = $("#bpRooms").hidden; sheet("bpRooms", open); if (open) drawRoomList(); };
$("#bpFloorsBtn").onclick = () => { const open = $("#bpFloors").hidden; sheet("bpFloors", open); if (open) drawFloorList(); };

// ---------------------------------------------------------------- the logo, and the model with how much has arrived
function showLogo(url) {
  if (!url) return;
  for (const [id, cls] of [["#bpLogo", "has-logo"], ["#bpLoadLogo", null]]) {
    const img = $(id); img.alt = `${state.data?.settings?.brand?.name || ""} logo`; img.src = url; img.hidden = false;
    if (cls) { $("#bpBrand").classList.add(cls); img.onerror = () => { img.hidden = true; $("#bpBrand").classList.remove(cls); }; }
    else img.onerror = () => { img.hidden = true; };
  }
}
/** The model file, showing how much has arrived (a phone on a slow line sees it moving). Returns a link to it. */
async function fetchModel(url) {
  const bar = $("#bpLoadBar"), r = await fetch(url);
  if (!r.ok) throw new Error("The building's file could not be loaded.");
  const total = +r.headers.get("content-length") || 0;
  if (!r.body || !total) { const b = await r.blob(); bar.style.width = "100%"; return URL.createObjectURL(b); }
  const reader = r.body.getReader(), parts = []; let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); got += value.length;
    bar.style.width = `${Math.max(6, Math.min(100, (got / total) * 100)).toFixed(0)}%`;
    $("#bpLoadMsg").textContent = `Loading the building in 3D… ${Math.min(100, Math.round((got / total) * 100))}%`;
  }
  return URL.createObjectURL(new Blob(parts, { type: "model/gltf-binary" }));
}

// ---------------------------------------------------------------- gallery: pictures, films, views
let galleryTab = null, lb = { list: [], i: 0 };
function galleryTabs() {
  const d = state.data || {}, pics = (d.gallery || []).filter(g => g.kind === "render"), films = (d.gallery || []).filter(g => g.kind === "film");
  return [["pictures", "Pictures", pics], ["films", "Films", films], ["views", "Views", d.views || []]].filter(t => t[2].length);
}
function drawGallery(tab) {
  const tabs = galleryTabs(); if (!tabs.length) return;
  galleryTab = tabs.some(t => t[0] === tab) ? tab : tabs[0][0];
  $("#bpGalleryTabs").replaceChildren(...tabs.map(([k, name, list]) => {
    const b = el("button", { type: "button", role: "tab", "aria-selected": String(k === galleryTab), "data-tab": k }, `${name} (${list.length})`);
    b.onclick = () => drawGallery(k);
    return b;
  }));
  const [, , list] = tabs.find(t => t[0] === galleryTab);
  if (galleryTab === "views") {
    $("#bpGalleryBody").replaceChildren(el("div", { class: "bp-view-list" }, ...list.map(v => {
      const b = el("button", { type: "button" }, v.name);
      b.onclick = () => { sheet("bpGallery", false); if (state.viewer.mode === "walk") leaveBuilding(); stopTurning(); state.floors?.show(null); state.viewer.showPose(v.pose); };
      return b;
    })));
    return;
  }
  $("#bpGalleryBody").replaceChildren(el("div", { class: "bp-grid" }, ...list.map((g, i) => {
    const b = el("button", { type: "button", "aria-label": g.kind === "film" ? `Play the film ${g.title || ""}` : `Open picture ${i + 1}${g.label ? `: ${g.label}` : ""}` },
      g.kind === "film" ? el("video", { src: g.url + "#t=0.5", muted: "", playsinline: "", preload: "metadata" }) : el("img", { src: g.url, alt: "", loading: "lazy", decoding: "async" }),
      g.kind === "film" ? el("span", { class: "play" }, `▶ ${g.duration ? `${Math.round(g.duration)} s` : "Play"}`) : null);
    b.onclick = () => openLightbox(list, i);
    return b;
  })));
}
function openLightbox(list, i) {
  lb = { list, i: (i + list.length) % list.length };
  const g = lb.list[lb.i], film = g.kind === "film", img = $("#bpLbImg"), vid = $("#bpLbVideo");
  img.hidden = film; vid.hidden = !film;
  if (film) { img.removeAttribute("src"); vid.src = g.url; } else { vid.pause(); vid.removeAttribute("src"); img.src = g.url; img.alt = g.label || "A picture of the building"; }
  $("#bpLbCap").textContent = [g.title, g.label].filter(Boolean).join(" · ");
  $("#bpLbPrev").hidden = $("#bpLbNext").hidden = list.length < 2;
  $("#bpLightbox").hidden = false; $("#bpLbClose").focus();
}
function closeLightbox() { $("#bpLbVideo").pause(); $("#bpLightbox").hidden = true; }
$("#bpLbClose").onclick = closeLightbox;
$("#bpLbPrev").onclick = () => openLightbox(lb.list, lb.i - 1);
$("#bpLbNext").onclick = () => openLightbox(lb.list, lb.i + 1);
document.addEventListener("keydown", e => {
  if ($("#bpLightbox").hidden) return;
  if (e.key === "Escape") { e.preventDefault(); closeLightbox(); } else if (e.key === "ArrowLeft") openLightbox(lb.list, lb.i - 1); else if (e.key === "ArrowRight") openLightbox(lb.list, lb.i + 1);
});
$("#bpGalleryBtn").onclick = () => { const open = $("#bpGallery").hidden; sheet("bpGallery", open); if (open) drawGallery(galleryTab); };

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
  $("#bpEnterBtn").hidden = true; $("#bpFloorsBtn").hidden = true; $("#bpRoomsBtn").hidden = !w.rooms.length; $("#bpOutBtn").hidden = false;
  $("#bpWalk").hidden = false; $("#bpHint").hidden = true;
  count("enter");
  await w.enter();
  if (v.mode === "walk") { $("#bpHint").textContent = w.rooms.length ? "Drag to look round · tap a room on the plan" : "Drag to look round · hold the arrows to walk"; $("#bpHint").hidden = false; setTimeout(() => { $("#bpHint").hidden = true; }, 5000); }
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

// ---------------------------------------------------------------- counting (the owner's numbers: nothing about the buyer)
const counted = new Set();
function count(kind, once = false) {
  if (!state.data || (once && counted.has(kind))) return;
  counted.add(kind);
  try { fetch(`${api}/api/public/buyer/${encodeURIComponent(slug)}/event`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind }), keepalive: true }).catch(() => {}); }
  catch { /* counting never gets in the way */ }
}
document.addEventListener("click", e => { const a = e.target.closest("a[data-ev]"); if (a) count(a.dataset.ev); });

// ---------------------------------------------------------------- booking an inspection
const PHONE = /^\+?[0-9 ()-]{7,20}$/, EMAIL = /^[^@\s]{1,64}@[^@\s]{1,190}\.[A-Za-z]{2,24}$/;
let bookOpened = 0;
function openBook(unitId = "") {
  const units = state.data?.units || [];
  $("#bpbUnitRow").hidden = !units.length;
  $("#bpbUnit").replaceChildren(el("option", { value: "" }, "Any unit"), ...units.filter(u => u.status !== "sold").map(u => el("option", { value: u.id }, u.name)));
  $("#bpbUnit").value = units.some(u => u.id === unitId) ? unitId : "";
  const today = new Date(Date.now() + 3600000).toISOString().slice(0, 10);     // Lagos
  $("#bpbDate").min = today;
  $("#bpbOut").textContent = ""; $("#bpBookForm").hidden = false; $("#bpbThanks").hidden = true;
  bookOpened = performance.now();
  sheet("bpBook", true);
  setTimeout(() => $("#bpbName").focus({ preventScroll: true }), 50);
}
$("#bpBookBtn").onclick = () => openBook();
$("#bpBookForm").addEventListener("input", e => { if (e.target.getAttribute("aria-invalid")) { e.target.removeAttribute("aria-invalid"); $("#bpbOut").textContent = ""; } });
$("#bpUnitBook").onclick = () => openBook(state.unit || "");
$("#bpBookForm").addEventListener("submit", async ev => {
  ev.preventDefault();
  const f = $("#bpBookForm"), out = $("#bpbOut"), val = id => $(id).value.trim();
  for (const x of f.querySelectorAll("[aria-invalid]")) x.removeAttribute("aria-invalid");
  const bad = (id, msg) => { $(id).setAttribute("aria-invalid", "true"); $(id).focus(); out.textContent = msg; };
  const name = val("#bpbName"), phone = val("#bpbPhone"), email = val("#bpbEmail");
  if (name.length < 2) return bad("#bpbName", "Please write your name.");
  if (!phone && !email) return bad("#bpbPhone", "Please give a phone number or an email address, so we can reply.");
  if (phone && !PHONE.test(phone)) return bad("#bpbPhone", "Please write the phone number with digits only (and + for the country).");
  if (email && !EMAIL.test(email)) return bad("#bpbEmail", "Please check the email address.");
  const body = { kind: "inspection", name, phone: phone || null, email: email || null, message: val("#bpbMsg") || null, unit_id: $("#bpbUnit").value || null,
    visit_date: $("#bpbDate").value || null, website: $("#bpbWebsite").value || null, elapsed_ms: Math.round(performance.now() - bookOpened) };
  $("#bpbSend").disabled = true; out.textContent = "";
  try {
    const r = await fetch(`${api}/api/public/buyer/${encodeURIComponent(slug)}/lead`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (r.ok) {
      const s = state.data.settings || {}, when = body.visit_date ? new Date(body.visit_date + "T12:00:00").toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" }) : null;
      $("#bpbThanksText").textContent = `${s.brand?.name || "We"} will ${phone ? "call you" : "write to you"} shortly${when ? ` to fix the time on ${when}` : " to fix a time"}.`;
      $("#bpBookForm").hidden = true; $("#bpbThanks").hidden = false; f.reset();
      return;
    }
    const d = await r.json().catch(() => ({}));
    const detail = typeof d.detail === "string" ? d.detail : Array.isArray(d.detail) ? String(d.detail[0]?.msg || "").replace(/^Value error, /, "") : "";
    out.textContent = detail || "It could not be sent just now. Please try again, or use WhatsApp.";
  } catch { out.textContent = "It could not be sent: check your connection and try again, or use WhatsApp."; }
  finally { $("#bpbSend").disabled = false; }
});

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
  $("#bpUnitAsk").setAttribute("data-ev", "whatsapp");
  $("#bpUnitBook").hidden = u.status === "sold";
  state.unit = u.id;
  sheet("bpUnit", true);
  count("unit");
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
document.addEventListener("keydown", e => { if (e.key === "Escape" && !e.defaultPrevented && $("#bpLightbox").hidden) document.querySelectorAll(".bp-sheet:not([hidden])").forEach(p => sheet(p.id, false)); });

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

  showLogo(data.logo_url);
  const v = state.viewer = createViewer($("#bpView"), { readOnly: true });
  const file = await fetchModel(data.model_url);
  $("#bpLoadMsg").textContent = "Setting up the view…";
  await v.load(file);
  URL.revokeObjectURL(file);
  // the owner's own materials (made from their photos), before the materials are put on
  for (const m of data.materials || []) if (m.urls?.color) registerMaterial({ id: m.id, name: m.name, cls: m.cls, size: m.size, sizeV: m.sizeV, color: m.plain, rough: m.rough, metal: m.metal, urls: m.urls });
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
  // walking in: with rooms, room to room; without (a sketch, or an IFC without rooms), freely from the most open spot
  state.walkable = state.walk.rooms.length > 0 || e.elements.some(x => /^IfcWall/.test(x.userData.ifcType));
  $("#bpEnterBtn").hidden = show.walk === false || !state.walkable;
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

  $("#bpGalleryBtn").hidden = show.gallery === false || !galleryTabs().length;
  $("#bpLoading").hidden = true; $("#bpBar").hidden = false; $("#bpHint").hidden = false;
  setTimeout(() => { $("#bpHint").hidden = true; }, 6000);
  state.ready = true;
  count("view", true);
}
start().catch(err => { state.error = String(err?.message || err); $("#bpLoadMsg").textContent = "The building could not be shown on this device."; console.error(err); });
