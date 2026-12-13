// Auto-convert with Ollic AI, the steps on the page. The plan picture is already placed under the plan (Import plan).
//  1. Prepare: straighten (the lean found in its lines), raise the contrast, crop to the drawing (drag a box), and for
//     a photo taken at an angle, Fix perspective (drag four corners). The prepared picture replaces the placed one
//     (one undo step), at the same scale and place.
//  2. Scale: from a length the user knows (recommended; Set Scale, before anything is sent), or from the written
//     dimensions Ollic AI reads, shown with the evidence and confirmed before anything is drawn.
//  3. Ollic AI reads the picture (in tiles when it is large), from the server; its answer is checked there.
//  4. The reading is tidied with geometry (autoconvert.js) and goes into the AI proposal: one undo step; nothing joins
//     the model until accepted. The things to check, and Fit to the written dimensions, are in the Ollic AI panel.
// If Ollic AI cannot answer, nothing is added and the picture stays placed (and scaled) to trace over.
import { api } from "../api.js";
import * as LV from "./levels.js";
import { dominantAngle, darkBox, levels, homography, project, scaleFromDimensions, tidyReading, measureDimensions, fitFunction } from "./autoconvert.js";
import { pxToModel, scaleAbout } from "./refimage.js";
import { keepPicture } from "./importplan.js";
import { putResult } from "./importdxf.js";
import { OPTION } from "./options.js";

const AI_SIDE = 2000, ONE_TILE = 2600, WORK_SIDE = 4000, TILE = 1800, OVERLAP = 200;
const fmt = n => Math.round(n).toLocaleString("en-GB");
const usd = v => `$${(+v).toFixed(2)}`;

/** How the page talks to Ollic AI: the server, or a stand-in (tests set app.autoConvertTransport). */
function transport(app) {
  if (app.autoConvertTransport) return app.autoConvertTransport;
  const sid = app.store?.cloudId;
  return {
    available: () => !!(app.store?.signedIn && sid),
    estimate: tiles => api.convertEstimate(sid, tiles),
    read: body => api.convertPlan(sid, body),
  };
}

/** The panel's part: what Auto-convert added and what to check (kept beside Complete my design's part). */
export function initAutoConvert(app, ui) {
  const prevHtml = app.aiPanel.extraHtml, prevWire = app.aiPanel.wire;
  app.aiPanel.extraHtml = () => convertHtml(app, ui) + (prevHtml?.() || "");
  app.aiPanel.wire = box => { wireConvert(app, ui, box); prevWire?.(box); };
}

// ------------------------------------------------------------------ pixels
function grayOf(canvas) {
  const g = canvas.getContext("2d", { willReadFrequently: true }), { width: w, height: h } = canvas, d = g.getImageData(0, 0, w, h).data, out = new Uint8Array(w * h);
  for (let i = 0, j = 0; j < out.length; i += 4, j++) out[j] = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000;
  return out;
}
function canvasOf(gray, w, h) {
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const g = c.getContext("2d"), im = g.createImageData(w, h);
  for (let j = 0, i = 0; j < gray.length; j++, i += 4) { im.data[i] = im.data[i + 1] = im.data[i + 2] = gray[j]; im.data[i + 3] = 255; }
  g.putImageData(im, 0, 0);
  return c;
}
function scaled(canvas, k) {
  if (k >= 0.999) return canvas;
  const c = document.createElement("canvas"); c.width = Math.max(1, Math.round(canvas.width * k)); c.height = Math.max(1, Math.round(canvas.height * k));
  const g = c.getContext("2d"); g.imageSmoothingQuality = "high"; g.drawImage(canvas, 0, 0, c.width, c.height);
  return c;
}
const dataUrlOf = async canvas => {
  let url = canvas.toDataURL("image/png");
  if (url.length > 6e6) url = canvas.toDataURL("image/jpeg", 0.9);
  return url;
};

/** The picture turned by -lean (degrees) about its middle, on a white canvas big enough to hold it. */
function turned(bmp, w, h, lean) {
  const a = (-lean * Math.PI) / 180, c = Math.abs(Math.cos(a)), s = Math.abs(Math.sin(a));
  const W = Math.ceil(w * c + h * s), H = Math.ceil(w * s + h * c);
  const cv = document.createElement("canvas"); cv.width = W; cv.height = H;
  const g = cv.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, W, H);
  g.translate(W / 2, H / 2); g.rotate(a); g.drawImage(bmp, -w / 2, -h / 2, w, h);
  // turned-frame pixel -> original pixel
  const back = (u, v) => { const x = u - W / 2, y = v - H / 2, ca = Math.cos(-a), sa = Math.sin(-a); return { x: w / 2 + ca * x - sa * y, y: h / 2 + sa * x + ca * y }; };
  return { canvas: cv, W, H, back };
}

