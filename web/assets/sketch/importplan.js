// Import plan: bring an existing floor plan into the sketch. This phase: pictures (PNG, JPEG, WebP, iPhone HEIC) and
// PDF pages are placed under the plan as a reference picture, to scale and trace over. CAD drawings (DXF) are read
// exactly and turned into walls, doors and windows (importdxf.js); DWG gets a plain "save as DXF" message.
import * as LV from "./levels.js";
import { newId } from "./model.js";
import { cachePut, boxOf, resize, parseLength } from "./refimage.js";
import { startAutoConvert } from "./autoconvertui.js";
import { api } from "../api.js";
import { importDxf, importPdfDrawing } from "./importdxf.js";
import { readPdfVectors, checkDimensions } from "./pdfvector.js";

export const ACCEPT = ".png,.jpg,.jpeg,.webp,.heic,.heif,.pdf,.dxf,.dwg,image/png,image/jpeg,image/webp,image/heic,image/heif,application/pdf";
const MAX_SIDE = 6000;          // pictures are kept at most this many pixels on the long side
const PDF_DPI = 200;            // a PDF page is drawn at this resolution (less when that would pass MAX_SIDE)
const MAX_FILE = 50 * 1024 * 1024;

/** What a file is, from its first bytes (and its name only for HEIC, which browsers name but do not mark). */
export async function sniff(file) {
  const head = new Uint8Array(await file.slice(0, 4096).arrayBuffer()), txt = new TextDecoder("latin1").decode(head);
  if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) return "picture";   // PNG (compared as bytes)
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "picture";
  if (txt.startsWith("RIFF") && txt.slice(8, 12) === "WEBP") return "picture";
  if (txt.startsWith("%PDF-")) return "pdf";
  if (/^AC10\d\d/.test(txt)) return "dwg";
  if (/(^|\n)\s*0\s*\r?\n\s*SECTION\s*\r?\n/.test(txt) && !head.includes(0)) return "dxf";
  if (txt.slice(4, 12).startsWith("ftyp") && /hei[cfsx]|mif1|msf1/.test(txt.slice(8, 16))) return "heic";
  if (/\.hei[cf]$/i.test(file.name)) return "heic";
  return null;
}

// ------------------------------------------------------------------ pictures
async function heicToBitmap(file) {
  if (!window.heic2any) {
    await new Promise((ok, no) => { const s = document.createElement("script"); s.src = new URL("../../vendor/heic2any/heic2any.min.js", import.meta.url).href; s.onload = ok; s.onerror = () => no(new Error("heic")); document.head.append(s); })
      .catch(() => { throw new Error("This browser cannot open iPhone (HEIC) photos. On the iPhone, share the photo as JPEG (or set Camera > Formats > Most Compatible)."); });
  }
  const jpeg = await window.heic2any({ blob: file, toType: "image/jpeg", quality: 0.92 });
  return createImageBitmap(Array.isArray(jpeg) ? jpeg[0] : jpeg);
}
/** A picture ready to keep: at most 6000 px on the long side (the original file when it is already that small). */
async function preparePicture(file, kind) {
  let bmp;
  if (kind === "heic") bmp = await heicToBitmap(file);
  else { try { bmp = await createImageBitmap(file); } catch { throw new Error("This picture could not be opened. Use a PNG, JPEG, WebP or iPhone (HEIC) picture."); } }
  const long = Math.max(bmp.width, bmp.height);
  if (long <= MAX_SIDE && kind === "picture") return { blob: file, bmp, w: bmp.width, h: bmp.height, reduced: false };
  const k = Math.min(1, MAX_SIDE / long), w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, w, h); g.drawImage(bmp, 0, 0, w, h);
  const png = file.type === "image/png";
  const blob = await new Promise(ok => c.toBlob(ok, png ? "image/png" : "image/jpeg", 0.92));
  bmp.close?.();
  return { blob, bmp: await createImageBitmap(blob), w, h, reduced: k < 1 };
}

