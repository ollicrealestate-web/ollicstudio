// Reference pictures: a plan someone brings in (a picture, a scan, a PDF page) placed under the plan on its level, to
// draw over. It is never part of the building: it is not in 3D, IFC, DXF, plan sheets or a Buyer page.
//
// A picture is an element of doc.refImages (so it is saved with the sketch and every change to it can be undone):
//   { id, levelId, name, key, file, pxW, pxH, mmPerPx, x, y, rotationDeg, opacity, visible, locked, paper }
// (x, y) is where the picture's centre is on the plan (mm), mmPerPx its scale, rotationDeg its turn (anticlockwise).
// mmPerPxY, when set, is the scale up and down (a picture given a width and a length that do not keep its proportions).
// The picture itself is kept in this browser (IndexedDB, under `key`) and, once the sketch is saved to the account, in
// the account's private "sketch-imports" folder (`file`); a browser without it fetches it from there.
import * as G from "./geom.js";
import { COLORS } from "./plan.js";
import { api } from "../api.js";

// ------------------------------------------------------------------ the pictures kept in this browser
const DB = "ollic.sketch.pictures";
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((ok, no) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore("files");
    r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
  });
  return dbp;
}
export async function cachePut(key, blob) {
  try { const d = await db(); await new Promise((ok, no) => { const t = d.transaction("files", "readwrite"); t.objectStore("files").put(blob, key); t.oncomplete = ok; t.onerror = () => no(t.error); }); return true; }
  catch { return false; }   // private mode or full: the account copy still works
}
export async function cacheGet(key) {
  try { const d = await db(); return await new Promise(ok => { const r = d.transaction("files").objectStore("files").get(key); r.onsuccess = () => ok(r.result || null); r.onerror = () => ok(null); }); }
  catch { return null; }
}

// ------------------------------------------------------------------ lengths typed by people
/** "5000", "5000 mm", "5 m", "5.4m", "540 cm", "5,000": millimetres, or null. A bare number under 100 is metres. */
export function parseLength(text) {
  const t = String(text || "").trim().toLowerCase().replace(/,/g, "").replace(/\s+/g, "");
  const m = /^(\d+(?:\.\d+)?|\.\d+)(mm|cm|m|metres?|meters?)?$/.exec(t);
  if (!m) return null;
  let v = +m[1];
  const unit = m[2] ? (m[2].startsWith("me") ? "m" : m[2]) : (v < 100 ? "m" : "mm");
  v *= unit === "m" ? 1000 : unit === "cm" ? 10 : 1;
  return v > 0 ? { mm: v, unit, assumed: !m[2] } : null;
}
const fmtMm = v => `${Math.round(v).toLocaleString("en-GB")} mm`;