// ------------------------------------------------------------------ the dialog
/** Starts Auto-convert for a placed picture. */
export async function startAutoConvert(app, ui, picId) {
  const r = app.doc.refImages.find(x => x.id === picId);
  if (!r) return;
  const bmp = app.pictures.bitmap(r);
  if (!bmp) { app.toast("The picture is still opening. Try again in a moment.", true); return; }
  const t = transport(app);
  if (!t.available()) {
    ui.openDialog(`<h3>Auto-convert with Ollic AI</h3><p>Sign in and save this sketch to your account to use Auto-convert.</p><p class="hint">The plan stays placed under your drawing: set its scale and trace over it.</p>
      <div class="actions"><button class="btn primary" type="button" id="acOk">OK</button></div>`, d => { d.querySelector("#acOk").onclick = () => { ui.closeDialog(); app.setTool("pictureScale"); }; });
    return;
  }
  // what the picture needs, found from its pixels (on a copy at most 1,600 px across, for speed)
  const small = Object.assign(document.createElement("canvas"), { width: r.pxW, height: r.pxH });
  small.getContext("2d").drawImage(bmp, 0, 0);
  const k0 = Math.min(1, 1600 / Math.max(r.pxW, r.pxH)), probe = scaled(small, k0), pg = grayOf(probe);
  const lean = dominantAngle(pg, probe.width, probe.height);
  const S = { lean: Math.abs(lean) >= 0.05 ? lean : 0, straighten: Math.abs(lean) >= 0.05, contrast: true, warp: false, mode: r.scaled ? "set" : "known", crop: null, corners: null };
  const view = () => turned(bmp, r.pxW, r.pxH, S.straighten ? S.lean : 0);
  let T = view();
  const autoCrop = () => { const c = scaled(T.canvas, Math.min(1, 1600 / Math.max(T.W, T.H))), k = c.width / T.W, b = darkBox(grayOf(c), c.width, c.height); return { x0: b.x0 / k, y0: b.y0 / k, x1: b.x1 / k, y1: b.y1 / k }; };
  S.crop = autoCrop();
  let est = null;
  try { est = await t.estimate(1); } catch (e) { est = { error: e.message }; }

  ui.openDialog(`<h3>Auto-convert with Ollic AI</h3>
    <p class="hint">A quick start you check: Ollic AI reads the walls, doors and windows; they come in as a proposal on top of the picture, to accept or discard.</p>
    <div class="ip-dxf">
      <div class="ip-dxfpic"><canvas id="acPrev" width="380" height="280"></canvas><small id="acNote">Drag a box round the drawing to crop it.</small></div>
      <div>
        <label class="ip-check"><input type="checkbox" id="acStraight"${S.straighten ? " checked" : ""}${S.lean ? "" : " disabled"}> Straighten${S.lean ? ` (its lines lean ${Math.abs(S.lean).toFixed(1)}°)` : " (it is already square)"}</label>
        <label class="ip-check"><input type="checkbox" id="acContrast" checked> Raise the contrast</label>
        <label class="ip-check"><input type="checkbox" id="acWarp"> Fix perspective (a photo taken at an angle)</label>
        <p class="hint ip-warn" id="acWarpNote" hidden>Drag the four corners onto the drawing's corners. A photo or a hand sketch needs more checking afterwards.</p>
        <fieldset class="ip-scale"><legend>Scale</legend>
          ${r.scaled && !S.warp ? `<p class="hint" id="acSetNote">Set already (1 pixel = ${(r.mmPerPx).toFixed(2)} mm).</p>` : ""}
          <label><input type="radio" name="acMode" value="known"${S.mode !== "set" ? " checked" : ""}> From a length I know (recommended)</label>
          <label><input type="radio" name="acMode" value="dims"> From the written dimensions Ollic AI reads (you confirm it)</label>
          ${r.scaled ? `<label><input type="radio" name="acMode" value="set" checked> Keep the scale already set</label>` : ""}
        </fieldset>
        <p class="hint" id="acCost">${est?.error ? `The cost could not be worked out: ${ui.esc(est.error)}` : est ? `About ${usd(est.low_usd)} to ${usd(est.high_usd)} for this plan.${est.left_today != null ? ` ${est.left_today} of ${est.daily_limit} left today.` : ""}` : ""}</p>
      </div>
    </div>
    <div class="actions"><button class="btn" type="button" id="acCancel">Cancel</button><button class="btn primary" type="button" id="acGo">Convert</button></div>`, d => {
    const cv = d.querySelector("#acPrev"), g = cv.getContext("2d");
    let k = 1, ox = 0, oy = 0, drag = null, handle = -1;
    const fit = () => { k = Math.min(cv.width / T.W, cv.height / T.H); ox = (cv.width - T.W * k) / 2; oy = (cv.height - T.H * k) / 2; };
    const toC = p => ({ x: ox + p.x * k, y: oy + p.y * k }), toT = (u, v) => ({ x: (u - ox) / k, y: (v - oy) / k });
    const paint = () => {
      fit();
      g.fillStyle = "#fff"; g.fillRect(0, 0, cv.width, cv.height);
      if (S.contrast) g.filter = "contrast(1.6) grayscale(1)";
      g.drawImage(T.canvas, ox, oy, T.W * k, T.H * k); g.filter = "none";
      g.strokeStyle = "#e07b22"; g.lineWidth = 2; g.fillStyle = "rgba(240,140,40,.12)";
      if (S.warp) {
        g.beginPath(); S.corners.forEach((p, i) => { const q = toC(p); i ? g.lineTo(q.x, q.y) : g.moveTo(q.x, q.y); }); g.closePath(); g.fill(); g.stroke();
        for (const p of S.corners) { const q = toC(p); g.beginPath(); g.arc(q.x, q.y, 7, 0, Math.PI * 2); g.fillStyle = "#e07b22"; g.fill(); }
      } else { const a = toC({ x: S.crop.x0, y: S.crop.y0 }), b = toC({ x: S.crop.x1, y: S.crop.y1 }); g.fillRect(a.x, a.y, b.x - a.x, b.y - a.y); g.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y); }
    };
    const at = e => { const b = cv.getBoundingClientRect(); return { u: ((e.clientX - b.left) * cv.width) / b.width, v: ((e.clientY - b.top) * cv.height) / b.height }; };
    cv.style.touchAction = "none";
    cv.onpointerdown = e => {
      cv.setPointerCapture(e.pointerId);
      const { u, v } = at(e);
      if (S.warp) { handle = S.corners.findIndex(p => { const q = toC(p); return Math.hypot(q.x - u, q.y - v) < 16; }); return; }
      drag = toT(u, v);
    };
    cv.onpointermove = e => {
      const { u, v } = at(e), p = toT(u, v);
      if (S.warp && handle >= 0) { S.corners[handle] = { x: Math.max(0, Math.min(T.W, p.x)), y: Math.max(0, Math.min(T.H, p.y)) }; paint(); return; }
      if (!drag) return;
      if (Math.abs(p.x - drag.x) * k > 6 && Math.abs(p.y - drag.y) * k > 6) { S.crop = { x0: Math.max(0, Math.min(drag.x, p.x)), y0: Math.max(0, Math.min(drag.y, p.y)), x1: Math.min(T.W, Math.max(drag.x, p.x)), y1: Math.min(T.H, Math.max(drag.y, p.y)) }; paint(); }
    };
    cv.onpointerup = () => { drag = null; handle = -1; };
    d.querySelector("#acStraight").onchange = e => { S.straighten = e.target.checked; T = view(); S.crop = autoCrop(); S.corners = null; if (S.warp) S.corners = cornersOf(S.crop); paint(); };
    d.querySelector("#acContrast").onchange = e => { S.contrast = e.target.checked; paint(); };
    const cornersOf = c => [{ x: c.x0, y: c.y0 }, { x: c.x1, y: c.y0 }, { x: c.x1, y: c.y1 }, { x: c.x0, y: c.y1 }];
    d.querySelector("#acWarp").onchange = e => {
      S.warp = e.target.checked; if (S.warp) S.corners = cornersOf(S.crop);
      d.querySelector("#acWarpNote").hidden = !S.warp;
      d.querySelector("#acNote").textContent = S.warp ? "Drag the four corners onto the drawing's corners." : "Drag a box round the drawing to crop it.";
      // a fixed perspective changes the scale: it is set again
      const set = d.querySelector('input[value="set"]'); if (set) { set.disabled = S.warp; if (S.warp && set.checked) d.querySelector('input[value="known"]').checked = true; }
      paint();
    };
    d.querySelector("#acCancel").onclick = () => ui.closeDialog();
    d.querySelector("#acGo").onclick = async () => {
      S.mode = d.querySelector("input[name=acMode]:checked").value;
      ui.closeDialog();
      try { await run(app, ui, r.id, S, T); } catch (e) { failed(app, ui, e); }
    };
    paint();
  });
}

