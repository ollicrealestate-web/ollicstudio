// Import a CAD drawing (DXF): read exactly, in millimetres, then either turned into walls, doors, windows and columns
// (one undo step) or placed under the plan to trace over. Either way the drawing itself goes under the plan as a
// locked reference picture at its true scale, so what was converted can be checked against it.
import * as LV from "./levels.js";
import { newId } from "./model.js";
import { makeWall, checkWall } from "./walls.js";
import { makeOpening, checkOpening } from "./openings.js";
import { makeText, makeDimension } from "./annotate.js";
import { ROLES, guessRoles } from "./linestowalls.js";
import { keepPicture } from "./importplan.js";
import { checkDimensions } from "./pdfvector.js";

const UNIT_LIST = [["mm", 1, "millimetres"], ["cm", 10, "centimetres"], ["m", 1000, "metres"], ["in", 25.4, "inches"], ["ft", 304.8, "feet"]];
const ROLE_NAMES = { walls: "Walls", doors: "Doors", windows: "Windows", columns: "Columns", dimensions: "Dimensions", text: "Room names and text",
  furniture: "Furniture and fittings", grid: "Grid lines", other: "Other (look at it)", ignore: "Leave out" };
const FAR = 1000000;   // a drawing more than 1 km from its origin is moved to the origin
const fmt = n => Math.round(n).toLocaleString("en-GB");

/** A worker that reads and converts the drawing; on the page itself if workers are not available. */
function startWorker() {
  try { return new Worker(new URL("./dxfworker.js", import.meta.url), { type: "module" }); }
  catch { return null; }
}
async function inPage() {   // the same messages, worked out on the page (slower; used only without workers)
  const [{ readDxf, scaleTo }, { linesToWalls }] = await Promise.all([import("./dxfread.js"), import("./linestowalls.js")]);
  let drawing = null;
  return {
    post(m, reply) {
      setTimeout(() => {
        try {
          if (m.op === "read" || m.op === "load") { drawing = m.op === "load" ? m.drawing : readDxf(m.text); const { segs, arcs, texts, dims, inserts, ...info } = drawing; reply({ op: "read", info: { ...info, preview: { segs: segs.slice(0, 20000).map(s => [s.a.x, s.a.y, s.b.x, s.b.y]), arcs: arcs.slice(0, 4000).map(a => [a.c.x, a.c.y, a.r, a.start, a.sweep]) } } }); }
          else {
            const d = scaleTo(drawing, m.toMm), R = m.region, keep = p => !R || (p.x >= R.x0 && p.x <= R.x1 && p.y >= R.y0 && p.y <= R.y1);
            reply({ op: "convert", result: m.trace ? null : linesToWalls(d, m), lines: { segs: d.segs.filter(s => keep(s.a) || keep(s.b)).map(s => [s.a.x, s.a.y, s.b.x, s.b.y]), arcs: d.arcs.filter(a => keep(a.c)).map(a => [a.c.x, a.c.y, a.r, a.start, a.sweep]), texts: d.texts.filter(t => keep(t.p)).map(t => [t.p.x, t.p.y, t.h, t.rot || 0, t.text]) } });
          }
        } catch (e) { reply({ op: "error", message: e.message }); }
      }, 0);
    },
    terminate() {},
  };
}
function ask(w, m, onProgress) {
  return new Promise((ok, bad) => {
    const reply = r => { if (r.op === "progress") onProgress?.(r.f); else if (r.op === "error") bad(new Error(r.message)); else ok(r); };
    if (w.post) w.post(m, reply);
    else { w.onmessage = e => reply(e.data); w.onerror = e => bad(new Error(e.message || "The drawing could not be read.")); w.postMessage(m); }
  });
}

/** The whole import, from a DXF file. Returns the reference picture's id, or null. */
export async function importDxf(app, ui, file) {
  return importDrawing(app, ui, { name: file.name.replace(/\.[A-Za-z0-9]{1,5}$/, "") || "Drawing", message: { op: "read", text: await file.text() } });
}

/** A CAD-made PDF page, already read into lines (pdfvector.js): the same steps, with a scale in place of units. */
export async function importPdfDrawing(app, ui, drawing, name, extra = {}) {
  return importDrawing(app, ui, { name, message: { op: "load", drawing }, pdf: { ...extra, drawing } });
}

