// The Studio's Buyer page panel: the page's words, contact and setting; Publish (or Update: the link stays the same),
// Unpublish, the link to copy or open, and its QR code. What is published: the form, plus the model's materials,
// light and front as they are in the 3D view now.
import { SETTINGS } from "./setting.js";
import { findUnits, unitFromRooms, STATUSES, naira } from "./units.js";

const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) e[k] = v; else e.setAttribute(k, v === true ? "" : v);
  }
  e.append(...kids.filter(k => k != null));
  return e;
};
const LIGHT_KEYS = ["preset", "place", "minutes", "day", "exposure", "ground", "apron"];

/** root: the panel's element. store: { get(modelId), publish(modelId, body), unpublish(modelId), qr(modelId, origin) }. */
export function createBuyerPanel({ root, viewer, modelId, projectName, store, toast = () => {} }) {
  const field = (id, label, attrs = {}, hint = null) => el("label", { class: "bpf" }, el("span", {}, label), el("input", { id, ...attrs }), hint && el("small", { class: "hint" }, hint));
  root.replaceChildren(
    el("p", { class: "hint" }, "One link for buyers: your building in 3D, exactly as modelled, with its materials and light, in a simple setting. It opens on any phone without signing in."),
    el("div", { class: "bpf-grid" },
      field("bpfName", "Project name", { maxlength: "80", required: true, autocomplete: "off" }),
      field("bpfTag", "One line about it", { maxlength: "140", placeholder: "Two- and one-bedroom flats in Katampe Extension" }),
      field("bpfAddress", "Address", { maxlength: "160", placeholder: "Plot 2681, Katampe" }),
      field("bpfCity", "City", { maxlength: "60", placeholder: "Abuja" }),
      field("bpfBrand", "Developer's name (shown on the page)", { maxlength: "60" }),
      el("label", { class: "bpf" }, el("span", {}, "Brand colour"), el("input", { id: "bpfColour", type: "color", value: "#d42127" })),
      field("bpfWa", "WhatsApp number", { maxlength: "24", inputmode: "tel", placeholder: "0815 999 8141" }),
      field("bpfPhone", "Phone number", { maxlength: "24", inputmode: "tel" }),
      field("bpfEmail", "Email", { maxlength: "254", type: "email" }),
      el("label", { class: "bpf" }, el("span", {}, "Setting round the building"),
        el("select", { id: "bpfSetting" }, ...Object.entries(SETTINGS).map(([k, n]) => el("option", { value: k }, n))))),
    el("p", { class: "hint" }, "The materials, light and front are taken from the 3D view as it is now. Change them there first, then publish or update."),
    el("div", { class: "row" },
      el("button", { type: "button", class: "btn primary", id: "bpfPublish" }, "Publish the page"),
      el("button", { type: "button", class: "btn", id: "bpfUnpublish", hidden: true }, "Unpublish"),
      el("span", { class: "hint", id: "bpfMsg", role: "status" })),
    el("div", { class: "bpf-live", id: "bpfLive", hidden: true },
      el("div", { class: "bpf-link" },
        el("input", { id: "bpfLink", readonly: true, "aria-label": "The page's link" }),
        el("button", { type: "button", class: "btn", id: "bpfCopy" }, "Copy link"),
        el("a", { class: "btn", id: "bpfOpen", target: "_blank", rel: "noopener" }, "Open the page")),
      el("div", { class: "bpf-qr" }, el("img", { id: "bpfQr", alt: "QR code of the page's link", width: "180", height: "180" }),
        el("a", { class: "btn", id: "bpfQrSave", download: "buyer-page-qr.svg" }, "Save the QR code"))),
    el("fieldset", { class: "bpf-units" }, el("legend", {}, "Units (flats, shops)"),
      el("p", { class: "hint" }, "Buyers see each floor's units in colour: green available, amber reserved, grey sold. Changes to units show on a published page within a minute, without publishing again; showing prices or availability changes when you publish or update the page."),
      el("div", { class: "row" },
        el("button", { type: "button", class: "btn", id: "bpuFind" }, "Find units in the model"),
        el("button", { type: "button", class: "btn", id: "bpuPick" }, "Make a unit from rooms"),
        el("label", { class: "bpf-inline" }, el("input", { type: "checkbox", id: "bpfPrices" }), " Show prices"),
        el("label", { class: "bpf-inline" }, el("input", { type: "checkbox", id: "bpfAvail", checked: true }), " Show available / sold"),
        el("button", { type: "button", class: "btn primary", id: "bpuSave", hidden: true }, "Save the units"),
        el("span", { class: "hint", id: "bpuMsg", role: "status" })),
      el("div", { class: "bpu-pick", id: "bpuPickBox", hidden: true }),
      el("div", { class: "bpu-wrap" }, el("table", { class: "bpu-table", id: "bpuTable" }))));
  const $ = s => root.querySelector(s);
  let page = null;

  const contactDefaults = { whatsapp: "08159998141", phone: "", email: "ollicrealestate@gmail.com" };
  function fill(s = {}) {
    $("#bpfName").value = s.name || projectName() || "";
    $("#bpfTag").value = s.tagline || ""; $("#bpfAddress").value = s.address || ""; $("#bpfCity").value = s.city || "";
    $("#bpfBrand").value = s.brand?.name || "OLLIC"; $("#bpfColour").value = s.brand?.colour || "#d42127";
    const c = s.contact || (page ? {} : contactDefaults);
    $("#bpfWa").value = c.whatsapp || ""; $("#bpfPhone").value = c.phone || ""; $("#bpfEmail").value = c.email || "";
    $("#bpfSetting").value = s.setting || "estate";
    $("#bpfPrices").checked = !!s.show?.prices; $("#bpfAvail").checked = s.show?.availability !== false;
  }

  // ---------------------------------------------------------------- units
  let units = [], dirty = false;
  const rooms = () => viewer()?.spaces?.() || [], floors = () => (viewer()?.storeyLevels?.() || []).map(l => l.name);
  function setDirty(on) { dirty = on; $("#bpuSave").hidden = !on; if (on) $("#bpuMsg").textContent = "Not saved yet."; }
  function drawUnits() {
    const t = $("#bpuTable"), fl = floors();
    if (!units.length) { t.replaceChildren(el("caption", { class: "hint" }, "No units yet. Find them in the model, or make one from rooms.")); return; }
    const num = (u, k, attrs) => { const i = el("input", { type: "number", value: u[k] ?? "", "aria-label": `${u.name}: ${k}`, ...attrs }); i.oninput = () => { u[k] = i.value === "" ? (k === "price" ? null : 0) : +i.value; setDirty(true); }; return i; };
    t.replaceChildren(
      el("thead", {}, el("tr", {}, ...["Unit", "Floor", "Bedrooms", "Size (m²)", "Price (₦)", "Status", ""].map(h => el("th", {}, h)))),
      el("tbody", {}, ...units.map((u, i) => {
        const name = el("input", { value: u.name, maxlength: "60", "aria-label": "Unit name" }); name.oninput = () => { u.name = name.value.trim() || u.name; setDirty(true); };
        const floor = el("select", { "aria-label": `${u.name}: floor` }, ...[...new Set([...fl, u.floor].filter(Boolean))].map(f => el("option", { value: f, selected: f === u.floor }, f)));
        floor.onchange = () => { u.floor = floor.value; setDirty(true); };
        const st = el("select", { "aria-label": `${u.name}: status`, class: `bpu-st s-${u.status}` }, ...Object.entries(STATUSES).map(([k, n]) => el("option", { value: k, selected: k === u.status }, n)));
        st.onchange = () => { u.status = st.value; st.className = `bpu-st s-${u.status}`; setDirty(true); };
        const del = el("button", { type: "button", class: "btn sm", "aria-label": `Remove ${u.name}` }, "Remove");
        del.onclick = () => { units.splice(i, 1); setDirty(true); drawUnits(); };
        const price = num(u, "price", { min: "0", step: "100000", placeholder: "—" });
        price.title = naira(u.price);
        return el("tr", { "data-unit": u.id }, el("td", {}, name), el("td", {}, floor), el("td", {}, num(u, "bedrooms", { min: "0", max: "20", step: "1" })),
          el("td", {}, num(u, "area", { min: "0", step: "0.1" })), el("td", {}, price), el("td", {}, st), el("td", {}, del));
      })));
  }
  $("#bpuFind").onclick = () => {
    const { how, units: found } = findUnits(rooms(), floors());
    if (!found.length) { $("#bpuMsg").textContent = rooms().length ? "No units found from the rooms' names. Make each unit from its rooms instead." : "This model has no rooms (IfcSpace), so units cannot be found. Export the rooms from Revit with the IFC."; return; }
    // keep what was already set (price, status) for units that are found again
    const old = new Map(units.map(u => [u.id, u]));
    units = found.map(u => (old.has(u.id) ? { ...u, price: old.get(u.id).price, status: old.get(u.id).status, name: old.get(u.id).name } : u));
    setDirty(true); drawUnits();
    $("#bpuMsg").textContent = `${found.length} unit${found.length === 1 ? "" : "s"} found from the ${how === "zones" ? "apartments in your IFC" : "rooms' names"}. Check them, add prices, then save.`;
  };
  $("#bpuPick").onclick = () => {
    const box = $("#bpuPickBox"), all = rooms(), used = new Set(units.flatMap(u => u.spaces));
    if (!all.length) { $("#bpuMsg").textContent = "This model has no rooms (IfcSpace) to make units from."; return; }
    box.hidden = !box.hidden; if (box.hidden) return;
    const fl = floors(), pickFloor = el("select", { "aria-label": "Floor" }, ...fl.map(f => el("option", { value: f }, f)));
    const list = el("div", { class: "bpu-rooms" }), name = el("input", { placeholder: "Unit name, e.g. Flat 2B", maxlength: "60", "aria-label": "New unit's name" });
    const drawRooms = () => list.replaceChildren(...all.filter(r => r.storey === pickFloor.value && !used.has(r.id)).map(r =>
      el("label", {}, el("input", { type: "checkbox", value: r.id }), ` ${r.longName || r.name || "Room"} (${r.area.toFixed(1)} m²)`)));
    pickFloor.onchange = drawRooms; drawRooms();
    const add = el("button", { type: "button", class: "btn primary sm" }, "Add the unit");
    add.onclick = () => {
      const ids = [...list.querySelectorAll("input:checked")].map(i => i.value), n = name.value.trim();
      if (!n || !ids.length) { $("#bpuMsg").textContent = "Name the unit and tick its rooms."; return; }
      const u = unitFromRooms(n, all.filter(r => ids.includes(r.id)), fl);
      if (units.some(x => x.id === u.id)) u.id += "-" + (units.length + 1);
      units.push(u); setDirty(true); drawUnits(); box.hidden = true;
    };
    box.replaceChildren(el("div", { class: "row" }, el("label", {}, "Floor ", pickFloor), name, add), list);
  };
  $("#bpuSave").onclick = async () => {
    const b = $("#bpuSave"); b.disabled = true;
    try {
      units = (await store.putUnits(modelId(), units)).units;
      setDirty(false); drawUnits();
      $("#bpuMsg").textContent = page?.published ? "Saved. The page shows the change within a minute." : "Saved.";
    } catch (err) { $("#bpuMsg").textContent = err.message || "The units could not be saved."; }
    finally { b.disabled = false; }
  };
  async function showLive() {
    const live = !!page?.published;
    $("#bpfLive").hidden = !live; $("#bpfUnpublish").hidden = !live;
    $("#bpfPublish").textContent = live ? "Update the page" : page ? "Publish again (same link)" : "Publish the page";
    if (!live) return;
    const url = location.origin + page.path;
    $("#bpfLink").value = url; $("#bpfOpen").href = url;
    try {
      const svg = await store.qr(modelId(), location.origin);
      const src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
      $("#bpfQr").src = src; $("#bpfQrSave").href = src;
    } catch { $("#bpfQr").removeAttribute("src"); }
  }
  function settingsFromForm() {
    const v = id => $(id).value.trim();
    return { name: v("#bpfName"), tagline: v("#bpfTag"), address: v("#bpfAddress"), city: v("#bpfCity"),
      brand: { name: v("#bpfBrand") || "OLLIC", colour: $("#bpfColour").value },
      contact: { whatsapp: v("#bpfWa") || null, phone: v("#bpfPhone") || null, email: v("#bpfEmail") || null },
      show: { floors: true, walk: true, gallery: true, prices: $("#bpfPrices").checked, availability: $("#bpfAvail").checked }, setting: $("#bpfSetting").value };
  }
  function problem(s) {
    if (!s.name) return "Give the project a name.";
    for (const [k, label] of [["whatsapp", "WhatsApp number"], ["phone", "phone number"]]) if (s.contact[k] && !/^\+?[0-9 ()-]{7,20}$/.test(s.contact[k])) return `The ${label} should have digits only (spaces and + are fine).`;
    if (s.contact.email && !/^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$/.test(s.contact.email)) return "The email address does not look right.";
    if (!s.contact.whatsapp && !s.contact.phone && !s.contact.email) return "Add at least one way for buyers to reach you.";
    return null;
  }
  function scene() {
    const v = viewer(), l = v?.light || {};
    const KEEP = ["id", "tint", "scale", "rotation", "rough", "offset"];
    const assignments = Object.fromEntries(Object.entries(v?.assignments?.() || {}).filter(([, x]) => x?.id).map(([k, x]) => [k, Object.fromEntries(KEEP.filter(f => x[f] != null).map(f => [f, x[f]]))]));
    return { assignments, light: Object.fromEntries(LIGHT_KEYS.filter(k => l[k] != null).map(k => [k, l[k]])), front: v?.front?.dir || null };
  }

  $("#bpfPublish").onclick = async () => {
    const s = settingsFromForm(), bad = problem(s);
    if (bad) { $("#bpfMsg").textContent = bad; return; }
    const b = $("#bpfPublish"); b.disabled = true; $("#bpfMsg").textContent = page?.published ? "Updating the page…" : "Publishing…";
    try {
      page = (await store.publish(modelId(), { settings: s, scene: scene() })).page;
      $("#bpfMsg").textContent = "Published. Anyone with the link can open it.";
      await showLive();
    } catch (err) { $("#bpfMsg").textContent = err.message || "The page could not be published."; }
    finally { b.disabled = false; }
  };
  $("#bpfUnpublish").onclick = async () => {
    const b = $("#bpfUnpublish"); b.disabled = true;
    try {
      page = (await store.unpublish(modelId())).page;
      $("#bpfMsg").textContent = "Unpublished: the link now says the page is no longer available. Publish again to bring it back on the same link.";
      await showLive();
    } catch (err) { $("#bpfMsg").textContent = err.message || "The page could not be unpublished."; }
    finally { b.disabled = false; }
  };
  $("#bpfCopy").onclick = async () => {
    try { await navigator.clipboard.writeText($("#bpfLink").value); toast("Link copied."); }
    catch { $("#bpfLink").select(); toast("Select the link and copy it."); }
  };

  return {
    async load() {
      page = null; $("#bpfMsg").textContent = "";
      try { page = (await store.get(modelId())).page; } catch (err) { $("#bpfMsg").textContent = err.message || ""; }
      fill(page?.settings || {});
      await showLive();
      try { units = (await store.getUnits(modelId())).units || []; } catch { units = []; }
      setDirty(false); drawUnits();
    },
    get page() { return page; },
    get units() { return units; },
  };
}