function failed(app, ui, e) {
  ui.closeDialog?.();
  const msg = e?.message || "Ollic AI could not read the plan.";
  ui.openDialog(`<h3>Auto-convert</h3><p>${ui.esc(msg)}</p>${/Nothing was added/.test(msg) ? "" : `<p class="hint">Nothing was added. The picture stays placed${app.doc.refImages.some(r => r.scaled) ? " and scaled" : ""}: trace over it with the Wall tool, or try again.</p>`}
    <div class="actions"><button class="btn primary" type="button" id="acOk">OK</button></div>`, d => { d.querySelector("#acOk").onclick = () => ui.closeDialog(); });
}

/** Busy dialog with a line of text that can change. */
function busy(ui, text) {
  let el = null;
  ui.openDialog(`<h3>Auto-convert</h3><p id="acBusy">${ui.esc(text)}</p><div class="ip-bar"><i id="acBar" style="width:15%"></i></div>`, d => { el = d; });
  return { say: (t, f) => { if (!el) return; el.querySelector("#acBusy").textContent = t; if (f != null) el.querySelector("#acBar").style.width = `${Math.round(f * 100)}%`; }, close: () => ui.closeDialog() };
}

// ------------------------------------------------------------------ the steps
async function run(app, ui, picId, S, T) {
  const b = busy(ui, "Preparing the picture…");
  // 1. the prepared picture: straightened, contrast raised, cropped or put square
  let gray = grayOf(T.canvas);
  if (S.contrast) { const lut = levels(gray); for (let i = 0; i < gray.length; i++) gray[i] = lut[gray[i]]; }
  let P, Pw, Ph, toOrigT;   // the prepared picture and its pixel -> turned-frame pixel
  if (S.warp) {
    const c = S.corners, wTop = Math.hypot(c[1].x - c[0].x, c[1].y - c[0].y), wBot = Math.hypot(c[2].x - c[3].x, c[2].y - c[3].y), hL = Math.hypot(c[3].x - c[0].x, c[3].y - c[0].y), hR = Math.hypot(c[2].x - c[1].x, c[2].y - c[1].y);
    Pw = Math.max(16, Math.round(Math.min(6000, (wTop + wBot) / 2))); Ph = Math.max(16, Math.round(Math.min(6000, (hL + hR) / 2)));
    const Hinv = homography([{ x: 0, y: 0 }, { x: Pw, y: 0 }, { x: Pw, y: Ph }, { x: 0, y: Ph }], c);
    if (!Hinv) throw new Error("Those four corners do not make a shape that can be put square. Drag them onto the drawing's corners.");
    P = new Uint8Array(Pw * Ph);
    for (let y = 0; y < Ph; y++) for (let x = 0; x < Pw; x++) {
      const q = project(Hinv, { x: x + 0.5, y: y + 0.5 }), xi = Math.floor(q.x), yi = Math.floor(q.y);
      if (xi < 0 || yi < 0 || xi + 1 >= T.W || yi + 1 >= T.H) { P[y * Pw + x] = 255; continue; }
      const fx = q.x - xi, fy = q.y - yi, i = yi * T.W + xi;
      P[y * Pw + x] = (gray[i] * (1 - fx) + gray[i + 1] * fx) * (1 - fy) + (gray[i + T.W] * (1 - fx) + gray[i + T.W + 1] * fx) * fy;
    }
    toOrigT = (u, v) => project(Hinv, { x: u, y: v });
  } else {
    const x0 = Math.floor(S.crop.x0), y0 = Math.floor(S.crop.y0);
    Pw = Math.max(16, Math.ceil(S.crop.x1) - x0); Ph = Math.max(16, Math.ceil(S.crop.y1) - y0);
    P = new Uint8Array(Pw * Ph);
    for (let y = 0; y < Ph; y++) P.set(gray.subarray((y0 + y) * T.W + x0, (y0 + y) * T.W + x0 + Pw), y * Pw);
    toOrigT = (u, v) => ({ x: u + x0, y: v + y0 });
  }
  gray = null;
  const Pc = canvasOf(P, Pw, Ph), blob = await new Promise(ok => Pc.toBlob(ok, "image/png"));
  // where the prepared picture goes: same place and scale; turned square to the plan
  const r0 = app.doc.refImages.find(x => x.id === picId), origOf = (u, v) => { const q = toOrigT(u, v); return T.back(q.x, q.y); };
  const M0 = (u, v) => { const q = origOf(u, v); return pxToModel(r0, q.x, q.y); };
  const c0 = M0(Pw / 2, Ph / 2), e0 = M0(0, Ph / 2), e1 = M0(Pw, Ph / 2);
  const mmPerPx = Math.hypot(e1.x - e0.x, e1.y - e0.y) / Pw, v0 = M0(Pw / 2, 0), v1 = M0(Pw / 2, Ph), mmPerPxV = Math.hypot(v1.x - v0.x, v1.y - v0.y) / Ph;
  const kept = await keepPicture(app, { blob, bmp: await createImageBitmap(Pc), w: Pw, h: Ph }, `${(r0.name || "plan").replace(/[^\w-]+/g, "-").slice(0, 60)}-prepared.png`);
  const keepScale = !S.warp && r0.scaled;
  app.commit("Prepare plan picture", doc => {
    const r = doc.refImages.find(x => x.id === picId);
    if (Math.abs(mmPerPxV - mmPerPx) / mmPerPx > 1e-3) r.mmPerPxY = mmPerPxV; else delete r.mmPerPxY;   // a width and length typed apart stay so
    Object.assign(r, { key: kept.key, file: kept.file, pxW: Pw, pxH: Ph, mmPerPx, x: c0.x, y: c0.y, rotationDeg: Math.round((r.rotationDeg || 0) / 90) * 90, scaled: keepScale, prepared: { lean: S.straighten ? S.lean : 0, warp: S.warp } });
  });

  // the work frame (at most 4,000 px) and the pictures Ollic AI reads (at most 2,000 px; tiles above 2,600)
  const big = Math.max(Pw, Ph) > ONE_TILE, kw = big ? Math.min(1, WORK_SIDE / Math.max(Pw, Ph)) : Math.min(1, AI_SIDE / Math.max(Pw, Ph));
  const work = scaled(Pc, kw), Ww = work.width, Wh = work.height, wgray = grayOf(work);
  const tiles = [];
  if (!big) tiles.push({ x: 0, y: 0, w: Ww, h: Wh, k: 1 });
  else {
    const nx = Math.min(3, Math.ceil((Ww - OVERLAP) / (TILE - OVERLAP))), ny = Math.min(3, Math.ceil((Wh - OVERLAP) / (TILE - OVERLAP)));
    const tw = Math.ceil((Ww + OVERLAP * (nx - 1)) / nx), th = Math.ceil((Wh + OVERLAP * (ny - 1)) / ny);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const x = Math.min(Ww - tw, i * (tw - OVERLAP)), y = Math.min(Wh - th, j * (th - OVERLAP)); tiles.push({ x: Math.max(0, x), y: Math.max(0, y), w: Math.min(tw, Ww), h: Math.min(th, Wh), k: Math.min(1, AI_SIDE / Math.max(tw, th)) }); }
  }
  const workToModel = (u, v) => { const r = app.doc.refImages.find(x => x.id === picId); return pxToModel(r, u / kw, v / kw); };
  app.lastConvert = { picId, kw, Ww, Wh, Pw, Ph, tiles, origOf: (u, v) => origOf(u / kw, v / kw), workToModel, lean: S.straighten ? S.lean : 0, crop: S.crop };

  // 2. the scale from a known length first (nothing is sent until it is set)
  if (S.mode === "known" && !keepScale) {
    b.close();
    app.afterPictureScale = { pic: picId, run: () => read(app, ui, picId, { tiles, work, wgray, Ww, Wh, kw, mode: "set" }).catch(e => failed(app, ui, e)) };
    app.setTool("pictureScale");
    app.toast("Now set the scale: click the two ends of a length you know, and type it. Ollic AI reads the plan straight after.");
    return;
  }
  b.close();
  await read(app, ui, picId, { tiles, work, wgray, Ww, Wh, kw, mode: S.mode === "dims" && !keepScale ? "dims" : "set" });
}

