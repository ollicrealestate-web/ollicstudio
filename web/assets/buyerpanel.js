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
export function createBuyerPanel({ root, viewer, modelId, projectName, projectId = () => null, store, toast = () => {} }) {
  const field = (id, label, attrs = {}, hint = null) => el("label", { class: "bpf" }, el("span", {}, label), el("input", { id, ...attrs }), hint && el("small", { class: "hint" }, hint));
  root.replaceChildren(
    el("p", { class: "hint" }, "One link for buyers: your building in 3D, exactly as modelled, with its materials and light, in a simple setting. It opens on any phone without signing in."),
    el("div", { class: "bpf-grid" },
      field("bpfName", "Project name", { maxlength: "80", required: true, autocomplete: "off" }),
      field("bpfTag", "One line about it", { maxlength: "140", placeholder: "Two- and one-bedroom flats in Katampe Extension" }),
      field("bpfAddress", "Address", { maxlength: "160", placeholder: "Plot 2681, Katampe" }),
      field("bpfCity", "City", { maxlength: "60", placeholder: "Abuja" }),
      field("bpfBrand", "Developer's name (shown on the page)", { maxlength: "60" }),
      field("bpfPartner", "Partner or agent (optional: shown as \"with ...\")", { maxlength: "60" }),
      el("label", { class: "bpf" }, el("span", {}, "Brand colour"), el("input", { id: "bpfColour", type: "color", value: "#d42127" })),
      field("bpfWa", "WhatsApp number", { maxlength: "24", inputmode: "tel", placeholder: "0815 999 8141" }),
      field("bpfPhone", "Phone number", { maxlength: "24", inputmode: "tel" }),
      field("bpfEmail", "Email", { maxlength: "254", type: "email" }),
      el("label", { class: "bpf" }, el("span", {}, "Setting round the building"),
        el("select", { id: "bpfSetting" }, ...Object.entries(SETTINGS).map(([k, n]) => el("option", { value: k }, n))))),
    el("fieldset", { class: "bpf-gallery" }, el("legend", {}, "Logo and gallery"),
      el("div", { class: "bpg-logo" },
        el("img", { id: "bpfLogoImg", alt: "The logo shown on the page", hidden: true }),
        el("label", { class: "btn" }, "Choose a logo", el("input", { type: "file", id: "bpfLogo", accept: "image/png,image/jpeg,image/webp", class: "visually-hidden" })),
        el("button", { type: "button", class: "btn", id: "bpfLogoOff", hidden: true }, "Remove the logo"),
        el("small", { class: "hint" }, "PNG, JPEG or WebP. Shown at the top of the page and while it opens.")),
      el("p", { class: "hint" }, "Pictures and films of this project to show in the page's gallery (tick them; they show in this order), and saved camera views buyers can jump to."),
      el("div", { class: "bpg-list", id: "bpgList" }),
      el("div", { class: "bpg-views", id: "bpvList" })),
    el("p", { class: "hint" }, "The materials (your own too), light and front are taken from the 3D view as it is now. Change them there first, then publish or update."),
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
      el("div", { class: "bpu-wrap" }, el("table", { class: "bpu-table", id: "bpuTable" }))),
    el("fieldset", { class: "bpf-leads", id: "bplBox", hidden: true }, el("legend", {}, "Buyers' requests and numbers ", el("span", { class: "bpl-new", id: "bplNew" })),
      el("p", { class: "hint" }, "Inspections booked on the page arrive here (only you can see them). The numbers count what buyers did on the page in the last 30 days; nothing about who they are is kept."),
      el("div", { class: "bpl-tiles", id: "bplTiles" }),
      el("div", { class: "bpl-chart", id: "bplChart" }),
      el("div", { class: "row" },
        el("button", { type: "button", class: "btn", id: "bplRefresh" }, "Refresh"),
        el("button", { type: "button", class: "btn", id: "bplCsv" }, "Download as a spreadsheet"),
        el("span", { class: "hint", id: "bplMsg", role: "status" })),
      el("div", { class: "bpu-wrap" }, el("table", { class: "bpu-table bpl-table", id: "bplTable" }))));
  const $ = s => root.querySelector(s);
  let page = null;

  const contactDefaults = { whatsapp: "08159998141", phone: "", email: "ollicrealestate@gmail.com" };
  function fill(s = {}) {
    $("#bpfName").value = s.name || projectName() || "";
    $("#bpfTag").value = s.tagline || ""; $("#bpfAddress").value = s.address || ""; $("#bpfCity").value = s.city || "";
    $("#bpfBrand").value = s.brand?.name || "OLLIC"; $("#bpfColour").value = s.brand?.colour || "#d42127"; $("#bpfPartner").value = s.brand?.partner || "";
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
      brand: { name: v("#bpfBrand") || "OLLIC", colour: $("#bpfColour").value, partner: v("#bpfPartner") || null },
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
      page = (await store.publish(modelId(), { settings: s, scene: scene(), ...galleryBody() })).page;
      logoNew = null; logoOff = false;
      $("#bpfMsg").textContent = ["Published. Anyone with the link can open it.", ...(page.notes || [])].join(" ");
      await showLive(); await loadLeads();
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
  // ---------------------------------------------------------------- logo and gallery
  let logoNew = null, logoOff = false, outputs = [], savedViews = [];
  /** A logo as the page shows it: redrawn at most 512 px as a PNG (the server checks and redraws it again). */
  function readLogo(file) {
    return new Promise((res, rej) => {
      if (!/^image\/(png|jpeg|webp)$/.test(file.type)) { rej(new Error("The logo must be a PNG, JPEG or WebP picture.")); return; }
      if (file.size > 8 * 1024 * 1024) { rej(new Error("The logo picture is larger than 8 MB.")); return; }
      const img = new Image(), url = URL.createObjectURL(file);
      img.onload = () => {
        const k = Math.min(1, 512 / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement("canvas");
        c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
        res(c.toDataURL("image/png"));
      };
      img.onerror = () => { URL.revokeObjectURL(url); rej(new Error("The logo picture could not be read.")); };
      img.src = url;
    });
  }
  function showLogo(src) { $("#bpfLogoImg").hidden = !src; if (src) $("#bpfLogoImg").src = src; else $("#bpfLogoImg").removeAttribute("src"); $("#bpfLogoOff").hidden = !src; }
  $("#bpfLogo").onchange = async e => {
    const f = e.target.files?.[0]; e.target.value = "";
    if (!f) return;
    try { logoNew = await readLogo(f); logoOff = false; showLogo(logoNew); $("#bpfMsg").textContent = "The new logo shows when you publish or update the page."; }
    catch (err) { $("#bpfMsg").textContent = err.message; }
  };
  $("#bpfLogoOff").onclick = () => { logoNew = null; logoOff = true; showLogo(null); $("#bpfMsg").textContent = "The logo is removed when you update the page."; };
  async function loadGallery() {
    const picked = page?.gallery || [], pid = projectId();
    outputs = [];
    try {
      const [o, v] = await Promise.all([pid && store.outputs ? store.outputs(pid) : { images: [] }, pid && store.videos ? store.videos(pid) : []]);
      outputs = [...(o.images || []).filter(x => x.url).map(x => ({ kind: "render", id: x.id, url: x.url, name: x.label || "Render" })),
        ...(v || []).filter(x => x.url).map(x => ({ kind: "film", id: x.id, url: x.url, name: x.title || "Film" }))];
    } catch { outputs = []; }
    // the ones already on the page first, in their order
    const at = x => { const i = picked.findIndex(p => p.kind === x.kind && p.id === x.id); return i < 0 ? 1e6 : i; };
    outputs.sort((a, b) => at(a) - at(b));
    $("#bpgList").replaceChildren(...(outputs.length ? outputs.map(x => el("label", { class: "bpg-item", "data-kind": x.kind, "data-id": x.id },
      el("input", { type: "checkbox", checked: at(x) < 1e6 }),
      x.kind === "film" ? el("video", { src: x.url, muted: true, preload: "metadata", playsinline: true }) : el("img", { src: x.url, alt: "", loading: "lazy" }),
      el("span", {}, `${x.kind === "film" ? "Film: " : ""}${x.name}`))) : [el("p", { class: "hint" }, "No renders or films of this project yet: make some in Render or Walkthrough, then come back.")]));
    try { savedViews = (store.cameras ? (await store.cameras(modelId())).views : []) || []; } catch { savedViews = []; }
    const onPage = new Set((page?.views || []).map(x => x.name));
    $("#bpvList").replaceChildren(...(savedViews.length ? [el("span", { class: "hint" }, "Views:"), ...savedViews.map((x, i) => el("label", { class: "bpf-inline", "data-view": String(i) },
      el("input", { type: "checkbox", checked: onPage.has(x.name) }), " ", x.name))] : [el("span", { class: "hint" }, "No saved camera views yet (save them in Camera settings).")]));
    showLogo(page?.logo_url || null);
  }
  function galleryBody() {
    const gallery = [...$("#bpgList").querySelectorAll(".bpg-item")].filter(l => l.querySelector("input").checked).map(l => ({ kind: l.dataset.kind, id: l.dataset.id }));
    const views = [...$("#bpvList").querySelectorAll("[data-view]")].filter(l => l.querySelector("input").checked).map(l => savedViews[+l.dataset.view])
      .filter(x => x?.pose).map(x => ({ name: x.name.slice(0, 80), pose: { position: x.pose.position, target: x.pose.target, fov: Math.min(119, Math.max(6, x.pose.fov || 45)) } }));
    return { gallery, views, logo: logoNew, remove_logo: logoOff && !logoNew };
  }

  // ---------------------------------------------------------------- buyers' requests and the page's numbers
  const LEAD_STATUS = { new: "New", contacted: "Contacted", visited: "Visited", closed: "Closed" };
  let leads = [];
  const TILES = [["view", "Opened"], ["enter", "Walked in"], ["unit", "Units looked at"], ["whatsapp", "WhatsApp"], ["call", "Calls"], ["lead", "Inspections booked"]];
  async function loadLeads() {
    $("#bplBox").hidden = !page;
    if (!page || !store.leads) return;
    $("#bplMsg").textContent = "";
    try {
      const [l, n] = await Promise.all([store.leads(modelId()), store.numbers(modelId())]);
      leads = l.leads || [];
      drawLeads(); drawNumbers(n);
    } catch (err) { $("#bplMsg").textContent = err.message || "The requests could not be loaded."; }
  }
  function drawNumbers(n) {
    $("#bplTiles").replaceChildren(...TILES.map(([k, label]) => el("div", { class: "bpl-tile", "data-k": k }, el("b", {}, String(n.totals?.[k] ?? 0)), el("span", {}, label))));
    const days = n.days || [], top = Math.max(1, ...days.map(d => d.view)), W = 300, H = 56, bw = W / Math.max(1, days.length);
    const NS = "http://www.w3.org/2000/svg", svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", `0 0 ${W} ${H + 14}`); svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", `Page opened per day, last ${days.length} days: ${days.reduce((s, d) => s + d.view, 0)} in all`);
    days.forEach((d, i) => {
      const h = d.view ? Math.max(2, (d.view / top) * H) : 0, r = document.createElementNS(NS, "rect");
      r.setAttribute("x", (i * bw + 1).toFixed(1)); r.setAttribute("y", (H - h).toFixed(1)); r.setAttribute("width", Math.max(1, bw - 2).toFixed(1)); r.setAttribute("height", h.toFixed(1));
      r.setAttribute("rx", "1.5"); r.setAttribute("class", "bpl-bar");
      const t = document.createElementNS(NS, "title"); t.textContent = `${d.day}: opened ${d.view}`; r.append(t);
      svg.append(r);
    });
    for (const [i, anchor] of [[0, "start"], [days.length - 1, "end"]]) if (days[i]) {
      const t = document.createElementNS(NS, "text"); t.setAttribute("x", i ? W : 0); t.setAttribute("y", H + 12); t.setAttribute("text-anchor", anchor); t.setAttribute("class", "bpl-axis");
      t.textContent = new Date(days[i].day + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" }); svg.append(t);
    }
    $("#bplChart").replaceChildren(el("span", { class: "hint" }, "Opened per day"), svg);
  }
  function drawLeads() {
    const fresh = leads.filter(x => x.status === "new").length;
    $("#bplNew").textContent = fresh ? `${fresh} new` : "";
    const t = $("#bplTable");
    if (!leads.length) { t.replaceChildren(el("caption", { class: "hint" }, "No requests yet. Share the link or the QR code to bring buyers to the page.")); $("#bplCsv").disabled = true; return; }
    $("#bplCsv").disabled = false;
    const when = s => new Date(s).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    t.replaceChildren(el("thead", {}, el("tr", {}, ...["Received", "Name", "Reach them", "Unit", "Day to visit", "Message", "Status"].map(h => el("th", { scope: "col" }, h)))),
      el("tbody", {}, ...leads.map(x => {
        const sel = el("select", { "aria-label": `${x.name}: status` }, ...Object.entries(LEAD_STATUS).map(([k, n]) => el("option", { value: k, selected: k === x.status }, n)));
        sel.onchange = async () => {
          sel.disabled = true;
          try { const r = await store.setLeadStatus(modelId(), x.id, sel.value); Object.assign(x, r.lead); drawLeads(); }
          catch (err) { sel.value = x.status; $("#bplMsg").textContent = err.message || "The status could not be changed."; }
          finally { sel.disabled = false; }
        };
        const wa = x.phone ? x.phone.replace(/\D/g, "").replace(/^0(\d{10})$/, "234$1") : "";
        return el("tr", { "data-lead": x.id, class: x.status === "new" ? "is-new" : null },
          el("td", {}, when(x.created_at)), el("td", {}, x.name),
          el("td", { class: "bpl-reach" }, x.phone ? el("a", { href: `tel:${x.phone.replace(/[^\d+]/g, "")}` }, x.phone) : null,
            wa ? el("a", { href: `https://wa.me/${wa}`, target: "_blank", rel: "noopener" }, "WhatsApp") : null, x.email ? el("a", { href: `mailto:${x.email}` }, x.email) : null),
          el("td", {}, x.unit_name || "—"), el("td", {}, x.visit_date ? new Date(x.visit_date + "T12:00:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }) : "—"),
          el("td", { class: "bpl-message" }, x.message || ""), el("td", {}, sel));
      })));
  }
  $("#bplRefresh").onclick = () => loadLeads();
  $("#bplCsv").onclick = async () => {
    try {
      const text = await store.leadsCsv(modelId());
      const a = el("a", { href: URL.createObjectURL(new Blob([text], { type: "text/csv" })), download: `${(page?.settings?.name || "buyer-page").replace(/[^A-Za-z0-9-]+/g, "-")}-requests.csv` });
      document.body.append(a); a.click(); a.remove();
    } catch (err) { $("#bplMsg").textContent = err.message || "The file could not be made."; }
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
      logoNew = null; logoOff = false;
      await showLive();
      await loadGallery();
      try { units = (await store.getUnits(modelId())).units || []; } catch { units = []; }
      setDirty(false); drawUnits();
      await loadLeads();
    },
    get leads() { return leads; },
    get page() { return page; },
    get units() { return units; },
  };
}
