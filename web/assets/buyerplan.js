// A plan drawn from the model's rooms (their undersides seen from above), the building's front at the bottom: each room
// filled, its outline drawn (the edges its triangles do not share), and its name. Used by the unit card and by the
// walking mini plan. Returns the drawing and how to put a model point (x, z) on it.
const NS = "http://www.w3.org/2000/svg";

export function drawPlan(rooms, front, { width = 320, height = 240, pad = 12, label = r => r.longName || r.name || "Room", title = "Floor plan" } = {}) {
  if (!rooms.length) return null;
  const [fx, fz] = front, sx = -fz, sz = fx;   // on the plan: x along the front, y away from it (front at the bottom)
  const to = (x, z) => [x * sx + z * sz, -(x * fx + z * fz)];
  let mnx = Infinity, mny = Infinity, mxx = -Infinity, mxy = -Infinity;
  const polys = rooms.map(r => {
    const pts = [];
    for (let i = 0; i < r.underside.length; i += 3) {
      const p = to(r.underside[i], r.underside[i + 2]); pts.push(p);
      mnx = Math.min(mnx, p[0]); mny = Math.min(mny, p[1]); mxx = Math.max(mxx, p[0]); mxy = Math.max(mxy, p[1]);
    }
    return { r, pts };
  });
  const k = Math.min((width - 2 * pad) / Math.max(0.1, mxx - mnx), (height - 2 * pad) / Math.max(0.1, mxy - mny));
  const ox = (width - (mxx - mnx) * k) / 2, oy = (height - (mxy - mny) * k) / 2;    // centred
  const X = x => ox + (x - mnx) * k, Y = y => oy + (y - mny) * k;
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`); svg.setAttribute("role", "img"); svg.setAttribute("aria-label", title);
  const f = v => v.toFixed(1);
  for (const { r, pts } of polys) {
    const g = document.createElementNS(NS, "g");
    g.setAttribute("data-room", r.id ?? "");
    const fill = document.createElementNS(NS, "path");
    let d = "";
    for (let i = 0; i < pts.length; i += 3) d += `M${f(X(pts[i][0]))} ${f(Y(pts[i][1]))}L${f(X(pts[i + 1][0]))} ${f(Y(pts[i + 1][1]))}L${f(X(pts[i + 2][0]))} ${f(Y(pts[i + 2][1]))}Z`;
    fill.setAttribute("d", d); fill.setAttribute("class", "bp-plan-room");
    g.append(fill);
    // the outline: the triangles' edges that are not shared with another triangle of the room
    const key = p => `${f(X(p[0]))} ${f(Y(p[1]))}`, edges = new Map();
    for (let i = 0; i < pts.length; i += 3) for (const [a, c] of [[pts[i], pts[i + 1]], [pts[i + 1], pts[i + 2]], [pts[i + 2], pts[i]]]) {
      const ka = key(a), kc = key(c), kk = ka < kc ? ka + "|" + kc : kc + "|" + ka;
      edges.set(kk, edges.has(kk) ? null : [ka, kc]);
    }
    const line = document.createElementNS(NS, "path");
    line.setAttribute("d", [...edges.values()].filter(Boolean).map(([a, c]) => `M${a}L${c}`).join(""));
    line.setAttribute("class", "bp-plan-wall");
    g.append(line);
    const text = label(r);
    if (text) {
      const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length, cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
      const t = document.createElementNS(NS, "text");
      t.setAttribute("x", f(X(cx))); t.setAttribute("y", f(Y(cy))); t.setAttribute("class", "bp-plan-label");
      t.textContent = text;
      g.append(t);
    }
    svg.append(g);
  }
  /** A model point (x, z) on the drawing, and a model direction (dx, dz) as a drawing direction. */
  const at = (x, z) => { const p = to(x, z); return [X(p[0]), Y(p[1])]; };
  const dirOf = (dx, dz) => [dx * sx + dz * sz, -(dx * fx + dz * fz)];
  return { svg, at, dirOf, scale: k };
}