/** Ollic AI reads the tiles; then the scale (from the dimensions, confirmed) and the tidy-up into the proposal. */
async function read(app, ui, picId, { tiles, work, wgray, Ww, Wh, kw, mode }) {
  const t = transport(app), b = busy(ui, tiles.length > 1 ? `Ollic AI is reading the plan (part 1 of ${tiles.length})…` : "Ollic AI is reading the plan…");
  const merged = { walls: [], doors: [], windows: [], columns: [], rooms: [], dimensions: [] };
  let session = null, cost = 0;
  try {
    for (const [n, tl] of tiles.entries()) {
      b.say(tiles.length > 1 ? `Ollic AI is reading the plan (part ${n + 1} of ${tiles.length})…` : "Ollic AI is reading the plan…", 0.15 + (0.7 * n) / tiles.length);
      const c = document.createElement("canvas"); c.width = tl.w; c.height = tl.h; c.getContext("2d").drawImage(work, tl.x, tl.y, tl.w, tl.h, 0, 0, tl.w, tl.h);
      const pic = scaled(c, tl.k);
      const out = await t.read({ image: await dataUrlOf(pic), tile: n, tiles: tiles.length, ...(session ? { session_id: session } : {}) }, { tile: tl, n, width: pic.width, height: pic.height });
      session = out.session_id; cost = out.session_cost_usd ?? cost + (out.cost_usd || 0);
      const R = out.reading, f = 1 / tl.k, P = (x, y) => ({ x: tl.x + x * f, y: tl.y + y * f }), base = merged.walls.length;
      for (const w of R.walls) { const a = P(w.x1, w.y1), z = P(w.x2, w.y2); merged.walls.push({ x1: a.x, y1: a.y, x2: z.x, y2: z.y, thickness: w.thickness * f }); }
      const dup = (list, p, tol) => list.some(o => Math.hypot(o.x - p.x, o.y - p.y) < tol);
      for (const o of R.doors) { const p = P(o.x, o.y); if (!dup(merged.doors, p, o.width * f / 2)) merged.doors.push({ ...o, ...p, wall: o.wall + base, width: o.width * f, hinge: o.hinge && P(o.hinge.x, o.hinge.y), into: o.into && P(o.into.x, o.into.y) }); }
      for (const o of R.windows) { const p = P(o.x, o.y); if (!dup(merged.windows, p, o.width * f / 2)) merged.windows.push({ ...o, ...p, wall: o.wall + base, width: o.width * f }); }
      for (const o of R.columns) { const p = P(o.x, o.y); if (!dup(merged.columns, p, o.size * f / 2)) merged.columns.push({ ...o, ...p, size: o.size * f }); }
      for (const o of R.rooms) { const p = P(o.x, o.y); if (!merged.rooms.some(x => x.name === o.name && Math.hypot(x.x - p.x, x.y - p.y) < 200)) merged.rooms.push({ ...o, ...p }); }
      for (const o of R.dimensions) { const a = P(o.x1, o.y1), z = P(o.x2, o.y2); if (!merged.dimensions.some(x => x.text === o.text && Math.hypot(x.x1 - a.x, x.y1 - a.y) < 20)) merged.dimensions.push({ ...o, x1: a.x, y1: a.y, x2: z.x, y2: z.y }); }
    }
  } catch (e) { b.close(); throw new Error(e.message || "Ollic AI could not read the plan."); }
  b.close();
  if (!merged.walls.length) throw new Error("Ollic AI found no walls in this picture. Is it a floor plan?");
  app.lastConvert = { ...app.lastConvert, reading: merged, cost, session };

  // the scale from the written dimensions, shown and confirmed
  if (mode === "dims") {
    const s = scaleFromDimensions(merged.dimensions);
    if (!s) {
      app.afterPictureScale = { pic: picId, run: () => finish(app, ui, picId, merged, wgray, Ww, Wh, kw) };
      app.setTool("pictureScale");
      app.toast("Ollic AI found no written dimensions to scale by. Set the scale from a length you know; the plan it read is added straight after.", true);
      return;
    }
    const ok = await confirmScale(app, ui, picId, s, Ww, kw);
    if (!ok) { app.toast("Nothing was added. The picture stays placed: set its scale and trace over it, or convert again."); return; }
  }
  finish(app, ui, picId, merged, wgray, Ww, Wh, kw);
}

