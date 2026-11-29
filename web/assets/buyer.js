// The Buyer page: one public link that shows the building in 3D, exactly as modelled, with its materials and light,
// in a simple setting, turning slowly until the buyer touches it; and the developer's contact. It reads only the
// page's public content (/api/public/buyer/<slug>): never anything else of the owner's.
import { createViewer } from "./viewer.js";
import { buildSetting } from "./setting.js";

const $ = s => document.querySelector(s);
const api = (window.OLLIC_CONFIG?.apiUrl || "").replace(/\/$/, "");
const slug = (location.pathname.match(/^\/p\/([a-z0-9-]{8,80})\/?$/) || [])[1] || new URLSearchParams(location.search).get("slug") || "";
const state = { ready: false, data: null, viewer: null, error: null };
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
  const p = document.getElementById(id), btn = document.querySelector(`[aria-controls="${id}"]`);
  p.hidden = !open; btn?.setAttribute("aria-expanded", String(open));
}
$("#bpContactBtn").onclick = () => sheet("bpContact", $("#bpContact").hidden);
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
  try { res = await fetch(`${api}/api/public/buyer/${encodeURIComponent(slug)}`, { headers: { Accept: "application/json" } }); }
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

  $("#bpLoading").hidden = true; $("#bpBar").hidden = false; $("#bpHint").hidden = false;
  setTimeout(() => { $("#bpHint").hidden = true; }, 6000);
  state.ready = true;
}
start().catch(err => { state.error = String(err?.message || err); $("#bpLoadMsg").textContent = "The building could not be shown on this device."; console.error(err); });