// ------------------------------------------------------------------ PDF
let pdfjs = null;
const PDF_BASE = new URL("../../vendor/pdfjs/", import.meta.url).href;
export async function loadPdfjs() {
  if (pdfjs) return pdfjs;
  pdfjs = await import(`${PDF_BASE}pdf.min.mjs`);
  pdfjs.GlobalWorkerOptions.workerSrc = `${PDF_BASE}pdf.worker.min.mjs`;
  return pdfjs;
}
export async function openPdf(data) {
  const lib = await loadPdfjs(), b = PDF_BASE;
  try {
    return await lib.getDocument({ data, cMapUrl: `${b}cmaps/`, cMapPacked: true, standardFontDataUrl: `${b}standard_fonts/`, wasmUrl: `${b}wasm/`, isEvalSupported: false }).promise;
  } catch (e) {
    if (e?.name === "PasswordException") throw new Error("This PDF is locked with a password. Save an unlocked copy and import that.");
    throw new Error("This PDF could not be read. Try exporting it again from the program that made it.");
  }
}
/** A PDF page drawn at 200 dpi (less when that would pass 6000 px), on white. Also the paper size, in mm. */
export async function renderPdfPage(pdf, n, { dpi = PDF_DPI, maxSide = MAX_SIDE } = {}) {
  const page = await pdf.getPage(n), v1 = page.getViewport({ scale: 1 });   // 1 unit = 1/72 inch
  const scale = Math.min(dpi / 72, maxSide / Math.max(v1.width, v1.height)), vp = page.getViewport({ scale });
  const c = document.createElement("canvas"); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
  const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: g, viewport: vp, background: "#ffffff" }).promise;
  return { canvas: c, paperMm: { w: (v1.width / 72) * 25.4, h: (v1.height / 72) * 25.4 }, dpi: scale * 72 };
}

// ------------------------------------------------------------------ the dialog
/**
 * Import plan, from a chosen file. app: the Sketch app; ui: { openDialog, closeDialog, esc }.
 * Returns the new picture's id when placed.
 */
export async function importPlan(app, ui, file) {
  const esc = ui.esc;
  if (!file) return null;
  if (file.size > MAX_FILE) { app.toast("This file is larger than 50 MB. Export the plan alone (one page, one floor) and import that.", true); return null; }
  const kind = await sniff(file);
  if (kind === "dwg") {
    ui.openDialog(`<h3>DWG drawings</h3><p>DWG is AutoCAD's own format and can't be read here.</p>
      <p>In AutoCAD: <b>Save As</b>, then choose <b>DXF</b> (any version), then import that file.</p>
      <p class="hint">A PDF of the plan, or a picture of it, can also be imported now to trace over.</p>
      <div class="actions"><button class="btn primary" type="button" id="ipOk">OK</button></div>`, d => { d.querySelector("#ipOk").onclick = () => ui.closeDialog(); });
    return null;
  }
  if (kind === "dxf") return importDxf(app, ui, file);
  if (!kind) { app.toast("Ollic Sketch can't use this file. Import a picture (PNG, JPEG, WebP, iPhone HEIC), a PDF, or a DXF drawing.", true); return null; }

  app.toast("Opening the plan…");
  let pic, name = file.name.replace(/\.[A-Za-z0-9]{1,5}$/, "") || "Plan", paperMm = null;
  try {
    if (kind === "pdf") {
      const pdf = await openPdf(await file.arrayBuffer());
      const n = pdf.numPages > 1 ? await choosePage(app, ui, pdf, file.name) : 1;
      if (!n) return null;
      // a page made by a CAD program has real lines: those are read exactly
      const vec = await vectorPage(pdf, n);
      if (vec) { pdf.destroy?.(); return importPdfDrawing(app, ui, vec.drawing, pdf.numPages > 1 ? `${name} (page ${n})` : name, vec.extra); }
      const r = await renderPdfPage(pdf, n);
      paperMm = r.paperMm;
      const blob = await new Promise(ok => r.canvas.toBlob(ok, "image/png"));
      pic = { blob, bmp: await createImageBitmap(r.canvas), w: r.canvas.width, h: r.canvas.height };
      if (pdf.numPages > 1) name += ` (page ${n})`;
      pdf.destroy?.();
    } else pic = await preparePicture(file, kind);
  } catch (e) { app.toast(e.message || "The plan could not be opened.", true); return null; }

  const where = await chooseLevel(app, ui, name, kind, pic);
  if (!where) { pic.bmp.close?.(); return null; }
  return place(app, ui, { pic, name, where, kind, paperMm, fileName: `${name}.${pic.blob.type === "image/png" ? "png" : "jpg"}` });
}