// ------------------------------------------------------------------ where a picture is
const rad = d => (d * Math.PI) / 180;
/** A pixel of the picture (u to the right, v down) on the plan (mm, y north). */
export const kyOf = r => r.mmPerPxY || r.mmPerPx;
export function pxToModel(r, u, v) {
  const k = r.mmPerPx, dx = (u - r.pxW / 2) * k, dy = -(v - r.pxH / 2) * kyOf(r), a = rad(r.rotationDeg || 0), c = Math.cos(a), s = Math.sin(a);
  return { x: r.x + dx * c - dy * s, y: r.y + dx * s + dy * c };
}
/** A point of the plan as a pixel of the picture. */
export function modelToPx(r, p) {
  const a = rad(r.rotationDeg || 0), c = Math.cos(a), s = Math.sin(a), dx = p.x - r.x, dy = p.y - r.y;
  const lx = dx * c + dy * s, ly = -dx * s + dy * c;
  return { u: lx / r.mmPerPx + r.pxW / 2, v: -ly / kyOf(r) + r.pxH / 2 };
}
export const inside = (r, p) => { const q = modelToPx(r, p); return q.u >= 0 && q.v >= 0 && q.u <= r.pxW && q.v <= r.pxH; };
export function corners(r) { return [[0, 0], [r.pxW, 0], [r.pxW, r.pxH], [0, r.pxH]].map(([u, v]) => pxToModel(r, u, v)); }
export function boxOf(r) { const c = corners(r), xs = c.map(p => p.x), ys = c.map(p => p.y); return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) }; }
/** The picture scaled by k about point p (p stays where it is). */
export function scaleAbout(r, p, k) { r.mmPerPx *= k; if (r.mmPerPxY) r.mmPerPxY *= k; r.x = p.x + (r.x - p.x) * k; r.y = p.y + (r.y - p.y) * k; }
/** The picture's real size (mm): w across, l up and down (as the picture stands, before any turn). */
export const sizeOf = r => ({ w: r.pxW * r.mmPerPx, l: r.pxH * kyOf(r) });
/** Sets the picture's real size (mm), its centre staying where it is. Without `l`, its proportions are kept. */
export function resize(r, w, l = null) {
  r.mmPerPx = w / r.pxW;
  if (l == null || Math.abs(l / r.pxH - r.mmPerPx) / r.mmPerPx < 1e-6) delete r.mmPerPxY;
  else r.mmPerPxY = l / r.pxH;
  r.scaled = true;
}
/** The picture turned by `deg` (anticlockwise) about point p. */
export function rotateAbout(r, p, deg) {
  const a = rad(deg), c = Math.cos(a), s = Math.sin(a), dx = r.x - p.x, dy = r.y - p.y;
  r.x = p.x + dx * c - dy * s; r.y = p.y + dx * s + dy * c; r.rotationDeg = ((((r.rotationDeg || 0) + deg) % 360) + 360) % 360;
}

// ------------------------------------------------------------------ the layer
export class Pictures {
  constructor(app) {
    this.app = app;
    this.bitmaps = new Map();      // key -> { bmp } | { loading } | { failed }
    this.preview = new Map();      // id -> opacity while a fade slider is dragged
    this.probe = document.createElement("canvas");
    this.probeCtx = this.probe.getContext("2d", { willReadFrequently: true });
  }
  get all() { return this.app.doc.refImages || []; }
  onLevel(levelId = this.app.levelId) { return this.all.filter(r => r.levelId === levelId); }
  shown(levelId) { return this.onLevel(levelId).filter(r => r.visible !== false); }
  /** The top picture shown under a point (or any shown picture when `any`). */
  at(p, { any = false } = {}) { const list = this.shown(); for (let i = list.length - 1; i >= 0; i--) if (inside(list[i], p)) return list[i]; return any ? list.at(-1) || null : null; }
  boxes(levelId) { return this.shown(levelId).map(boxOf); }

  /** The picture's pixels, from this browser or (signed in) the account. Draws again when they arrive. */
  bitmap(r) {
    const k = r.key || r.id, got = this.bitmaps.get(k);
    if (got) return got.bmp || null;
    const slot = { loading: true };
    this.bitmaps.set(k, slot);
    (async () => {
      let blob = await cacheGet(k);
      const sid = this.app.store?.cloudId;
      if (!blob && r.file && sid) {
        try { blob = await api.sketchImportFile(sid, r.file); await cachePut(k, blob); } catch { blob = null; }
      }
      if (!blob) { slot.failed = true; slot.loading = false; this.app.redraw(); return; }
      try { slot.bmp = await createImageBitmap(blob); } catch { slot.failed = true; }
      slot.loading = false;
      this.app.redraw();
    })();
    return null;
  }
  /** Keeps a picture's pixels in memory now (just imported). */
  hold(key, bmp) { this.bitmaps.set(key, { bmp }); }
  missing(r) { return !!this.bitmaps.get(r.key || r.id)?.failed; }

