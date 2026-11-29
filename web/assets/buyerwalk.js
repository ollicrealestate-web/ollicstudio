// The Buyer page's walk: Enter takes the buyer in through the front door; from there, room to room. Each room has a
// standing spot (the most open place in it, eyes 1.6 m above its floor, facing its longest view). Rooms are joined
// through their doors (and where two rooms are open to each other); going to a room glides along that way, a path
// checked clear of walls at knee, chest and eye height. Where no clear way exists (another floor, a room with no door)
// the view fades across instead, so the camera never passes through a wall. A small plan shows the floor's rooms
// and where the buyer stands and looks; tapping a room on it goes there.
import { SOLID_FOR_WALKING } from "./viewer.js";
import { drawPlan } from "./buyerplan.js";

const FLOOR_TYPES = new Set(["IfcSlab", "IfcCovering", "IfcFooting"]);
const STEP_OUT = 0.7;          // how far either side of a door the way passes (m)
const SPEED = 1.8;             // gliding speed (m/s)

export function createWalk({ viewer, el, onRoom = () => {}, onMove = () => {} }) {
  const e = viewer.engine(), THREE = e.THREE;
  const rooms = viewer.spaces().filter(s => s.underside.length >= 9).map(s => ({ ...s, label: s.longName || s.name || "Room" }));
  const byId = new Map(rooms.map(r => [r.id, r]));
  const solids = e.elements.filter(o => SOLID_FOR_WALKING.has(o.userData.ifcType));
  const floorsOf = e.elements.filter(o => FLOOR_TYPES.has(o.userData.ifcType));
  const doors = e.elements.filter(o => o.userData.ifcType === "IfcDoor");
  const ray = new THREE.Raycaster(), down = new THREE.Vector3(0, -1, 0);
  const boxOf = new Map();
  const box = o => { if (!boxOf.has(o)) boxOf.set(o, new THREE.Box3().setFromObject(o)); return boxOf.get(o); };
  for (const r of rooms) {   // the room's extent on the plan
    let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    for (let i = 0; i < r.underside.length; i += 3) { a = Math.min(a, r.underside[i]); c = Math.max(c, r.underside[i]); b = Math.min(b, r.underside[i + 2]); d = Math.max(d, r.underside[i + 2]); }
    r.min = [a, b]; r.max = [c, d];
  }

  // ------------------------------------------------------------------ where things are
  /** Is (x, z) on the room's floor (inside one of its underside triangles)? */
  function inside(r, x, z) {
    if (x < r.min[0] - 1e-3 || x > r.max[0] + 1e-3 || z < r.min[1] - 1e-3 || z > r.max[1] + 1e-3) return false;
    const u = r.underside;
    for (let i = 0; i < u.length; i += 9) {
      const ax = u[i], az = u[i + 2], bx = u[i + 3], bz = u[i + 5], cx = u[i + 6], cz = u[i + 8];
      const d1 = (x - bx) * (az - bz) - (ax - bx) * (z - bz), d2 = (x - cx) * (bz - cz) - (bx - cx) * (z - cz), d3 = (x - ax) * (cz - az) - (cx - ax) * (z - az);
      if (!((d1 < -1e-9 || d2 < -1e-9 || d3 < -1e-9) && (d1 > 1e-9 || d2 > 1e-9 || d3 > 1e-9))) return true;
    }
    return false;
  }
  /** The room a point stands in (its feet at y). */
  function roomAt(x, y, z) {
    let best = null;
    for (const r of rooms) if (y > r.floorY - 0.4 && y < r.top - 0.2 && inside(r, x, z) && (!best || r.floorY > best.floorY)) best = r;
    return best;
  }
  /** The parts that could stand in the way near a room (its floor's height, around its extent). */
  function solidsNear(minX, minZ, maxX, maxZ, y) {
    return solids.filter(o => { const b = box(o); return b.max.y > y + 0.2 && b.min.y < y + 2.2 && b.max.x > minX - 1 && b.min.x < maxX + 1 && b.max.z > minZ - 1 && b.min.z < maxZ + 1; });
  }
  /** The floor underfoot at (x, z), near the height y (a slab or a floor finish), else y. */
  function floorAt(x, y, z) {
    ray.set(new THREE.Vector3(x, y + 0.9, z), down); ray.far = 1.4;
    const hit = ray.intersectObjects(floorsOf, false).find(h => h.face && Math.abs(h.face.normal.y) > 0.7);
    ray.far = Infinity;
    return hit ? hit.point.y : y;
  }
  /** Is the straight way from a to b (x, z) clear for a person (knee, chest and eye height; a body's width)? */
  function clear(a, b, feet, list) {
    const dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz);
    if (len < 1e-3) return true;
    const dir = new THREE.Vector3(dx / len, 0, dz / len), side = [-dir.z, dir.x];
    for (const h of [0.45, 1.2, 1.65]) for (const off of [-0.22, 0, 0.22]) {
      ray.set(new THREE.Vector3(a[0] + side[0] * off, feet + h, a[1] + side[1] * off), dir); ray.far = len;
      if (ray.intersectObjects(list, false).length) { ray.far = Infinity; return false; }
    }
    ray.far = Infinity;
    return true;
  }

  // ------------------------------------------------------------------ each room's standing spot
  const DIRS = Array.from({ length: 16 }, (_, i) => { const a = (i / 16) * Math.PI * 2; return { yaw: a, v: new THREE.Vector3(-Math.sin(a), 0, -Math.cos(a)) }; });
  function spotOf(r) {
    if (r.spot) return r.spot;
    const list = solidsNear(r.min[0], r.min[1], r.max[0], r.max[1], r.floorY);
    const seen = [...list, ...doors];   // a closed door ends the view (it does not end the way)
    const w = r.max[0] - r.min[0], d = r.max[1] - r.min[1], n = Math.max(5, Math.min(11, Math.ceil(Math.max(w, d) / 0.5)));
    const cx = r.centre[0], cz = r.centre[2];
    let best = null;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const x = r.min[0] + w * (0.06 + (0.88 * i) / (n - 1)), z = r.min[1] + d * (0.06 + (0.88 * j) / (n - 1));
      if (!inside(r, x, z)) continue;
      const feet = floorAt(x, r.floorY, z), eye = new THREE.Vector3(x, feet + 1.2, z);
      const dist = DIRS.map(D => { ray.set(eye, D.v); ray.far = 12; const h = ray.intersectObjects(seen, false)[0]; return h ? h.distance : 12; });
      const room = Math.min(...dist);
      if (room < 0.3) continue;
      const score = Math.min(room, 1.6) - 0.12 * Math.hypot(x - cx, z - cz);
      if (!best || score > best.score) {
        best = { score, x, z, feet, dist };
      }
    }
    // a room too small to score (a cupboard): its middle, if it is on its floor
    if (!best) {
      const x = inside(r, cx, cz) ? cx : r.underside[0], z = inside(r, cx, cz) ? cz : r.underside[2];
      best = { score: 0, x, z, feet: floorAt(x, r.floorY, z), yaw: 0 };
    }
    if (best.dist) {
      // face the widest open view: the most room across a cone as wide as the screen's view (not one long diagonal)
      const d = best.dist; let far = -1, k0 = 0;
      for (let k = 0; k < 16; k++) { let s = 0; for (let j = -2; j <= 2; j++) s += Math.min(d[(k + j + 16) % 16], 10) * (j ? 1 : 1.5); if (s > far) { far = s; k0 = k; } }
      best.yaw = DIRS[k0].yaw;
      // then step back towards the wall behind, to see more of the room (staying 0.6 m off it, and in the room)
      const back = d[(k0 + 8) % 16], v = DIRS[k0].v, step = Math.max(0, Math.min(back - 0.6, Math.max(r.max[0] - r.min[0], r.max[1] - r.min[1]) * 0.4));
      for (let f = 1; f >= 0.2; f -= 0.2) {
        const x = best.x - v.x * step * f, z = best.z - v.z * step * f;
        if (inside(r, x, z)) { best.x = x; best.z = z; best.feet = floorAt(x, r.floorY, z); break; }
      }
      delete best.dist;
    }
    r.spot = best;
    return best;
  }

  // ------------------------------------------------------------------ the ways between rooms: doors, and open rooms
  let graph = null, entrances = [];
  function build() {
    if (graph) return graph;
    graph = new Map(rooms.map(r => [r.id, []]));
    const link = (a, b, via) => {
      const sa = spotOf(a), sb = spotOf(b), feet = Math.min(sa.feet, sb.feet);
      const pts = [[sa.x, sa.z], ...via, [sb.x, sb.z]];
      const mnx = Math.min(...pts.map(p => p[0])), mxx = Math.max(...pts.map(p => p[0])), mnz = Math.min(...pts.map(p => p[1])), mxz = Math.max(...pts.map(p => p[1]));
      const list = solidsNear(mnx, mnz, mxx, mxz, feet);
      for (let i = 1; i < pts.length; i++) if (!clear(pts[i - 1], pts[i], feet, list)) return false;
      let len = 0; for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      graph.get(a.id).push({ to: b.id, via, len }); graph.get(b.id).push({ to: a.id, via: via.slice().reverse(), len });
      return true;
    };
    // doors: the rooms on either side
    for (const o of e.elements) {
      if (o.userData.ifcType !== "IfcDoor") continue;
      const b = box(o), c = b.getCenter(new THREE.Vector3()), sx = b.max.x - b.min.x, sz = b.max.z - b.min.z;
      const n = sx < sz ? [1, 0] : [0, 1], y = b.min.y + 0.3;
      const p1 = [c.x + n[0] * STEP_OUT, c.z + n[1] * STEP_OUT], p2 = [c.x - n[0] * STEP_OUT, c.z - n[1] * STEP_OUT];
      const r1 = roomAt(p1[0], y, p1[1]), r2 = roomAt(p2[0], y, p2[1]);
      if (r1 && r2 && r1 !== r2) link(r1, r2, [p1, [c.x, c.z], p2]);
      else if (r1 && !r2) entrances.push({ room: r1, door: [c.x, c.z], out: [-n[0], -n[1]], y: b.min.y });
      else if (r2 && !r1) entrances.push({ room: r2, door: [c.x, c.z], out: [n[0], n[1]], y: b.min.y });
    }
    // rooms open to each other (no wall between their spots), side by side on the same floor
    for (let i = 0; i < rooms.length; i++) for (let j = i + 1; j < rooms.length; j++) {
      const a = rooms[i], b = rooms[j];
      if (Math.abs(a.floorY - b.floorY) > 0.3 || graph.get(a.id).some(x => x.to === b.id)) continue;
      if (a.min[0] > b.max[0] + 0.6 || b.min[0] > a.max[0] + 0.6 || a.min[1] > b.max[1] + 0.6 || b.min[1] > a.max[1] + 0.6) continue;
      link(a, b, []);
    }
    return graph;
  }
  /** The shortest clear way from one room to another, through doors: the points to pass, or null. */
  function way(from, to) {
    const g = build(), dist = new Map([[from.id, 0]]), prev = new Map(), open = new Set([from.id]);
    while (open.size) {
      let cur = null; for (const id of open) if (cur === null || dist.get(id) < dist.get(cur)) cur = id;
      open.delete(cur);
      if (cur === to.id) break;
      for (const x of g.get(cur)) {
        const d = dist.get(cur) + x.len;
        if (d < (dist.get(x.to) ?? Infinity)) { dist.set(x.to, d); prev.set(x.to, { from: cur, via: x.via }); open.add(x.to); }
      }
    }
    if (!prev.has(to.id) && from !== to) return null;
    const legs = []; let id = to.id;
    while (id !== from.id) { const p = prev.get(id); legs.unshift(...p.via, [spotOf(byId.get(id)).x, spotOf(byId.get(id)).z]); id = p.from; }
    return legs;
  }

  // ------------------------------------------------------------------ moving
  let busy = false, glide = null, here = null, trace = [], last = null;
  const fade = el("div", { class: "bp-fade", "aria-hidden": "true" });
  e.host.append(fade);
  const wait = ms => new Promise(res => setTimeout(res, ms));
  async function fadeTo(fn) {
    fade.classList.add("on"); await wait(240);
    fn(); await wait(60);
    fade.classList.remove("on"); await wait(240);
  }
  const standAtSpot = r => { const s = spotOf(r); viewer.standAt(s.x, s.feet, s.z, s.yaw, -0.06); };
  const angleTo = (a, b) => { let d = b - a; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return d; };
  /** Glides along points (x, z) at the given feet height, turning to look where it goes, ending facing endYaw. */
  function glideAlong(pts, feet, endYaw) {
    return new Promise(done => {
      const segs = []; let total = 0;
      for (let i = 1; i < pts.length; i++) { const l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); segs.push(l); total += l; }
      const ms = Math.max(700, Math.min(8000, (total / SPEED) * 1000)), t0 = performance.now();
      const pointAt = s => {
        s = Math.max(0, Math.min(total, s));
        for (let i = 0; i < segs.length; i++) { if (s <= segs[i] || i === segs.length - 1) { const k = segs[i] ? Math.min(1, s / segs[i]) : 1; return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * k, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * k]; } s -= segs[i]; }
        return pts[pts.length - 1];
      };
      let yaw = viewer.look.yaw;
      // the doors on the way: their leaves fade while the walker passes (a door is opened, not walked through)
      const opened = [];
      for (const o of doors) {
        const b = box(o).clone().expandByScalar(0.3);
        if (b.max.y < feet || b.min.y > feet + 2.2) continue;
        let on = false;
        for (let i = 1; i < pts.length && !on; i++) for (let k = 0; k <= 10 && !on; k++) {
          const x = pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * k / 10, z = pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * k / 10;
          on = x > b.min.x && x < b.max.x && z > b.min.z && z < b.max.z;
        }
        if (on) { opened.push([o, o.material]); const m = o.material.clone(); m.transparent = true; m.opacity = 0.18; m.depthWrite = false; o.material = m; }
      }
      const shut = () => { for (const [o, m] of opened) { o.material.dispose(); o.material = m; } opened.length = 0; viewer.redraw(); };
      glide = { stop: () => { glide = null; shut(); done(false); } };
      trace = [];
      // a slow phone draws few frames: a frame never goes past the next corner of the way, so each jump stays on it
      const ends = []; { let c = 0; for (const l of segs) ends.push(c += l); }
      let sNow = 0;
      const step = now => {
        if (!glide) return;
        const k = Math.min(1, (now - t0) / ms), ease = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
        const corner = ends.find(x => x > sNow + 1e-6) ?? total;
        sNow = Math.min(ease * total, corner);
        const s = sNow, last = k >= 1 && s >= total - 1e-6;
        const p = pointAt(s), ahead = pointAt(s + 1.0);
        const want = Math.hypot(ahead[0] - p[0], ahead[1] - p[1]) > 0.05 ? Math.atan2(-(ahead[0] - p[0]), -(ahead[1] - p[1])) : endYaw;
        const target = k > 0.8 ? endYaw : want;
        yaw += angleTo(yaw, target) * (last ? 1 : 0.12);
        viewer.standAt(p[0], feet, p[1], last ? endYaw : yaw, -0.05);
        trace.push([p[0], feet + viewer.look.eye, p[1]]);
        if (last) { glide = null; shut(); done(true); } else requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  }
  /** Goes to a room: gliding through the doors when there is a clear way, else fading across. */
  async function go(r) {
    if (typeof r === "string") r = byId.get(r);
    if (!r || busy) return null;
    busy = true; glide?.stop();
    try {
      const s = spotOf(r), cam = e.camera.position, feetNow = viewer.mode === "walk" ? viewer.look.feet : null;
      const from = feetNow !== null ? roomAt(cam.x, feetNow + 0.1, cam.z) : null;
      let pts = null;
      if (from && Math.abs(from.floorY - r.floorY) < 0.3) {
        const legs = from === r ? [[s.x, s.z]] : way(from, r);
        if (legs) {
          const first = [cam.x, cam.z], fs = spotOf(from);
          const list = solidsNear(Math.min(first[0], fs.x), Math.min(first[1], fs.z), Math.max(first[0], fs.x), Math.max(first[1], fs.z), feetNow);
          // from where the buyer stands: straight on if clear, else by the room's own spot
          if (clear(first, legs[0], feetNow, solidsNear(Math.min(first[0], legs[0][0]), Math.min(first[1], legs[0][1]), Math.max(first[0], legs[0][0]), Math.max(first[1], legs[0][1]), feetNow))) pts = [first, ...legs];
          else if (clear(first, [fs.x, fs.z], feetNow, list)) pts = [first, [fs.x, fs.z], ...legs];
        }
      }
      if (pts) { last = { how: "glide", to: r.id }; await glideAlong(pts, s.feet, s.yaw); }
      else { last = { how: "fade", to: r.id }; trace = []; await fadeTo(() => standAtSpot(r)); }
      update(true);
      return last;
    } finally { busy = false; }
  }
  /** In through the front door: a moment outside it, then a glide in to the room it opens into. */
  async function enter() {
    if (!rooms.length) {
      // no rooms in the model (a sketch, or an IFC exported without them): in at the most open spot of a typical floor,
      // to walk freely (the walls stop the walker)
      busy = true;
      try { trace = []; await fadeTo(() => viewer.walkTo()); last = { how: "fade", to: null, entered: true }; return last; }
      finally { busy = false; }
    }
    build();
    const [fx, fz] = viewer.front.dir;
    const ent = entrances.slice().sort((a, b) => (b.door[0] * fx + b.door[1] * fz) - (a.door[0] * fx + a.door[1] * fz))[0];
    if (ent) {
      const s = spotOf(ent.room), outside = [ent.door[0] + ent.out[0] * 2.2, ent.door[1] + ent.out[1] * 2.2], inside1 = [ent.door[0] - ent.out[0] * STEP_OUT, ent.door[1] - ent.out[1] * STEP_OUT];
      const pts = [outside, ent.door, inside1, [s.x, s.z]];
      const list = solidsNear(Math.min(...pts.map(p => p[0])), Math.min(...pts.map(p => p[1])), Math.max(...pts.map(p => p[0])), Math.max(...pts.map(p => p[1])), s.feet);
      if (pts.every((p, i) => !i || clear(pts[i - 1], p, s.feet, list))) {
        busy = true;
        try {
          const feetOut = floorAt(outside[0], ent.y, outside[1]);
          await fadeTo(() => viewer.standAt(outside[0], Math.max(feetOut, s.feet), outside[1], Math.atan2(ent.out[0], ent.out[1]), -0.05));
          last = { how: "glide", to: ent.room.id, entered: true };
          await glideAlong(pts, s.feet, s.yaw);
          update(true);
          return last;
        } finally { busy = false; }
      }
    }
    // no front door with a clear way in: the main room (a living room if named so, else the largest on the lowest floor)
    const low = Math.min(...rooms.map(r => r.floorY)), first = rooms.filter(r => r.floorY < low + 0.3);
    const main = first.reduce((a, b) => ((/living|lounge|sitting|family|parlou?r/i.test(b.label) ? 3 : 1) * b.area > (/living|lounge|sitting|family|parlou?r/i.test(a.label) ? 3 : 1) * a.area ? b : a), first[0]);
    if (!main) return null;
    busy = true;
    try { last = { how: "fade", to: main.id, entered: true }; trace = []; await fadeTo(() => standAtSpot(main)); update(true); return last; }
    finally { busy = false; }
  }

  // ------------------------------------------------------------------ ceilings: each room's own, at its height
  // (white and plain, as a finished room has, instead of the underside of the floor above in its floor's material)
  let ceilings = null;
  function addCeilings() {
    if (ceilings) return;
    ceilings = new THREE.Group(); ceilings.name = "ceilings";
    // a ceiling is lit from below (the room's light bounced off the floor and walls): a soft glow of its own stands in
    const mat = new THREE.MeshStandardMaterial({ color: "#f3f1ec", roughness: 0.92, metalness: 0, emissive: "#e9e6df", emissiveIntensity: 0.55 });
    for (const r of rooms) {
      if (!(r.top > r.floorY + 2)) continue;
      const pos = r.underside.slice();
      for (let i = 1; i < pos.length; i += 3) pos[i] = r.top - 0.005;
      const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(pos, 3)); g.computeVertexNormals();
      ceilings.add(new THREE.Mesh(g, mat));
    }
    e.scene.add(ceilings); viewer.redraw();
  }
  function removeCeilings() {
    if (!ceilings) return;
    e.scene.remove(ceilings); ceilings.traverse(o => o.geometry?.dispose()); ceilings.children[0]?.material.dispose(); ceilings = null; viewer.redraw();
  }

  // ------------------------------------------------------------------ the mini plan: the floor's rooms, you are here
  const planBox = el("div", { class: "bp-mini", hidden: "" });
  let plan = null, planFloor = null, you = null;
  function drawMini(floorName) {
    planFloor = floorName;
    const list = rooms.filter(r => r.storey === floorName);
    plan = drawPlan(list, viewer.front.dir, { width: 168, height: 168, pad: 8, label: () => "", title: `Plan of ${floorName || "this floor"}: tap a room to go there` });
    planBox.replaceChildren();
    if (!plan) return;
    for (const g of plan.svg.querySelectorAll("g[data-room]")) {
      const r = byId.get(g.getAttribute("data-room"));
      g.setAttribute("role", "button"); g.setAttribute("tabindex", "0"); g.setAttribute("aria-label", `Go to ${r.label}`);
      g.addEventListener("click", () => go(r));
      g.addEventListener("keydown", ev => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); go(r); } });
    }
    const NS = "http://www.w3.org/2000/svg";
    you = document.createElementNS(NS, "g"); you.setAttribute("class", "bp-you");
    const cone = document.createElementNS(NS, "path"); cone.setAttribute("d", "M0 0L-9 -20A22 22 0 0 1 9 -20Z"); cone.setAttribute("class", "bp-you-cone");
    const dot = document.createElementNS(NS, "circle"); dot.setAttribute("r", "4.5"); dot.setAttribute("class", "bp-you-dot");
    you.append(cone, dot); plan.svg.append(you);
    planBox.append(el("div", { class: "bp-mini-floor" }, floorName || ""), plan.svg);
  }
  let raf = 0, at = 0;
  function update(now = false) {
    const t = performance.now();
    if (!now && t - at < 200) return;
    at = t;
    const cam = e.camera.position, feet = viewer.look.feet;
    const r = roomAt(cam.x, feet + 0.1, cam.z);
    if (r !== here) { here = r; onRoom(r); }
    const floor = r?.storey ?? planFloor;
    if (rooms.length && (floor !== planFloor || !plan)) drawMini(floor);
    if (plan && you) {
      const [px, py] = plan.at(cam.x, cam.z), yaw = viewer.look.yaw, [dx, dy] = plan.dirOf(-Math.sin(yaw), -Math.cos(yaw));
      const ang = (Math.atan2(dx, -dy) * 180) / Math.PI;
      you.setAttribute("transform", `translate(${px.toFixed(1)} ${py.toFixed(1)}) rotate(${ang.toFixed(1)})`);
      for (const g of plan.svg.querySelectorAll("g[data-room]")) g.classList.toggle("here", g.getAttribute("data-room") === r?.id);
    }
    onMove();
  }
  /** Walking on a tall phone screen: a wider view, so a room is seen across, not as a slit (at least 57 degrees across). */
  function fitView() {
    const c = e.camera, a = c.aspect || 1, want = a >= 1 ? 70 : Math.min(100, Math.max(70, (2 * Math.atan(Math.tan(Math.PI / 6) / a) * 180) / Math.PI));
    if (Math.abs(c.fov - want) > 0.5) { c.fov = want; c.updateProjectionMatrix(); viewer.redraw(); }
  }
  function loop() { raf = requestAnimationFrame(loop); if (viewer.mode === "walk") { fitView(); update(); } }

  return {
    rooms,
    get here() { return here; },
    get busy() { return busy; },
    get last() { return last; },
    get trace() { return trace; },
    /** The doors whose leaves are faded now (while passing). */
    get openDoors() { return doors.filter(o => o.material.transparent && o.material.opacity < 0.5).length; },
    get entrances() { build(); return entrances; },
    planBox,
    roomAt, inside, spotOf, way,
    enter: async () => { planBox.hidden = !rooms.length; addCeilings(); cancelAnimationFrame(raf); loop(); return enter(); },
    get ceilings() { return ceilings; },
    go,
    stop() { glide?.stop(); },
    leave() { glide?.stop(); cancelAnimationFrame(raf); planBox.hidden = true; here = null; viewer.hold(0, 0); removeCeilings(); },
  };
}