const VECTOR_MIN = 60;   // straight lines on a page before it is a CAD drawing rather than a picture (a small, cleanly drawn house has about 100)
const PAPERS = [["A0", 841, 1189], ["A1", 594, 841], ["A2", 420, 594], ["A3", 297, 420], ["A4", 210, 297]];
/** A page's real lines, when it has enough of them: { drawing, extra: { scale, scaleFrom, paper } }, else null. */
async function vectorPage(pdf, n) {
  try {
    const pdfjs = await loadPdfjs(), page = await pdf.getPage(n), d = await readPdfVectors(page, pdfjs);
    if (d.straight < VECTOR_MIN) return null;
    let scale = d.scaleText, scaleFrom = scale ? "sheet" : null;
    if (!scale) { const implied = checkDimensions(d, null).implied; if (implied) { scale = implied; scaleFrom = "dimensions"; } }
    const w = Math.round(Math.min(d.paperMm.w, d.paperMm.h)), h = Math.round(Math.max(d.paperMm.w, d.paperMm.h));
    const named = PAPERS.find(([, a, b]) => Math.abs(a - w) <= 3 && Math.abs(b - h) <= 3);
    return { drawing: d, extra: { scale, scaleFrom, paper: `${named ? named[0] + ", " : ""}${Math.round(d.paperMm.w)} x ${Math.round(d.paperMm.h)} mm` } };
  } catch { return null; }   // the page's lines could not be read: it is used as a picture
}

/** A PDF with several pages: thumbnails first, pick the floor plan's page. */
function choosePage(app, ui, pdf, fileName) {
  const esc = ui.esc, n = Math.min(pdf.numPages, 40);
  return new Promise(resolve => {
    ui.openDialog(`<h3>Which page is the floor plan?</h3><p class="hint">${esc(fileName)} has ${pdf.numPages} pages${pdf.numPages > n ? ` (the first ${n} are shown)` : ""}.</p>
      <div class="ip-pages" id="ipPages">${Array.from({ length: n }, (_, i) => `<button type="button" class="ip-page" data-page="${i + 1}"><canvas width="1" height="1"></canvas><span>Page ${i + 1}</span></button>`).join("")}</div>
      <div class="actions"><button class="btn" type="button" id="ipCancel">Cancel</button></div>`, d => {
      d.querySelector("#ipCancel").onclick = () => { ui.closeDialog(); resolve(null); };
      for (const b of d.querySelectorAll(".ip-page")) b.onclick = () => { ui.closeDialog(); resolve(+b.dataset.page); };
      (async () => {   // thumbnails, one after another
        for (const b of d.querySelectorAll(".ip-page")) {
          if (!b.isConnected) return;
          try {
            const page = await pdf.getPage(+b.dataset.page), v = page.getViewport({ scale: 1 }), k = 150 / Math.max(v.width, v.height), vp = page.getViewport({ scale: k });
            const c = b.querySelector("canvas"); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
            const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
            await page.render({ canvasContext: g, viewport: vp }).promise;
          } catch { /* a thumbnail that cannot be drawn stays blank */ }
        }
      })();
    });
  });
}