  /** Draws the level's pictures under everything else (not on printed sheets or exports). */
  draw(view) {
    if (view.print) return;
    const ctx = view.ctx;
    for (const r of this.shown()) {
      const bmp = this.bitmap(r);
      ctx.save();
      const c = view.toScreen({ x: r.x, y: r.y }), k = view.s * r.mmPerPx, ky = view.s * kyOf(r);
      ctx.translate(c.x, c.y); ctx.rotate(-rad(r.rotationDeg || 0)); ctx.scale(k, ky);
      if (bmp) {
        ctx.globalAlpha = Math.max(0.05, Math.min(1, this.preview.get(r.id) ?? r.opacity ?? 0.5));
        // on the dark plan a paper drawing is shown light-on-dark, like the plan's own lines ("as on paper" keeps it)
        if (!r.paper && "filter" in ctx) ctx.filter = "invert(1)";
        ctx.imageSmoothingEnabled = k < 2;
        ctx.drawImage(bmp, -r.pxW / 2, -r.pxH / 2, r.pxW, r.pxH);
        ctx.filter = "none";
      } else {
        ctx.globalAlpha = 0.6; ctx.strokeStyle = COLORS.underlay; ctx.lineWidth = 1 / k; ctx.setLineDash([6 / k, 4 / k]);
        ctx.strokeRect(-r.pxW / 2, -r.pxH / 2, r.pxW, r.pxH);
      }
      ctx.restore();
      if (!bmp) {
        const t = this.missing(r) ? `${r.name}: not in this browser${r.file ? "" : " (it was not saved to your account)"}` : `Opening ${r.name}…`;
        ctx.font = "12px Archivo, system-ui, sans-serif"; ctx.fillStyle = COLORS.underlay; ctx.textAlign = "center"; ctx.fillText(t, c.x, c.y);
      }
      const picked = this.app.selection?.has(r.id), over = this.app.hoverId === r.id;
      if (picked || over || (r.locked === false && this.app.tool?.name?.startsWith("picture"))) {   // its edge: selected, under the pointer, or a picture tool is on
        const pts = corners(r).map(p => view.toScreen(p));
        ctx.strokeStyle = picked ? COLORS.sel : over ? COLORS.hover : COLORS.sel; ctx.lineWidth = picked ? 2 : 1; ctx.setLineDash(picked ? [] : [5, 4]); ctx.beginPath();
        pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); ctx.closePath(); ctx.stroke(); ctx.setLineDash([]);
      }
    }
  }

  /**
   * Snapping to the picture's drawn lines: the dark line nearest the cursor, found in a small window of pixels round
   * it (never the whole picture), and the middle of that line across its thickness.
   */
  edgeSnap(p, radiusMm) {
    const r = this.at(p);
    if (!r) return null;
    const bmp = this.bitmap(r);
    if (!bmp) return null;
    const q = modelToPx(r, p), R = Math.max(2, Math.min(48, Math.ceil(radiusMm / Math.min(r.mmPerPx, kyOf(r)))));
    const x0 = Math.max(0, Math.floor(q.u) - R), y0 = Math.max(0, Math.floor(q.v) - R);
    const x1 = Math.min(r.pxW, Math.floor(q.u) + R + 1), y1 = Math.min(r.pxH, Math.floor(q.v) + R + 1), w = x1 - x0, h = y1 - y0;
    if (w < 2 || h < 2) return null;
    if (this.probe.width < w || this.probe.height < h) { this.probe.width = Math.max(w, 100); this.probe.height = Math.max(h, 100); }
    const g = this.probeCtx;
    g.clearRect(0, 0, w, h);
    g.drawImage(bmp, x0, y0, w, h, 0, 0, w, h);
    const d = g.getImageData(0, 0, w, h).data, L = new Float32Array(w * h);
    let lo = 255, hi = 0;
    for (let i = 0; i < w * h; i++) {
      const a = d[i * 4 + 3] / 255, l = (0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]) * a + 255 * (1 - a);
      L[i] = l; if (l < lo) lo = l; if (l > hi) hi = l;
    }
    if (hi - lo < 60) return null;                 // no line here: paper only, or a flat grey
    const thr = (lo + hi) / 2, cu = q.u - x0, cv = q.v - y0, dark = (i, j) => i >= 0 && j >= 0 && i < w && j < h && L[j * w + i] < thr;
    let best = null;
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      if (!dark(i, j)) continue;
      const dd = (i + 0.5 - cu) ** 2 + (j + 0.5 - cv) ** 2;
      if (!best || dd < best.dd) best = { i, j, dd };
    }
    if (!best || Math.sqrt(best.dd) > R) return null;
    // where on the line: its direction from the dark pixels round the nearest one; then the middle across its thickness,
    // and along it the point beside the cursor (or the line's real end, when the cursor is past it)
    let px = best.i + 0.5, py = best.j + 0.5;
    let n = 0, mx = 0, my = 0;
    const pts = [];
    for (let j = best.j - 4; j <= best.j + 4; j++) for (let i = best.i - 4; i <= best.i + 4; i++) if (dark(i, j)) { pts.push([i + 0.5, j + 0.5]); mx += i + 0.5; my += j + 0.5; n++; }
    if (n >= 4) {
      mx /= n; my /= n;
      let sxx = 0, syy = 0, sxy = 0;
      for (const [x, y] of pts) { sxx += (x - mx) ** 2; syy += (y - my) ** 2; sxy += (x - mx) * (y - my); }
      const tr = sxx + syy, det = sxx * syy - sxy * sxy, l1 = tr / 2 + Math.sqrt(Math.max(0, (tr * tr) / 4 - det)), l2 = tr - l1;
      if (l1 > 3 * Math.max(l2, 1e-6)) {                      // a line, not a blob or a corner
        const th = 0.5 * Math.atan2(2 * sxy, sxx - syy), dx = Math.cos(th), dy = Math.sin(th), nx = -dy, ny = dx;
        const run = (ux, uy) => { let t = 0; for (let k = 0.5; k <= 12; k += 0.5) { if (dark(Math.floor(px + ux * k), Math.floor(py + uy * k))) t = k; else break; } return t; };
        // edges at +tp+0.5 and -tm-0.5: the middle. Where the run goes on and on, it is another line meeting this one
        // (or a filled wall): there the nearest drawn edge is kept.
        const tp = run(nx, ny), tm = run(-nx, -ny), off = tp > 6 || tm > 6 ? 0 : (tp - tm) / 2;
        px += nx * off; py += ny * off;
        const along = (cu - px) * dx + (cv - py) * dy, sgn = along >= 0 ? 1 : -1, end = run(dx * sgn, dy * sgn) + 0.5;
        const go = Math.abs(along) > end ? end : Math.abs(along);          // past the end: the end itself
        px += dx * sgn * go; py += dy * sgn * go;
      }
    }
    return { point: pxToModel(r, x0 + px, y0 + py), kind: "picture", pictureId: r.id };
  }

  /** Before an account save: pictures still only in this browser are sent to the account's private folder. */
  async uploadPending(sketchId) {
    let n = 0;
    for (const r of this.all) {
      if (r.file || r.uploading) continue;
      const blob = await cacheGet(r.key || r.id);
      if (!blob) continue;
      r.uploading = true;
      try { const res = await api.uploadSketchImport(sketchId, blob, r.name || "plan.png"); r.file = res.path; n++; }
      catch { /* tried again at the next save */ }
      finally { delete r.uploading; }
    }
    return n;
  }
}