/** The scale the written dimensions agree on, with the evidence; the user confirms or corrects it. */
function confirmScale(app, ui, picId, s, Ww, kw) {
  const esc = ui.esc, mmPerPxP = s.mmPerPx * kw, r = app.doc.refImages.find(x => x.id === picId), width = (r.pxW * mmPerPxP) / 1000;
  return new Promise(resolve => {
    ui.openDialog(`<h3>The scale from the written dimensions</h3>
      <p>${s.agree} of the ${s.of} dimensions Ollic AI read agree: the plan is <b>${width.toLocaleString("en-GB", { maximumFractionDigits: 2 })} m</b> across.</p>
      <table class="ip-table"><tr><th>Written</th><th>Drawn, at this scale</th><th></th></tr>${s.evidence.slice(0, 12).map(d => `<tr><td>${esc(d.text)}</td><td>${fmt(d.px * s.mmPerPx)} mm</td><td>${Math.abs(d.off) <= 0.03 ? "agrees" : `<span class="ip-warn">${d.off > 0 ? "+" : ""}${Math.round(d.off * 100)}%</span>`}</td></tr>`).join("")}</table>
      <label>The plan's width across the picture <input type="number" id="acWidth" step="0.01" min="0.5" max="500" value="${width.toFixed(2)}"> m</label>
      <div class="actions"><button class="btn" type="button" id="acNo">Cancel</button><button class="btn primary" type="button" id="acYes">Use this scale</button></div>`, d => {
      d.querySelector("#acNo").onclick = () => { ui.closeDialog(); resolve(false); };
      d.querySelector("#acYes").onclick = () => {
        const wm = +d.querySelector("#acWidth").value;
        if (!(wm > 0)) { app.toast("Type the width in metres.", true); return; }
        const k = (wm * 1000) / (r.pxW * r.mmPerPx);
        app.commit("Set picture scale", doc => { const x = doc.refImages.find(q => q.id === picId); scaleAbout(x, { x: x.x, y: x.y }, k); x.scaled = true; });
        ui.closeDialog(); resolve(true);
      };
    });
  });
}