async function importDrawing(app, ui, { name, message, pdf = null }) {
  const busy = progressDialog(app, ui, "Reading the drawing…");
  let w = startWorker() || await inPage();
  let info;
  try { info = (await ask(w, message, busy.set)).info; }
  catch (e) {
    if (!w.post) { w.terminate(); w = await inPage(); try { info = (await ask(w, message, busy.set)).info; } catch (e2) { e = e2; } }
    if (!info) { busy.close(); app.toast(`This drawing could not be read: ${e.message}`, true); return null; }
  }
  busy.close();
  if (!info.box) { w.terminate(); app.toast(pdf ? "There are no lines on this page." : "There is nothing drawn in this DXF file's model space.", true); return null; }
  if (pdf) info.pdf = pdf;
  const choice = await optionsDialog(app, ui, info, name);
  if (!choice) { w.terminate(); return null; }

  const busy2 = progressDialog(app, ui, choice.trace ? "Preparing the drawing…" : "Finding walls, doors and windows…");
  let out;
  try {
    out = await ask(w, { op: "convert", trace: choice.trace, toMm: choice.toMm, roles: choice.roles, region: choice.region,
      wallTypes: app.doc.wallTypes, doorTypes: app.doc.doorTypes, windowTypes: app.doc.windowTypes }, f => busy2.set(f));
  } catch (e) { busy2.close(); w.terminate(); app.toast(`The drawing could not be converted: ${e.message}`, true); return null; }
  w.terminate();
  busy2.close();
  return apply(app, ui, { name, info, choice, result: out.result, lines: out.lines });
}

/**
 * Puts a conversion's result into the document (inside a commit): new types, walls, curved walls, doors and windows,
 * round columns, room names. With `proposal`, every new element goes into the AI proposal, in groups for its list.
 */
export function putResult(doc, result, { levelId, M, report, height, proposal = false, file = null, dims = false }) {
  // the AI proposal's parts carry its tags; a CAD import's parts note only the file they came from (for the summary)
  const tag = group => (proposal ? { option: "ai-proposal", source: "ai", group } : file ? { source: { file } } : {});
  const G = { walls: "Walls read from the plan", doors: "Doors read from the plan", windows: "Windows read from the plan", columns: "Columns read from the plan", rooms: "Room names read from the plan" };
  // new types first
  const typeFor = new Map();
  for (const t of result.newTypes.walls) { const x = { id: newId("wt"), name: t.name, thickness: t.value, core: t.value, function: t.value >= 200 ? "exterior" : "interior", color: "#e8e4dc" }; doc.wallTypes.push(x); typeFor.set(t, x.id); report.made.types++; }
  for (const t of result.newTypes.doors) { const x = { id: newId("dt"), name: t.name, width: t.value, height: 2100, frame: 50, style: t.style || "single" }; doc.doorTypes.push(x); typeFor.set(t, x.id); report.made.types++; }
  for (const t of result.newTypes.windows) { const x = { id: newId("wn"), name: t.name, width: t.value, height: t.height || 1200, frame: 50, style: t.style || "casement", sill: (t.height || 1200) > 1800 ? 0 : 900 }; doc.windowTypes.push(x); typeFor.set(t, x.id); report.made.types++; }
  const tid = o => o.typeId || typeFor.get(o.newType);
  const wallIds = [];
  for (const w of result.walls) {
    const wall = Object.assign(makeWall(doc, { a: M(w.a), b: M(w.b), typeId: tid(w), baseLevelId: levelId, ...height, ...(w.column ? { structural: true, roomBounding: false } : {}) }), tag(w.column ? G.columns : G.walls));
    try { checkWall(doc, wall); doc.walls.push(wall); wallIds.push(wall.id); report.made.walls++; } catch { wallIds.push(null); report.skipped++; }
  }
  for (const c of result.curved) {
    const wall = Object.assign(makeWall(doc, { shape: "arc", c: M(c.c), r: c.r, start: c.start, sweep: c.sweep, typeId: tid(c), baseLevelId: levelId, ...height }), tag(G.walls));
    try { checkWall(doc, wall); doc.walls.push(wall); report.made.walls++; } catch { report.skipped++; }
  }
  for (const o of result.openings) {
    const host = wallIds[o.wall];
    if (!host) { report.skipped++; continue; }
    const op = makeOpening(doc, o.kind, tid(o), host, o.at, { flipFacing: o.flipFacing, flipHand: o.flipHand, ...tag(o.kind === "door" ? G.doors : G.windows) });
    try { checkOpening(doc, op); doc.openings.push(op); report.made[o.kind === "door" ? "doors" : "windows"]++; }
    catch (e) { report.skipped++; const w = doc.walls.find(x => x.id === host); report.issues.push({ kind: "opening", text: `A ${o.kind} could not be placed: ${e.message}`, at: { x: w.a.x + ((w.b.x - w.a.x) * o.at) / Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y), y: w.a.y + ((w.b.y - w.a.y) * o.at) / Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) } }); }
  }
  // round columns: a full circle of wall, as thick as its radius, so it is solid
  const colType = new Map();
  for (const c of result.columns) {
    let id = colType.get(c.d) || doc.wallTypes.find(t => t.column && t.thickness * 2 === c.d)?.id;
    if (!id) { const x = { id: newId("wt"), name: `Column ${c.d} mm round (imported)`, thickness: c.d / 2, core: c.d / 2, function: "interior", color: "#cfcac0", column: true }; doc.wallTypes.push(x); id = x.id; report.made.types++; }
    colType.set(c.d, id);
    const wall = Object.assign(makeWall(doc, { shape: "arc", c: M(c.c), r: c.d / 4, start: 0, sweep: 2 * Math.PI, typeId: id, baseLevelId: levelId, structural: true, roomBounding: false, ...height }), tag(G.columns));
    try { checkWall(doc, wall); doc.walls.push(wall); report.made.columns++; } catch { report.skipped++; }
  }
  for (const r of result.rooms.slice(0, 400)) { doc.texts.push(Object.assign(makeText(levelId, M(r.p), r.text), tag(G.rooms))); report.made.rooms++; }
  if (dims) for (const d of (result.dims || []).slice(0, 2000)) { doc.dimensions.push(makeDimension(levelId, M(d.a), M(d.b), d.offset)); report.made.dims = (report.made.dims || 0) + 1; }
}