// ------------------------------------------------------------------ tools
class PictureTool {
  constructor(app, name, title) { this.app = app; this.name = name; this.title = title; this.picks = []; this.cursor = null; this.wantsSnap = true; this.pic = null; }
  constrainFrom() { return null; }
  move(c) { this.cursor = c.pt; this.app.redraw(); }
  escape() { if (this.picks.length) { this.picks = []; this.app.toolChanged(); return true; } return false; }
  picture(c) {
    const r = this.app.pictures.at(c.pt) || this.app.pictures.at(c.raw);
    if (!r) { this.app.toast("Click on the picture. (Import a plan first: Insert > Import Plan.)", true); return null; }
    if (r.locked && this.name !== "pictureThickness") { this.app.toast("This picture is locked. Unlock it in Insert > Pictures to move or scale it.", true); return null; }
    return r;
  }
  options() { return [{ type: "text", text: this.title, cls: "modename" }, { type: "text", text: this.hint || "" }]; }
  drawPreview(view) {
    const a = this.picks[0], b = this.picks[1] || this.cursor;
    if (!a || !b) return;
    view.segment(a, b, COLORS.preview, 1.6, [6, 4]);
    const s = view.toScreen(G.mid(a, b)), ctx = view.ctx, t = this.label?.(a, b);
    if (t) {
      ctx.font = "12px Archivo, system-ui, sans-serif"; const w = ctx.measureText(t).width;
      ctx.fillStyle = "rgba(12,12,14,.92)"; ctx.fillRect(s.x - w / 2 - 6, s.y - 24, w + 12, 18);
      ctx.fillStyle = COLORS.snap; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText(t, s.x, s.y - 15);
    }
  }
}