/** Which level the plan goes on (or a new level above), and how: trace over it (this phase). */
function chooseLevel(app, ui, name, kind, pic) {
  const esc = ui.esc, lvs = LV.sorted(app.doc), full = app.doc.levels.length >= 10;
  return new Promise(resolve => {
    ui.openDialog(`<h3>Import plan</h3>
      <div class="ip-thumb"><canvas id="ipThumb"></canvas><div><b>${esc(name)}</b><small>${pic.w.toLocaleString("en-GB")} x ${pic.h.toLocaleString("en-GB")} pixels${pic.reduced ? " (reduced to 6,000 on the long side)" : ""}</small></div></div>
      <label>Put it on <select id="ipLevel">${lvs.map(l => `<option value="${esc(l.id)}"${l.id === app.levelId ? " selected" : ""}>${esc(l.name)}</option>`).join("")}${full ? "" : `<option value="new">A new level above the top one</option>`}</select></label>
      <label id="ipNewRow" hidden>Height of the new level above the top one <input type="number" id="ipHeight" min="2000" max="10000" step="50" value="3000"> mm</label>
      <fieldset class="ip-scale"><legend>Real size (if you know it)</legend>
        <div class="ip-size"><label>Width (across) <input id="ipW" inputmode="decimal" placeholder="e.g. 12 m" autocomplete="off"></label><label>Length (up and down) <input id="ipL" inputmode="decimal" placeholder="e.g. 9 m" autocomplete="off"></label></div>
        <label class="ip-check"><input type="checkbox" id="ipKeep" checked> Keep proportions (type one; the other follows)</label>
        <small class="hint" id="ipSizeNote">Leave empty to set the scale from a length you know after placing it. You can also change the size later: click the picture.</small>
      </fieldset>
      <div class="ip-route"><b>Auto-convert with Ollic AI</b><small>Ollic AI reads the walls, doors and windows; they come in as a proposal on top of the plan, to check, accept or discard. A quick start you check.</small></div>
      <div class="ip-route"><b>Trace over it myself</b><small>The plan is placed under your drawing, faded. Set its scale from one length you know, then draw the walls on top with the normal tools; clicks snap to the plan's lines. As exact as your clicks.</small></div>
      <div class="actions"><button class="btn" type="button" id="ipCancel">Cancel</button><button class="btn" type="button" id="ipTrace">Trace over it myself</button><button class="btn primary" type="button" id="ipAuto">Auto-convert with Ollic AI</button></div>`, d => {
      const thumb = d.querySelector("#ipThumb"), k = 120 / Math.max(pic.w, pic.h);
      thumb.width = Math.max(1, Math.round(pic.w * k)); thumb.height = Math.max(1, Math.round(pic.h * k));
      // drawn down in halves, so thin lines survive the shrinking
      let src = pic.bmp, sw = pic.w, sh = pic.h;
      while (sw / 2 > thumb.width * 1.5) { const c = document.createElement("canvas"); c.width = Math.round(sw / 2); c.height = Math.round(sh / 2); const g2 = c.getContext("2d"); g2.imageSmoothingQuality = "high"; g2.drawImage(src, 0, 0, c.width, c.height); src = c; sw = c.width; sh = c.height; }
      const tg = thumb.getContext("2d"); tg.imageSmoothingQuality = "high"; tg.drawImage(src, 0, 0, thumb.width, thumb.height);
      d.querySelector("#ipLevel").onchange = e => { d.querySelector("#ipNewRow").hidden = e.target.value !== "new"; };
      d.querySelector("#ipCancel").onclick = () => { ui.closeDialog(); resolve(null); };
      // the real size: with proportions kept, typing one fills in the other
      const W = d.querySelector("#ipW"), L = d.querySelector("#ipL"), K = d.querySelector("#ipKeep"), note = d.querySelector("#ipSizeNote");
      const show = mm => (mm >= 1000 ? `${+(mm / 1000).toFixed(3)} m` : `${Math.round(mm)} mm`);
      const follow = from => {
        if (!K.checked) return;
        const v = parseLength(from.value);
        if (!v) return;
        const other = from === W ? L : W, mm = from === W ? (v.mm * pic.h) / pic.w : (v.mm * pic.w) / pic.h;
        other.value = show(mm);
      };
      W.oninput = () => follow(W); L.oninput = () => follow(L);
      K.onchange = () => { if (K.checked) follow(W.value ? W : L); };
      const sizeOf = () => {
        const w = W.value.trim() ? parseLength(W.value) : null, l = L.value.trim() ? parseLength(L.value) : null;
        if ((W.value.trim() && !w) || (L.value.trim() && !l)) return { bad: true };
        if (!w && !l) return null;
        if (K.checked || !w || !l) { const mmW = w ? w.mm : (l.mm * pic.w) / pic.h; return { w: mmW, l: (mmW * pic.h) / pic.w }; }
        return { w: w.mm, l: l.mm };
      };
      const go = route => {
        const lv = d.querySelector("#ipLevel").value, h = +d.querySelector("#ipHeight").value;
        if (lv === "new" && !(h >= 2000 && h <= 10000)) { app.toast("Give the new level a height between 2,000 and 10,000 mm.", true); return; }
        const size = sizeOf();
        if (size?.bad) { note.textContent = "Type a length like 12 m, 12000 mm or 1200 cm."; note.classList.add("ip-warn"); return; }
        if (size && (size.w < 100 || size.l < 100 || size.w > 1e7 || size.l > 1e7)) { note.textContent = "That size is out of range (100 mm to 10 km)."; note.classList.add("ip-warn"); return; }
        ui.closeDialog(); resolve({ levelId: lv, height: h, route, size });
      };
      d.querySelector("#ipTrace").onclick = () => go("trace");
      d.querySelector("#ipAuto").onclick = () => go("auto");
    });
  });
}

