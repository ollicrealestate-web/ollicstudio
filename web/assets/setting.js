// The setting round a building on a Buyer page: a few light 3D pieces placed round the building's footprint, by its
// front: the road in front, pavements, trees, parked cars, and low buildings or water in the distance. Never a copy
// of a real place. Kinds: "street" (a city street and a side road at one corner), "estate" (a quiet estate road lined
// with trees, houses across it), "garden" (lawn, hedges and trees all round), "waterfront" (a promenade and water
// across the road), "plain" (the ground only). The same setting always looks the same (seeded from the building's size).
import * as THREE from "three";
import { materialLook, addMetricUVs } from "./materials/look.js";

export const SETTINGS = {
  street: "City street",
  estate: "Estate road with trees",
  garden: "Garden",
  waterfront: "Waterfront",
  plain: "Plain ground",
};

function seeded(seed) {
  let a = seed >>> 0;
  return () => { a += 0x6d2b79f5; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/**
 * kind: one of SETTINGS. box: the building's Box3 (metres, y up). groundY: the ground's height. front: [x, z], the way
 * the front faces (out of the building). quality: the viewer's material quality. Returns a THREE.Group.
 */
export function buildSetting(kind, { box, groundY, front = [0, 1], quality = "high" }) {
  const g = new THREE.Group();
  g.name = "setting";
  if (!SETTINGS[kind] || kind === "plain" || box.isEmpty()) return g;
  const centre = box.getCenter(new THREE.Vector3());
  const f = new THREE.Vector2(front[0], front[1]).normalize(), s = new THREE.Vector2(-f.y, f.x);   // out of the front, and along it
  const half = v => (Math.abs(v.x) * (box.max.x - box.min.x) + Math.abs(v.y) * (box.max.z - box.min.z)) / 2;
  const hf = half(f), hs = half(s), height = box.max.y - groundY;
  const rnd = seeded(Math.round(hf * 1000 + hs * 31 + height * 7));
  // a point by its distance out of the front (a) and along the front (b), at a height
  const at = (a, b, y = 0) => new THREE.Vector3(centre.x + f.x * a + s.x * b, groundY + y, centre.z + f.y * a + s.y * b);
  const yaw = Math.atan2(s.x, s.y);   // turns a piece built along +z to run along the front

  const look = (id, fallback) => materialLook(id, { quality }) || new THREE.MeshStandardMaterial({ color: fallback, roughness: 0.9 });
  const asphalt = look("mt-asphalt", "#3d3f42"), paving = look("mt-paving-interlock", "#a8a196");
  // a flat strip on the ground: across (out of the front) by along (the front's way); pieces' local x runs out of
  // the front and local z along it, once turned by yaw
  const strip = (a, b, width, length, y, mat) => {
    const geo = new THREE.PlaneGeometry(width, length);
    geo.rotateX(-Math.PI / 2);
    addMetricUVs(geo);
    const m = new THREE.Mesh(geo, mat);
    m.position.copy(at(a, b, y)); m.rotation.y = yaw; m.receiveShadow = true;
    g.add(m);
    return m;
  };

  const setback = Math.max(5, Math.min(12, hf * 0.6)), roadW = kind === "street" ? 9 : 7, walk = 2.6;
  const roadA = hf + setback + walk + roadW / 2;   // the road's middle, out of the front
  const length = Math.max(220, (hs + hf) * 8);
  const trees = [], palms = [], cars = [], blocks = [];

  if (kind !== "garden") {
    strip(roadA, 0, roadW, length, 0.01, asphalt);
    strip(hf + setback + walk / 2, 0, walk, length, 0.12, paving);                  // the near pavement
    strip(roadA + roadW / 2 + walk / 2, 0, walk, length, 0.12, paving);             // the far one
    // the front drive, from the building to the road
    strip(hf + (setback) / 2, 0, setback, Math.max(6, Math.min(hs * 1.2, 14)), 0.02, paving);
    // lane markings
    const dash = new THREE.MeshBasicMaterial({ color: "#e9e6dc" });
    for (let b = -length / 2 + 3; b < length / 2; b += 9) strip(roadA, b, 0.15, 3, 0.02, dash);
    // parked cars along the far kerb, and one or two on the near side away from the drive
    for (let b = -length / 2 + 10; b < length / 2 - 10; b += 7 + rnd() * 9) if (rnd() < 0.45) cars.push({ a: roadA + roadW / 2 - 1.2, b, turn: rnd() < 0.5 ? 0 : Math.PI });
    for (let b = hs + 6; b < hs + 40; b += 12) if (rnd() < 0.5) cars.push({ a: roadA - roadW / 2 + 1.2, b: rnd() < 0.5 ? b : -b, turn: 0 });
  }

  if (kind === "street") {
    // a side road at the right-hand corner, running back past the building
    const sideB = hs + setback + walk + roadW / 2;
    const geo = new THREE.PlaneGeometry(roadW, length / 1.6); geo.rotateX(-Math.PI / 2); addMetricUVs(geo);
    const side = new THREE.Mesh(geo, asphalt);
    side.position.copy(at(roadA - length / 3.2 - roadW / 2, sideB, 0.011)); side.rotation.y = Math.atan2(f.x, f.y); side.receiveShadow = true;
    g.add(side);
    // street trees on both pavements, clear of the building's face
    for (let b = -length / 2 + 6; b < length / 2; b += 11) {
      if (Math.abs(b) > hs + 16) trees.push({ a: hf + setback + walk / 2, b, h: 7 + rnd() * 3 });
      trees.push({ a: roadA + roadW / 2 + walk / 2, b: b + 4, h: 7 + rnd() * 3 });
    }
    // city blocks: across the road and behind, low enough not to crowd the building
    for (let i = 0; i < 26; i++) {
      const ring = rnd() < 0.5;
      const a = ring ? roadA + roadW / 2 + walk + 10 + rnd() * 60 : -(hf + 25 + rnd() * 80);
      const b = (rnd() - 0.5) * length * 0.8;
      if (!ring && Math.abs(b) < hs + 6) continue;
      blocks.push({ a, b, w: 12 + rnd() * 18, d: 12 + rnd() * 14, h: Math.min(height * (0.5 + rnd() * 0.9), 45) });
    }
  }
  if (kind === "estate" || kind === "waterfront") {
    for (let b = -length / 2 + 5; b < length / 2; b += 9) {
      if (Math.abs(b) > hs + 16) (rnd() < 0.5 ? palms : trees).push({ a: hf + setback + walk / 2, b, h: 6 + rnd() * 3 });
      if (kind === "estate") (rnd() < 0.4 ? palms : trees).push({ a: roadA + roadW / 2 + walk / 2, b: b + 3, h: 6 + rnd() * 4 });
    }
  }
  if (kind === "estate") {
    // houses across the road, set back behind their walls, and a few behind the building
    for (let b = -length / 2 + 14; b < length / 2 - 10; b += 20 + rnd() * 6) blocks.push({ a: roadA + roadW / 2 + walk + 12 + rnd() * 4, b, w: 12 + rnd() * 4, d: 10 + rnd() * 3, h: 6.5 + rnd() * 3, roof: true });
    for (let i = 0; i < 10; i++) { const b = (rnd() - 0.5) * length * 0.7; if (Math.abs(b) > hs + 8) blocks.push({ a: -(hf + 14 + rnd() * 30), b, w: 12 + rnd() * 4, d: 10 + rnd() * 3, h: 6.5 + rnd() * 3, roof: true }); }
    for (let i = 0; i < 24; i++) trees.push({ a: -(hf + 8 + rnd() * 60), b: (rnd() - 0.5) * length * 0.8, h: 6 + rnd() * 5 });
  }
  if (kind === "waterfront") {
    // a promenade across the road, then water out to the horizon
    const promA = roadA + roadW / 2 + walk + 4;
    strip(promA, 0, 8, length, 0.12, paving);
    const water = new THREE.MeshStandardMaterial({ color: "#2f6f86", roughness: 0.08, metalness: 0.1, envMapIntensity: 1.2 });
    const wGeo = new THREE.PlaneGeometry(900, length * 3); wGeo.rotateX(-Math.PI / 2);
    const w = new THREE.Mesh(wGeo, water);
    w.position.copy(at(promA + 4 + 450, 0, -0.35)); w.rotation.y = yaw; w.receiveShadow = true;
    g.add(w);
    // the promenade's railing
    const rail = new THREE.MeshStandardMaterial({ color: "#d9d9d6", roughness: 0.4, metalness: 0.6 });
    const rGeo = new THREE.BoxGeometry(0.06, 0.06, length); const r = new THREE.Mesh(rGeo, rail);
    r.position.copy(at(promA + 3.9, 0, 1.05)); r.rotation.y = yaw; g.add(r);
    for (let b = -length / 2; b < length / 2; b += 2.5) { const p = new THREE.Mesh(new THREE.BoxGeometry(0.05, 1.05, 0.05), rail); p.position.copy(at(promA + 3.9, b, 0.52)); g.add(p); }
    for (let b = -length / 2 + 8; b < length / 2; b += 16) palms.push({ a: promA - 2.8, b, h: 7 + rnd() * 3 });
    for (let i = 0; i < 12; i++) { const b = (rnd() - 0.5) * length * 0.7; if (Math.abs(b) > hs + 8) blocks.push({ a: -(hf + 20 + rnd() * 50), b, w: 14 + rnd() * 10, d: 12 + rnd() * 8, h: Math.min(height * (0.6 + rnd() * 0.8), 40) }); }
  }
  if (kind === "garden") {
    // a lawn with clipped hedges round the plot (open at the front), a path in, and trees round it
    const hedge = new THREE.MeshStandardMaterial({ color: "#3e5a2c", roughness: 0.95 });
    const plotF = hf + 10, plotS = hs + 10, plotB = hf + 14;
    const box = (a, b, w, d, h, mat) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat); m.position.copy(at(a, b, h / 2)); m.rotation.y = yaw; m.castShadow = m.receiveShadow = true; g.add(m); };
    box((plotF - plotB) / 2, plotS, plotF + plotB, 1, 1.2, hedge);      // the sides
    box((plotF - plotB) / 2, -plotS, plotF + plotB, 1, 1.2, hedge);
    box(-plotB, 0, 1, plotS * 2, 1.2, hedge);                          // the back
    box(plotF, (plotS + 1.5) / 2, 1, plotS - 1.5, 1.2, hedge);         // the front, open in the middle for the path
    box(plotF, -(plotS + 1.5) / 2, 1, plotS - 1.5, 1.2, hedge);
    strip(hf + (plotF - hf) / 2, 0, plotF - hf, 2.4, 0.02, paving);
    for (let i = 0; i < 18; i++) {
      const t = rnd() * Math.PI * 2, r = 1 + rnd() * 0.25;
      const a = Math.cos(t) * (plotF + 6) * r, b = Math.sin(t) * (plotS + 6) * r;
      if (a > -hf && Math.abs(b) < hs + 6 + Math.max(0, a)) continue;   // keep the front and the front corners clear
      (rnd() < 0.3 ? palms : trees).push({ a, b, h: 6 + rnd() * 5 });
    }
  }

  // trees: a trunk and a rounded crown; palms: a tall thin trunk and a flat crown (instanced: cheap on phones)
  const trunkMat = new THREE.MeshStandardMaterial({ color: "#5b4636", roughness: 1 });
  const leafMats = [new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.9, flatShading: true })];
  const forest = (list, trunkGeo, crownGeo, crownY, crownScale) => {
    if (!list.length) return;
    const trunk = new THREE.InstancedMesh(trunkGeo, trunkMat, list.length), crown = new THREE.InstancedMesh(crownGeo, leafMats[0], list.length);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), c = new THREE.Color();
    list.forEach((t, i) => {
      const p = at(t.a, t.b), k = t.h / 8;
      m.compose(p.clone().setY(p.y + 4 * k * crownY.trunk), q, sc.set(k, k, k)); trunk.setMatrixAt(i, m);
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rnd() * Math.PI * 2);
      m.compose(p.clone().setY(p.y + 8 * k * crownY.crown), q, sc.set(k * crownScale[0], k * crownScale[1], k * crownScale[0])); crown.setMatrixAt(i, m);
      crown.setColorAt(i, c.set(["#6f9a45", "#7fa84f", "#5f8a3c", "#8aaf57"][Math.floor(rnd() * 4)]));
      q.identity();
    });
    for (const x of [trunk, crown]) { x.castShadow = true; x.receiveShadow = true; g.add(x); }
  };
  forest(trees, new THREE.CylinderGeometry(0.18, 0.28, 8, 6), new THREE.IcosahedronGeometry(2.6, 1), { trunk: 0.5, crown: 0.82 }, [1, 0.9]);
  forest(palms, new THREE.CylinderGeometry(0.14, 0.22, 8, 6), new THREE.IcosahedronGeometry(2.4, 1), { trunk: 0.5, crown: 1.0 }, [1.25, 0.35]);

  // cars: a body and a cabin, in quiet colours
  if (cars.length) {
    const colours = ["#e8e8e6", "#1d1f22", "#8a8f96", "#3b4c63", "#7a2026", "#c8c3b8"];
    const body = new THREE.InstancedMesh(new THREE.BoxGeometry(1.8, 0.8, 4.4), new THREE.MeshStandardMaterial({ roughness: 0.3, metalness: 0.5 }), cars.length);
    const cabin = new THREE.InstancedMesh(new THREE.BoxGeometry(1.6, 0.62, 2.3), new THREE.MeshStandardMaterial({ color: "#20262c", roughness: 0.15, metalness: 0.3 }), cars.length);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1), c = new THREE.Color();
    cars.forEach((car, i) => {
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw + car.turn);
      m.compose(at(car.a, car.b, 0.55), q, one); body.setMatrixAt(i, m);
      m.compose(at(car.a, car.b, 1.25), q, one); cabin.setMatrixAt(i, m);
      body.setColorAt(i, c.set(colours[Math.floor(rnd() * colours.length)]));
    });
    for (const x of [body, cabin]) { x.castShadow = true; g.add(x); }
  }
  // the low buildings in the distance: plain, light, so the building stays the subject
  if (blocks.length) {
    const wall = new THREE.MeshStandardMaterial({ color: "#d9d4ca", roughness: 0.9 }), roofMat = new THREE.MeshStandardMaterial({ color: "#6e5a4a", roughness: 0.85 });
    for (const k of blocks) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(k.w, k.h, k.d), wall);
      m.position.copy(at(k.a, k.b, k.h / 2)); m.rotation.y = yaw; m.castShadow = m.receiveShadow = true; g.add(m);
      if (k.roof) {
        const r = new THREE.Mesh(new THREE.ConeGeometry(Math.max(k.w, k.d) * 0.72, 2.6, 4, 1), roofMat);
        r.position.copy(at(k.a, k.b, k.h + 1.3)); r.rotation.y = yaw + Math.PI / 4; r.scale.set(k.w / Math.max(k.w, k.d), 1, k.d / Math.max(k.w, k.d));
        r.castShadow = true; g.add(r);
      }
    }
  }
  g.userData.counts = { trees: trees.length, palms: palms.length, cars: cars.length, blocks: blocks.length };
  return g;
}