/** Set Scale: two points a known length apart, then that length; the picture is resized so it is exact. Then any two
 *  more points read a length, to check the scale. */
export class PictureScaleTool extends PictureTool {
  constructor(app) { super(app, "pictureScale", "Set Picture Scale"); this.checking = false; this.hint = "Click the two ends of a length you know: a dimension line, a wall, a door."; }
  prompt() {
    if (this.checking) return this.picks.length ? "Click the other end to read its length." : "Scale set. To check it, click the two ends of another length you know. Esc to finish.";
    return this.picks.length ? "Click the other end of the length you know." : "Set the picture's scale: click one end of a length you know (a dimension line, a wall, a door).";
  }
  label(a, b) { return fmtMm(G.dist(a, b)); }
  async down(c) {
    const app = this.app;
    if (this.checking) {
      this.picks.push(c.pt);
      if (this.picks.length === 2) {
        const d = G.dist(this.picks[0], this.picks[1]);
        app.lastPictureReading = d;
        app.toast(`That length reads ${fmtMm(d)} at this scale.`);
        this.picks = [];
      }
      app.toolChanged(); return;
    }
    if (!this.picks.length) { const r = this.picture(c); if (!r) return; this.pic = r.id; this.picks.push(c.pt); app.toolChanged(); return; }
    this.picks.push(c.pt);
    const [a, b] = this.picks, now = G.dist(a, b);
    if (now < 1e-6) { this.picks = [this.picks[0]]; app.toast("Click a second point away from the first."); return; }
    const text = await app.askText("The real length between the two points (for example 5000 mm, or 5 m)", "");
    if (text == null) { this.picks = []; app.toolChanged(); return; }
    const len = parseLength(text);
    if (!len) { app.toast("Write the length as a number, with mm or m (for example 5000 mm, or 5.4 m).", true); this.picks = []; app.toolChanged(); return; }
    const k = len.mm / now;
    app.commit("Set picture scale", doc => { const r = doc.refImages.find(x => x.id === this.pic); scaleAbout(r, a, k); r.scaled = true; });
    // Auto-convert was waiting for the scale: it carries on now
    const after = app.afterPictureScale;
    if (after && after.pic === this.pic) { app.afterPictureScale = null; this.picks = []; app.setTool("select"); after.run(); return; }
    app.toast(`Scale set: the two points are now ${fmtMm(len.mm)} apart${len.assumed ? ` (read as ${len.unit === "m" ? "metres" : "millimetres"})` : ""}. Click two more points to check another length, or press Esc.`);
    this.checking = true; this.picks = [];
    app.toolChanged();
  }
}