/** Keeps a picture in this browser at once, and in the account when the sketch is there. Returns { id, key, file }. */
export async function keepPicture(app, pic, fileName) {
  const id = newId("ri"), key = id;
  await cachePut(key, pic.blob);
  app.pictures.hold(key, pic.bmp);
  let file = null;
  const sid = app.store?.cloudId;
  if (sid && app.store.signedIn) {
    try { app.toast("Keeping the plan in your account…"); file = (await api.uploadSketchImport(sid, pic.blob, fileName)).path; }
    catch (e) { app.toast(`${e.message} It is kept in this browser and sent again when you save.`, true); }
  }
  return { id, key, file };
}

/** Places the picture: kept in this browser at once, in the account too when the sketch is saved there. One undo step. */
async function place(app, ui, { pic, name, where, kind, paperMm, fileName }) {
  const { id, key, file } = await keepPicture(app, pic, fileName);
  // fitted to the screen at first, its centre in the middle of the view; the scale is set next
  const v = app.plan, mmPerPx = Math.min((v.w * 0.8) / (v.s * pic.w), (v.h * 0.8) / (v.s * pic.h));
  let levelId = where.levelId;
  const ok = app.commit("Import plan", doc => {
    if (levelId === "new") levelId = LV.addLevelAbove(doc, where.height).id;
    doc.refImages = doc.refImages || [];
    const r = { id, levelId, name: name.slice(0, 120), key, file, kind, pxW: pic.w, pxH: pic.h, mmPerPx, x: v.cx, y: v.cy, rotationDeg: 0,
      opacity: 0.5, visible: true, locked: false, paper: false, ...(paperMm ? { paperMm } : {}) };
    if (where.size) resize(r, where.size.w, where.size.l);   // the real size typed before import: its scale is set
    doc.refImages.push(r);
    return true;
  });
  if (!ok) return null;
  if (app.levelId !== levelId) app.setLevel?.(levelId);
  if (where.size || where.route === "auto") { app.plan.fit(boxOf(app.doc.refImages.find(x => x.id === id))); app.redraw(); }
  if (where.route === "auto") { await startAutoConvert(app, ui, id); return id; }
  if (where.size) {
    app.setTool("wall");
    app.toast(`Plan placed at ${(where.size.w / 1000).toLocaleString("en-GB", { maximumFractionDigits: 3 })} m by ${(where.size.l / 1000).toLocaleString("en-GB", { maximumFractionDigits: 3 })} m. Draw over it; click the picture to change its size or delete it.`);
    return id;
  }
  app.setTool("pictureScale");
  app.toast("Plan placed. Now set its scale: click the two ends of a length you know.");
  return id;
}
