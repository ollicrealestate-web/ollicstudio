// The Buyer page's floors and units: a list of floors (top to bottom); touching one lights it up (a glow at its level),
// fades the floors above so the floor plate shows, and shows its units as coloured shapes (green available, amber
// reserved, grey sold) with their names; touching a unit opens its card (floor plan drawn from the model, rooms with
// sizes, bedrooms, size, price when shown, and the buttons). Units and their status come from the page's public reply
// and are refreshed while the page is open.
import { naira, STATUSES } from "./units.js";

export const STATUS_COLOUR = { available: "#2fa35a", reserved: "#e0a020", sold: "#8b8f94" };

export function createFloors({ viewer, data, el, onUnit = () => {}, onFloor = () => {} }) {
  const e = viewer.engine(), THREE = e.THREE;
  const spaces = new Map(viewer.spaces().map(s => [s.id, s]));
  const levels = viewer.storeyLevels();
  let units = data.units || [], floor = null, layer = null, labels = [], raf = 0;
  const labelHost = el("div", { class: "bp-labels", "aria-hidden": "true" });
  e.host.append(labelHost);
  const brand = getComputedStyle(document.documentElement).getPropertyValue("--brand").trim() || "#d42127";

  const unitsOn = name => units.filter(u => u.floor === name);
  const boxes = new Map();
  /** A floor's footprint: its walls, slabs, columns and windows (not rooms, not the plot's paving), else the building's. */
  function floorBox(name) {
    if (boxes.has(name)) return boxes.get(name);
    const keep = new Set(["IfcWall", "IfcWallStandardCase", "IfcSlab", "IfcColumn", "IfcCurtainWall", "IfcWindow", "IfcDoor"]);
    const b = new THREE.Box3();
    for (const x of e.elements) if (x.userData.storey === name && keep.has(x.userData.ifcType)) b.expandByObject(x);
    const out = b.isEmpty() || (b.max.x - b.min.x) > (e.frame.max.x - e.frame.min.x) * 1.01 + 1 ? e.frame.clone() : b;
    boxes.set(name, out);
    return out;
  }
  const prettyFloor = name => name || "Floor";

  function clear() {
    if (layer) { e.scene.remove(layer); layer.traverse(o => { o.geometry?.dispose(); o.material?.dispose?.(); }); layer = null; }
    labels = []; labelHost.replaceChildren(); cancelAnimationFrame(raf);
  }
  /** The floor's units as shapes on the floor plate, a glow round the building at its level, and the units' names. */
  function show(name) { draw(name); if (name) aim(name); }
  function draw(name) {
    clear();
    floor = name;
    viewer.fadeAbove(name);
    onFloor(name);
    if (!name) { viewer.redraw(); return; }
    const lv = levels.find(l => l.name === name), y0 = lv ? lv.y : e.groundY;
    layer = new THREE.Group(); layer.name = "floor-highlight";
    // the glow: a band round this floor's own walls and slabs (not the whole plot)
    const b = floorBox(name), pad = 0.35, w = b.max.x - b.min.x + 2 * pad, d = b.max.z - b.min.z + 2 * pad, cx = (b.min.x + b.max.x) / 2, cz = (b.min.z + b.max.z) / 2;
    const glow = new THREE.MeshBasicMaterial({ color: brand, transparent: true, opacity: 0.85, depthTest: false });
    for (const [sx, sz, px, pz] of [[w, 0.12, cx, b.min.z - pad], [w, 0.12, cx, b.max.z + pad], [0.12, d, b.min.x - pad, cz], [0.12, d, b.max.x + pad, cz]]) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(sx, 0.18, sz), glow); m.position.set(px, y0 + 0.1, pz); m.renderOrder = 5; layer.add(m);
    }
    // the units
    for (const u of unitsOn(name)) {
      const tris = (u.spaces || []).map(id => spaces.get(id)).filter(Boolean);
      if (!tris.length) continue;
      const n = tris.reduce((s, t) => s + t.underside.length, 0), pos = new Float32Array(n);
      let o = 0, top = -Infinity, cx2 = 0, cz2 = 0, k = 0;
      for (const t of tris) { pos.set(t.underside, o); o += t.underside.length; top = Math.max(top, t.floorY); }
      for (let i = 0; i < pos.length; i += 3) { pos[i + 1] = top + 0.06; cx2 += pos[i]; cz2 += pos[i + 2]; k++; }
      const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      const mat = new THREE.MeshBasicMaterial({ color: STATUS_COLOUR[u.status] || "#4a90d9", transparent: true, opacity: 0.62, side: THREE.DoubleSide, depthWrite: false });
      const mesh = new THREE.Mesh(g, mat); mesh.userData.unit = u.id; mesh.renderOrder = 4; layer.add(mesh);
      const tag = el("button", { type: "button", class: `bp-unit-tag s-${u.status || "none"}`, "data-unit": u.id },
        el("b", {}, u.name), el("span", {}, [u.bedrooms ? `${u.bedrooms} bed` : null, u.area ? `${Math.round(u.area)} m²` : null, u.price ? naira(u.price, { short: true }) : null].filter(Boolean).join(" · ")));
      tag.onclick = () => onUnit(u);
      labelHost.append(tag);
      labels.push({ el: tag, at: new THREE.Vector3(cx2 / k, top + 0.4, cz2 / k) });
    }
    e.scene.add(layer);
    place();
    viewer.redraw();
  }
  /** The camera: looking down on the floor from the front, high enough to see every unit. */
  function aim(name) {
    const lv = levels.find(l => l.name === name), y0 = lv ? lv.y : e.groundY, b = floorBox(name), pad = 0.35;
    const w = b.max.x - b.min.x + 2 * pad, d = b.max.z - b.min.z + 2 * pad, cx = (b.min.x + b.max.x) / 2, cz = (b.min.z + b.max.z) / 2;
    const c = new THREE.Vector3(cx, y0, cz), size = Math.max(w, d), [fx, fz] = viewer.front.dir;
    const dir = new THREE.Vector3(fx * 0.55 + fz * 0.25, 1.15, fz * 0.55 - fx * 0.25).normalize();
    const dist = size / (2 * Math.tan((e.camera.fov * Math.PI) / 360)) * 1.25 / Math.min(1, e.camera.aspect || 1);
    viewer.showPose({ position: c.clone().addScaledVector(dir, dist).toArray(), target: c.toArray(), fov: e.camera.fov });
  }
  const v3 = new THREE.Vector3();
  function place() {
    raf = requestAnimationFrame(place);
    const W = e.host.clientWidth, H = e.host.clientHeight;
    for (const l of labels) {
      v3.copy(l.at).project(e.camera);
      const vis = v3.z < 1 && Math.abs(v3.x) < 1.1 && Math.abs(v3.y) < 1.1;
      l.el.style.display = vis ? "" : "none";
      if (vis) l.el.style.transform = `translate(-50%, -50%) translate(${((v3.x + 1) / 2) * W}px, ${((1 - v3.y) / 2) * H}px)`;
    }
  }
  /** Which unit is under a point of the page (the coloured shapes). */
  function unitAt(clientX, clientY) {
    if (!layer) return null;
    const r = e.renderer.domElement.getBoundingClientRect(), ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1), e.camera);
    const hit = ray.intersectObjects(layer.children.filter(m => m.userData.unit), false)[0];
    return hit ? units.find(u => u.id === hit.object.userData.unit) || null : null;
  }

  /** A unit's plan: its rooms' undersides seen from above, the front at the bottom, room names and sizes. */
  function plan(u, { width = 320, height = 240 } = {}) {
    const rooms = (u.spaces || []).map(id => spaces.get(id)).filter(Boolean);
    if (!rooms.length) return null;
    const [fx, fz] = viewer.front.dir, sx = -fz, sz = fx;   // on the plan: x along the front, y away from it (front at the bottom)
    const to = (x, z) => [x * sx + z * sz, -(x * fx + z * fz)];
    let mnx = Infinity, mny = Infinity, mxx = -Infinity, mxy = -Infinity;
    const polys = rooms.map(r => {
      const pts = [];
      for (let i = 0; i < r.underside.length; i += 3) { const p = to(r.underside[i], r.underside[i + 2]); pts.push(p); mnx = Math.min(mnx, p[0]); mny = Math.min(mny, p[1]); mxx = Math.max(mxx, p[0]); mxy = Math.max(mxy, p[1]); }
      return { r, pts };
    });
    const pad = 12, k = Math.min((width - 2 * pad) / Math.max(0.1, mxx - mnx), (height - 2 * pad) / Math.max(0.1, mxy - mny));
    const ox = (width - (mxx - mnx) * k) / 2, oy = (height - (mxy - mny) * k) / 2;    // centred
    const X = x => ox + (x - mnx) * k, Y = y => oy + (y - mny) * k;
    const NS = "http://www.w3.org/2000/svg", svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`); svg.setAttribute("role", "img"); svg.setAttribute("aria-label", `Floor plan of ${u.name}`);
    for (const { r, pts } of polys) {
      const path = document.createElementNS(NS, "path");
      let dpath = "";
      for (let i = 0; i < pts.length; i += 3) dpath += `M${X(pts[i][0]).toFixed(1)} ${Y(pts[i][1]).toFixed(1)}L${X(pts[i + 1][0]).toFixed(1)} ${Y(pts[i + 1][1]).toFixed(1)}L${X(pts[i + 2][0]).toFixed(1)} ${Y(pts[i + 2][1]).toFixed(1)}Z`;
      path.setAttribute("d", dpath); path.setAttribute("class", "bp-plan-room");
      svg.append(path);
      // the room's outline: the triangles' edges that are not shared with another triangle of the room
      const key = p => `${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`, edges = new Map();
      for (let i = 0; i < pts.length; i += 3) for (const [a, c] of [[pts[i], pts[i + 1]], [pts[i + 1], pts[i + 2]], [pts[i + 2], pts[i]]]) {
        const ka = key(a), kc = key(c), k2 = ka < kc ? ka + "|" + kc : kc + "|" + ka;
        edges.set(k2, edges.has(k2) ? null : [ka, kc]);
      }
      const outline = document.createElementNS(NS, "path");
      outline.setAttribute("d", [...edges.values()].filter(Boolean).map(([ka, kc]) => `M${ka.replace(",", " ")}L${kc.replace(",", " ")}`).join(""));
      outline.setAttribute("class", "bp-plan-wall");
      svg.append(outline);
      const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length, cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
      const t = document.createElementNS(NS, "text");
      t.setAttribute("x", X(cx).toFixed(1)); t.setAttribute("y", Y(cy).toFixed(1)); t.setAttribute("class", "bp-plan-label");
      t.textContent = roomName(r).replace(new RegExp(`^${u.name}\\s*[-–:]?\\s*`, "i"), "");
      svg.append(t);
    }
    return svg;
  }
  const roomName = r => r.longName || r.name || "Room";
  const roomsOf = u => (u.spaces || []).map(id => spaces.get(id)).filter(Boolean).map(r => ({ name: roomName(r).replace(new RegExp(`^${u.name}\\s*[-–:]?\\s*`, "i"), ""), area: r.area }));

  return {
    levels: levels.slice().reverse(),     // top first, as people read a building
    get floor() { return floor; },
    show, unitAt, plan, roomsOf, prettyFloor,
    counts(name) { const list = unitsOn(name); return { all: list.length, available: list.filter(u => u.status === "available").length }; },
    /** New units from the page's reply (status or price changed in the Studio): the floor shown is redrawn. */
    update(next) { units = next || []; if (floor) draw(floor); },
    get units() { return units; },
    statusName: s => STATUSES[s] || "",
  };
}