/** Tidy the reading with geometry and put it into the AI proposal: one undo step. */
function finish(app, ui, picId, reading, wgray, Ww, Wh, kw) {
  const r = app.doc.refImages.find(x => x.id === picId);
  const toModel = (u, v) => pxToModel(r, u / kw, v / kw);
  const result = tidyReading(reading, { w: Ww, h: Wh, gray: wgray, toModel, mmPerPx: r.mmPerPx / kw, wallTypes: app.doc.wallTypes, doorTypes: app.doc.doorTypes, windowTypes: app.doc.windowTypes });
  const report = { name: r.name, issues: [], made: { walls: 0, doors: 0, windows: 0, columns: 0, rooms: 0, types: 0 }, skipped: 0, stats: result.stats };
  const levelId = r.levelId, R3 = v => Math.round(v * 1000) / 1000, M = p => ({ x: R3(p.x), y: R3(p.y) });
  const ok = app.commit("Auto-convert (AI proposal)", doc => {
    const L = LV.sorted(doc), li = L.findIndex(l => l.id === levelId), above = L[li + 1];
    putResult(doc, result, { levelId, M, report, height: { topLevelId: above ? above.id : null, unconnectedHeight: doc.settings?.defaultStoreyMm || 3000 }, proposal: true });
    return true;
  });
  if (!ok) return;
  report.issues.push(...result.issues);
  app.convertReport = { picId, levelId, dims: result.dims, report, cost: app.lastConvert?.cost || 0, fitted: [] };
  remeasure(app);
  app.showProposal = true;
  app.aiPanel.show();
  app.redraw(true);
  const m = report.made;
  app.toast(`Ollic AI's reading is in the proposal: ${m.walls} walls, ${m.doors} doors, ${m.windows} windows. Check it against the picture, then accept or discard.`);
}