/** Straighten: two points along a line that should be level or upright; the picture turns so it is. */
export class PictureStraightenTool extends PictureTool {
  constructor(app) { super(app, "pictureStraighten", "Straighten Picture"); this.hint = "Click two points along a wall that should be straight across or straight up."; }
  prompt() { return this.picks.length ? "Click a second point further along the same wall." : "Straighten the picture: click a point on a long wall that should be straight across or straight up."; }
  label(a, b) { const ang = (G.angleOf(G.sub(b, a)) * 180) / Math.PI; return `${(((ang % 90) + 135) % 90 - 45).toFixed(2)}° off square`; }
  down(c) {
    const app = this.app;
    if (!this.picks.length) { const r = this.picture(c); if (!r) return; this.pic = r.id; this.picks.push(c.pt); app.toolChanged(); return; }
    const a = this.picks[0], b = c.pt;
    if (G.dist(a, b) < app.plan.px(20)) { app.toast("Click further along the wall."); return; }
    const ang = (G.angleOf(G.sub(b, a)) * 180) / Math.PI, target = Math.round(ang / 90) * 90, turn = target - ang;
    app.commit("Straighten picture", doc => rotateAbout(doc.refImages.find(x => x.id === this.pic), a, turn));
    app.toast(Math.abs(turn) < 0.005 ? "The picture was already square." : `Picture turned ${Math.abs(turn).toFixed(2)}° ${turn > 0 ? "anticlockwise" : "clockwise"}: it is square now.`);
    this.picks = []; app.setTool("select");
  }
}

/** Move Picture: a point of the picture, then where it goes (a grid point or a corner of the drawing snaps). */
export class PictureMoveTool extends PictureTool {
  constructor(app) { super(app, "pictureMove", "Move Picture"); this.hint = "Click a point on the picture, then where it should go."; }
  prompt() { return this.picks.length ? "Click where that point should go." : "Move the picture: click a point on it (a corner of the building is best)."; }
  label(a, b) { return fmtMm(G.dist(a, b)); }
  down(c) {
    const app = this.app;
    if (!this.picks.length) { const r = this.picture(c); if (!r) return; this.pic = r.id; this.picks.push(c.pt); app.toolChanged(); return; }
    const a = this.picks[0], b = c.pt;
    app.commit("Move picture", doc => { const r = doc.refImages.find(x => x.id === this.pic); r.x += b.x - a.x; r.y += b.y - a.y; });
    this.picks = []; app.setTool("select");
  }
}

/** Wall Thickness from Picture: click both faces of a drawn wall; the nearest wall type (within 15 mm) is chosen, or a
 *  new one is made, and the Wall tool starts with it. */
export class PictureThicknessTool extends PictureTool {
  constructor(app) { super(app, "pictureThickness", "Wall Thickness from Picture"); this.hint = "Click one face of a drawn wall, then the other face."; }
  prompt() { return this.picks.length ? "Click the wall's other face." : "Measure a wall on the picture: click one of its faces."; }
  label(a, b) { return fmtMm(G.dist(a, b)); }
  async down(c) {
    const app = this.app;
    if (!this.picks.length) { if (!this.picture(c)) return; this.picks.push(c.pt); app.toolChanged(); return; }
    const t = Math.round(G.dist(this.picks[0], c.pt));
    this.picks = [];
    if (t < 50 || t > 1000) { app.toast(`That reads ${fmtMm(t)}: click the two faces of one wall (50 to 1,000 mm apart). Set the picture's scale first if it is not set.`, true); app.toolChanged(); return; }
    let type = app.doc.wallTypes.map(w => ({ w, d: Math.abs(w.thickness - t) })).sort((p, q) => p.d - q.d)[0];
    let typeId;
    if (type && type.d <= 15) { typeId = type.w.id; app.toast(`The wall is ${fmtMm(t)} thick: using "${type.w.name}".`); }
    else {
      const ok = await app.ask(`The wall is ${fmtMm(t)} thick. No wall type is within 15 mm of that. Make a new type, "Wall ${t} mm (from picture)"?`, "Make it");
      if (!ok) { app.toolChanged(); return; }
      typeId = `wt-pic${t}-${Date.now().toString(36).slice(-4)}`;
      app.commit("New wall type from picture", doc => { doc.wallTypes.push({ id: typeId, name: `Wall ${t} mm (from picture)`, thickness: t, core: t, function: t >= 200 ? "exterior" : "interior", color: "#e2ddd4" }); });
    }
    app.prefs.wall = { ...(app.prefs.wall || {}), typeId }; app.savePrefs();
    app.setTool("wall");
  }
}