/** A small "working" dialog with a bar. */
function progressDialog(app, ui, text) {
  let bar = null;
  ui.openDialog(`<h3>Import plan</h3><p>${ui.esc(text)}</p><div class="ip-bar"><i id="ipBar"></i></div>`, d => { bar = d.querySelector("#ipBar"); });
  return { set: f => { if (bar) bar.style.width = `${Math.round(Math.max(0, Math.min(1, f)) * 100)}%`; }, close: () => ui.closeDialog() };
}

/** Units, layers, the part to import, the level, and the route. */
function optionsDialog(app, ui, info, name) {
  const esc = ui.esc, lvs = LV.sorted(app.doc), full = app.doc.levels.length >= 10;
  const saved = app.prefs.dxfRoles || {}, guessed = guessRoles(info.layers);
  const roles = Object.fromEntries(info.layers.map(l => [l.name, saved[l.name] || guessed[l.name]]));
  const unsupported = Object.entries(info.unsupported || {}).filter(([, n]) => n > 0);
  return new Promise(resolve => {
    ui.openDialog(`<h3>Import ${esc(name)}</h3>
      <div class="ip-dxf">
        <div class="ip-dxfpic"><canvas id="ipPrev" width="360" height="240"></canvas><small id="ipRegionNote">The whole drawing is imported. Drag a box on the picture to import only part of it.</small><button class="btn" type="button" id="ipWhole" hidden>Whole drawing</button></div>
        <div>
          ${info.pdf ? `<label>Drawn at a scale of 1 : <input type="number" id="ipScale" min="1" max="5000" step="1" value="${info.pdf.scale || 100}"></label>
          <p class="hint">${info.pdf.scaleFrom === "sheet" ? `1:${info.pdf.scale} is written on the sheet.` : info.pdf.scaleFrom === "dimensions" ? `No scale is written on the sheet; its dimensions point to 1:${info.pdf.scale}.` : `<span class="ip-warn">No scale was found on the sheet. Type it, or choose "Trace over it instead" and set it from a length you know.</span>`} Paper: ${esc(info.pdf.paper || "")}.</p>`
          : `<label>The drawing is in <select id="ipUnits">${UNIT_LIST.map(([u, , n]) => `<option value="${u}"${u === info.units ? " selected" : ""}>${n}</option>`).join("")}</select></label>`}
          <p class="hint" id="ipSize"></p>
          ${info.unitsGuessed ? `<p class="hint ip-warn">The file does not say its units; this is a guess from its size. Check the size above.</p>` : ""}
          <label>Put it on <select id="ipLevel">${lvs.map(l => `<option value="${esc(l.id)}"${l.id === app.levelId ? " selected" : ""}>${esc(l.name)}</option>`).join("")}${full ? "" : `<option value="new">A new level above the top one</option>`}</select></label>
          <label id="ipNewRow" hidden>Height of the new level above the top one <input type="number" id="ipHeight" min="2000" max="10000" step="50" value="3000"> mm</label>
        </div>
      </div>
      <details class="ip-layers" open><summary>Layers (${info.layers.length}): what each one holds</summary>
        <div class="ip-laylist">${info.layers.slice(0, 300).map(l => `<label><span title="${esc(l.name)}">${esc(l.name)} <small>${fmt(l.count)}</small></span><select data-layer="${esc(l.name)}">${ROLES.map(r => `<option value="${r}"${r === roles[l.name] ? " selected" : ""}>${ROLE_NAMES[r]}</option>`).join("")}</select></label>`).join("")}</div>
      </details>
      ${info.counts?.dims ? `<label class="ip-check"><input type="checkbox" id="ipDims"> Bring the drawing's ${fmt(info.counts.dims)} dimensions too</label>` : ""}
      ${unsupported.length ? `<p class="hint">Not used: ${unsupported.map(([k, n]) => `${fmt(n)} ${k.toLowerCase()}`).join(", ")}.</p>` : ""}
      <div class="actions"><button class="btn" type="button" id="ipCancel">Cancel</button><button class="btn" type="button" id="ipTrace">Trace over it instead</button><button class="btn primary" type="button" id="ipWalls">Import as walls</button></div>`, d => {
      const cv = d.querySelector("#ipPrev"), g = cv.getContext("2d"), B = info.box;
      const span = Math.max(B.x1 - B.x0, B.y1 - B.y0) || 1, k = Math.min((cv.width - 16) / (B.x1 - B.x0 || 1), (cv.height - 16) / (B.y1 - B.y0 || 1));
      const ox = (cv.width - (B.x1 - B.x0) * k) / 2, oy = (cv.height - (B.y1 - B.y0) * k) / 2;
      const toPx = (x, y) => [ox + (x - B.x0) * k, cv.height - oy - (y - B.y0) * k];
      const toDw = (u, v) => ({ x: B.x0 + (u - ox) / k, y: B.y0 + (cv.height - oy - v) / k });
      let region = null, drag = null;
      const paint = () => {
        g.fillStyle = "#fff"; g.fillRect(0, 0, cv.width, cv.height); g.strokeStyle = "#222"; g.lineWidth = 1; g.beginPath();
        for (const [ax, ay, bx, by] of info.preview.segs) { const [u0, v0] = toPx(ax, ay), [u1, v1] = toPx(bx, by); g.moveTo(u0, v0); g.lineTo(u1, v1); }
        for (const [cx, cy, r, s, sw] of info.preview.arcs) { const [u, v] = toPx(cx, cy); g.moveTo(u + r * k * Math.cos(-s), v + r * k * Math.sin(-s)); g.arc(u, v, Math.max(0.3, r * k), -s, -(s + sw), sw > 0); }
        g.stroke();
        const R = drag || region;
        if (R) { const [u0, v0] = toPx(R.x0, R.y1), [u1, v1] = toPx(R.x1, R.y0); g.fillStyle = "rgba(240,140,40,.15)"; g.fillRect(u0, v0, u1 - u0, v1 - v0); g.strokeStyle = "#e07b22"; g.lineWidth = 2; g.strokeRect(u0, v0, u1 - u0, v1 - v0); }
      };
      const units = () => info.pdf ? ["paper", Math.max(1, +d.querySelector("#ipScale").value || 1)] : UNIT_LIST.find(u => u[0] === d.querySelector("#ipUnits").value);
      const size = () => {
        const R = region || B, f = units()[1], wm = ((R.x1 - R.x0) * f) / 1000, hm = ((R.y1 - R.y0) * f) / 1000;
        const odd = Math.max(wm, hm) < 3 || Math.max(wm, hm) > 500;
        d.querySelector("#ipSize").innerHTML = `${region ? "The part chosen" : "The drawing"} is ${wm.toLocaleString("en-GB", { maximumFractionDigits: 2 })} m by ${hm.toLocaleString("en-GB", { maximumFractionDigits: 2 })} m.${odd ? ` <b>That is an unusual size for a building: check the ${info.pdf ? "scale" : "units"}.</b>` : ""}`;
      };
      const at = e => { const r = cv.getBoundingClientRect(); return toDw(((e.clientX - r.left) * cv.width) / r.width, ((e.clientY - r.top) * cv.height) / r.height); };
      cv.onpointerdown = e => { cv.setPointerCapture(e.pointerId); const p = at(e); drag = { p, x0: p.x, y0: p.y, x1: p.x, y1: p.y }; };
      cv.onpointermove = e => { if (!drag) return; const q = at(e); Object.assign(drag, { x0: Math.min(drag.p.x, q.x), y0: Math.min(drag.p.y, q.y), x1: Math.max(drag.p.x, q.x), y1: Math.max(drag.p.y, q.y) }); paint(); };
      cv.onpointerup = () => {
        if (!drag) return;
        if ((drag.x1 - drag.x0) * k > 8 && (drag.y1 - drag.y0) * k > 8) { region = { x0: drag.x0, y0: drag.y0, x1: drag.x1, y1: drag.y1 }; d.querySelector("#ipWhole").hidden = false; d.querySelector("#ipRegionNote").textContent = "Only the part in the box is imported."; }
        drag = null; paint(); size();
      };
      d.querySelector("#ipWhole").onclick = () => { region = null; d.querySelector("#ipWhole").hidden = true; d.querySelector("#ipRegionNote").textContent = "The whole drawing is imported. Drag a box on the picture to import only part of it."; paint(); size(); };
      if (info.pdf) d.querySelector("#ipScale").oninput = size; else d.querySelector("#ipUnits").onchange = size;
      d.querySelector("#ipLevel").onchange = e => { d.querySelector("#ipNewRow").hidden = e.target.value !== "new"; };
      d.querySelector("#ipCancel").onclick = () => { ui.closeDialog(); resolve(null); };
      const go = trace => {
        const lv = d.querySelector("#ipLevel").value, h = +d.querySelector("#ipHeight").value;
        if (lv === "new" && !(h >= 2000 && h <= 10000)) { app.toast("Give the new level a height between 2,000 and 10,000 mm.", true); return; }
        if (info.pdf && !(+d.querySelector("#ipScale").value >= 1)) { app.toast("Type the drawing's scale, for example 100 for 1:100.", true); return; }
        for (const s of d.querySelectorAll("[data-layer]")) roles[s.dataset.layer] = s.value;
        if (!trace && !Object.values(roles).some(r => r !== "ignore")) { app.toast("Every layer is set to Leave out.", true); return; }
        app.prefs.dxfRoles = { ...(app.prefs.dxfRoles || {}), ...roles };
        const keys = Object.keys(app.prefs.dxfRoles); if (keys.length > 500) for (const k of keys.slice(0, keys.length - 500)) delete app.prefs.dxfRoles[k];
        app.savePrefs();
        const f = units()[1];
        ui.closeDialog();
        resolve({ trace, toMm: f, units: units()[0], roles, dims: !!d.querySelector("#ipDims")?.checked, levelId: lv, height: h, region: region && { x0: region.x0 * f, y0: region.y0 * f, x1: region.x1 * f, y1: region.y1 * f } });
      };
      d.querySelector("#ipTrace").onclick = () => go(true);
      d.querySelector("#ipWalls").onclick = () => go(false);
      paint(); size();
      void span;
    });
  });
}

/** Draws the drawing's lines (mm) on a white picture at a known scale: { blob, bmp, w, h, mmPerPx, box }. */
async function renderLines(lines) {
  const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }, grow = (x, y) => { if (x < box.x0) box.x0 = x; if (x > box.x1) box.x1 = x; if (y < box.y0) box.y0 = y; if (y > box.y1) box.y1 = y; };
  for (const [ax, ay, bx, by] of lines.segs) { grow(ax, ay); grow(bx, by); }
  for (const [cx, cy, r] of lines.arcs) { grow(cx - r, cy - r); grow(cx + r, cy + r); }
  if (!(box.x1 > box.x0) && !(box.y1 > box.y0)) return null;
  const pad = 200; box.x0 -= pad; box.y0 -= pad; box.x1 += pad; box.y1 += pad;
  const span = Math.max(box.x1 - box.x0, box.y1 - box.y0), mmPerPx = Math.max(5, span / 6000);
  const w = Math.max(1, Math.ceil((box.x1 - box.x0) / mmPerPx)), h = Math.max(1, Math.ceil((box.y1 - box.y0) / mmPerPx));
  const cv = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(w, h) : Object.assign(document.createElement("canvas"), { width: w, height: h });
  const g = cv.getContext("2d"), U = x => (x - box.x0) / mmPerPx, V = y => (box.y1 - y) / mmPerPx;
  g.fillStyle = "#fff"; g.fillRect(0, 0, w, h);
  g.strokeStyle = "#000"; g.lineWidth = 1.2; g.lineCap = "round"; g.beginPath();
  for (const [ax, ay, bx, by] of lines.segs) { g.moveTo(U(ax), V(ay)); g.lineTo(U(bx), V(by)); }
  for (const [cx, cy, r, s, sw] of lines.arcs) { g.moveTo(U(cx + r * Math.cos(s)), V(cy + r * Math.sin(s))); g.arc(U(cx), V(cy), Math.max(0.2, r / mmPerPx), -s, -(s + sw), sw > 0); }
  g.stroke();
  g.fillStyle = "#000"; g.textBaseline = "alphabetic";
  for (const [x, y, th, rot, text] of lines.texts.slice(0, 5000)) {
    const px = th / mmPerPx;
    if (px < 3) continue;
    g.save(); g.translate(U(x), V(y)); g.rotate(-rot); g.font = `${px}px Archivo, system-ui, sans-serif`; g.fillText(String(text).slice(0, 80), 0, 0); g.restore();
  }
  const blob = cv.convertToBlob ? await cv.convertToBlob({ type: "image/png" }) : await new Promise(ok => cv.toBlob(ok, "image/png"));
  return { blob, bmp: await createImageBitmap(cv), w, h, mmPerPx, box };
}

/** Puts the result into the sketch: one undo step. */
async function apply(app, ui, { name, info, choice, result, lines }) {
  const pic = await renderLines(lines);
  // far from the origin (site coordinates): moved so its lower-left corner is at the origin
  const src = choice.region || { x0: info.box.x0 * choice.toMm, y0: info.box.y0 * choice.toMm, x1: info.box.x1 * choice.toMm, y1: info.box.y1 * choice.toMm };
  const far = Math.max(Math.abs(src.x0), Math.abs(src.y0), Math.abs(src.x1), Math.abs(src.y1)) > FAR;
  const dx = far ? -src.x0 : 0, dy = far ? -src.y0 : 0, M = p => ({ x: Math.round((p.x + dx) * 1000) / 1000, y: Math.round((p.y + dy) * 1000) / 1000 });
  let kept = null;
  if (pic) kept = await keepPicture(app, pic, `${name}.png`);

  let levelId = choice.levelId;
  const report = { name, far, dx, dy, issues: [], made: { walls: 0, doors: 0, windows: 0, columns: 0, rooms: 0, types: 0 }, skipped: 0, stats: result?.stats };
  const ok = app.commit(choice.trace ? "Import drawing" : "Import drawing as walls", doc => {
    if (levelId === "new") levelId = LV.addLevelAbove(doc, choice.height).id;
    const L = LV.sorted(doc), li = L.findIndex(l => l.id === levelId), above = L[li + 1];
    const height = { topLevelId: above ? above.id : null, unconnectedHeight: doc.settings?.defaultStoreyMm || 3000 };
    if (pic) {
      doc.refImages = doc.refImages || [];
      doc.refImages.push({ id: kept.id, levelId, name: name.slice(0, 120), key: kept.key, file: kept.file, kind: "dxf", pxW: pic.w, pxH: pic.h, mmPerPx: pic.mmPerPx,
        x: (pic.box.x0 + pic.box.x1) / 2 + dx, y: (pic.box.y0 + pic.box.y1) / 2 + dy, rotationDeg: 0, opacity: choice.trace ? 0.55 : 0.35, visible: true, locked: true, paper: false, scaled: true });
    }
    if (choice.trace || !result) return true;
    putResult(doc, result, { levelId, M, report, height, file: name.slice(0, 120), dims: choice.dims });
    report.issues.push(...result.issues.map(i => ({ ...i, at: M(i.at) })));
    if (info.pdf) for (const o of checkDimensions(info.pdf.drawing, choice.toMm).off.slice(0, 50))
      report.issues.push({ kind: "dim", text: `The dimension "${o.text}" measures ${fmt(o.reads)} mm at 1:${choice.toMm}: more than 1% off. Check the scale.`, at: M({ x: o.at.x * choice.toMm, y: o.at.y * choice.toMm }) });
    return true;
  });
  if (!ok) return null;
  if (app.levelId !== levelId) app.setLevel?.(levelId);
  report.levelId = levelId;
  const fitBox = pic ? { x0: pic.box.x0 + dx, y0: pic.box.y0 + dy, x1: pic.box.x1 + dx, y1: pic.box.y1 + dy } : null;
  if (fitBox) app.plan.fit(fitBox);
  if (choice.trace) {
    app.setTool("wall");
    app.toast(`${name} is under the plan at its true scale${far ? " (moved to the origin)" : ""}. Draw over it; clicks snap to its lines.`);
    return kept?.id || null;
  }
  app.importReport = report;
  reportDialog(app, ui);
  return kept?.id || null;
}

/** What was made, and what to look at (each one zooms to its place). Opened again from Insert > Import Report. */
export function reportDialog(app, ui) {
  const r = app.importReport;
  if (!r) { app.toast("There is no import report yet. Import a DXF drawing first."); return; }
  const esc = ui.esc, m = r.made;
  const rows = (r.stats?.byThickness || []).slice(0, 8).map(t => `<tr><td>${fmt(t.thickness)} mm</td><td>${(t.length / 1000).toLocaleString("en-GB", { maximumFractionDigits: 1 })} m</td></tr>`).join("");
  ui.openDialog(`<h3>Imported: ${esc(r.name)}</h3>
    <p>${[[m.walls, "wall"], [m.doors, "door"], [m.windows, "window"], [m.columns, "column"], [m.rooms, "room name"], [m.dims, "dimension"]].filter(([n], i) => i < 3 || n).map(([n, w]) => `<b>${fmt(n)}</b> ${w}${n === 1 ? "" : "s"}`).join(", ")}.${m.types ? ` ${fmt(m.types)} new types were added (named "imported").` : ""}</p>
    ${rows ? `<table class="ip-table"><tr><th>Wall thickness</th><th>Length</th></tr>${rows}</table>` : ""}
    ${r.far ? `<p class="hint">The drawing was far from its origin, so it was moved: its lower-left corner is now at 0,0.</p>` : ""}
    <p class="hint">The drawing is under the plan, locked, so you can compare. Show, hide or fade it in Insert &gt; Pictures. One Undo takes the whole import away.</p>
    ${r.issues.length ? `<h4>To look at (${r.issues.length})</h4><div class="ip-issues">${r.issues.slice(0, 200).map((i, k) => `<button type="button" class="ip-issue" data-k="${k}">${esc(i.text)}</button>`).join("")}</div>` : `<p>Nothing needs looking at.</p>`}
    <div class="actions"><button class="btn primary" type="button" id="ipDone">Done</button></div>`, d => {
    d.querySelector("#ipDone").onclick = () => ui.closeDialog();
    for (const b of d.querySelectorAll(".ip-issue")) b.onclick = () => {
      const i = r.issues[+b.dataset.k];
      ui.closeDialog();
      if (app.levelId !== r.levelId) app.setLevel?.(r.levelId);
      r.focus = +b.dataset.k;
      app.plan.fit({ x0: i.at.x - 2500, y0: i.at.y - 2500, x1: i.at.x + 2500, y1: i.at.y + 2500 });
      app.redraw();
    };
  });
}

/** Marks the report's points on the plan (an orange ring; the one chosen last is filled). */
export function drawImportIssues(app, view) {
  const r = app.importReport;
  if (!r || view.print || app.levelId !== r.levelId || !r.issues.length) return;
  const ctx = view.ctx;
  ctx.save();
  r.issues.forEach((i, k) => {
    const p = view.toScreen(i.at);
    ctx.beginPath(); ctx.arc(p.x, p.y, k === r.focus ? 11 : 8, 0, Math.PI * 2);
    ctx.strokeStyle = "#f08c28"; ctx.lineWidth = 2; ctx.stroke();
    if (k === r.focus) { ctx.fillStyle = "rgba(240,140,40,.3)"; ctx.fill(); }
  });
  ctx.restore();
}