/** The written dimensions against the proposal's walls now. */
function remeasure(app) {
  const c = app.convertReport; if (!c) return;
  const doc = app.doc, walls = doc.walls.filter(w => w.option === OPTION && w.baseLevelId === c.levelId && w.shape === "line").map(w => ({ a: w.a, b: w.b, thickness: doc.wallTypes.find(t => t.id === w.typeId)?.thickness || 200 }));
  c.checked = measureDimensions(walls, c.dims);
}

// ------------------------------------------------------------------ in the Ollic AI panel
function convertHtml(app, ui) {
  const c = app.convertReport;
  if (!c || !app.doc.walls.some(w => w.option === OPTION)) return "";
  remeasure(app);
  const esc = ui.esc, off = (c.checked || []).filter(m => Math.abs(m.off) > 0.02), ok = (c.checked || []).length - off.length, m = c.report.made;
  return `<section class="ai-conv" aria-label="Auto-convert">
    <div class="ai-row"><b>Read from the plan picture</b><span class="ai-count">${c.cost ? usd(c.cost) : ""}</span></div>
    <p class="ai-note">${[[m.walls, "wall"], [m.doors, "door"], [m.windows, "window"], [m.columns, "column"], [m.rooms, "room name"]].filter(([n], i) => i < 3 || n).map(([n, w]) => `${n} ${w}${n === 1 ? "" : "s"}`).join(", ")}. The picture is underneath: compare, then accept or discard below.</p>
    ${(c.checked || []).length ? `<p class="ai-note">${ok} of ${c.checked.length} written dimensions agree within 2%.</p>` : ""}
    ${off.length || c.report.issues.length ? `<ol class="ai-check">${off.map((d, i) => `<li><button type="button" class="ip-issue" data-dim="${i}">"${esc(d.text)}" is ${fmt(d.measured)} mm in the result (${d.off > 0 ? "+" : ""}${(d.off * 100).toFixed(1)}%)</button><button type="button" class="btn" data-fit="${i}">Fit to the written dimension</button></li>`).join("")}
      ${c.report.issues.slice(0, 30).map((x, i) => `<li><button type="button" class="ip-issue" data-issue="${i}">${esc(x.text)}</button></li>`).join("")}</ol>` : ""}
  </section>`;
}

function wireConvert(app, ui, box) {
  const c = app.convertReport; if (!c) return;
  const off = (c.checked || []).filter(m => Math.abs(m.off) > 0.02);
  const zoom = p => { if (app.levelId !== c.levelId) app.setLevel?.(c.levelId); app.plan.fit({ x0: p.x - 2500, y0: p.y - 2500, x1: p.x + 2500, y1: p.y + 2500 }); app.redraw(); };
  box.querySelectorAll("[data-dim]").forEach(b => b.onclick = () => zoom(off[+b.dataset.dim].at));
  box.querySelectorAll("[data-issue]").forEach(b => b.onclick = () => zoom(c.report.issues[+b.dataset.issue].at));
  box.querySelectorAll("[data-fit]").forEach(b => b.onclick = () => fitTo(app, off[+b.dataset.fit]));
}

/** Fit to the written dimension: the proposal is stretched along that line (right angles kept). One undo step. */
export function fitTo(app, m) {
  const c = app.convertReport, dim = c.dims[m.i];
  const moves = [];
  app.commit(`Fit to the written dimension ${m.text}`, doc => {
    for (let pass = 0; pass < 3; pass++) {   // the faces move a little with the stretch: measured again until it is met
      const walls = doc.walls.filter(w => w.option === OPTION && w.baseLevelId === c.levelId && w.shape === "line");
      const cur = measureDimensions(walls.map(w => ({ a: w.a, b: w.b, thickness: doc.wallTypes.find(t => t.id === w.typeId)?.thickness || 200 })), [moves.reduce((d, f) => ({ ...d, a: f(d.a), b: f(d.b) }), dim)])[0];
      if (!cur || Math.abs(cur.measured - cur.value) < 0.5) break;
      const f = fitFunction(cur);
      // doors and windows keep their place on their wall
      const ops = doc.openings.filter(o => walls.some(w => w.id === o.hostWallId)).map(o => { const w = walls.find(x => x.id === o.hostWallId), L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y); return { o, w, p: { x: w.a.x + ((w.b.x - w.a.x) * o.positionAlongWall) / L, y: w.a.y + ((w.b.y - w.a.y) * o.positionAlongWall) / L } }; });
      for (const w of walls) { w.a = f(w.a); w.b = f(w.b); }
      for (const { o, w, p } of ops) { const q = f(p), L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y); o.positionAlongWall = Math.max(0, Math.min(L, Math.hypot(q.x - w.a.x, q.y - w.a.y))); }
      for (const t of doc.texts) if (t.option === OPTION && t.levelId === c.levelId) t.p = f(t.p);
      moves.push(f);
    }
    return true;
  });
  // the written dimensions' ends move with the plan, so they are measured against it again
  for (const f of moves) for (const d of c.dims) { d.a = f(d.a); d.b = f(d.b); }
  c.fitted.push(m.text);
  remeasure(app);
  app.aiPanel.render();
  app.redraw(true);
}
