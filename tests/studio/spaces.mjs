// Test helper: adds rooms (IfcSpace, with a name and a long name) and apartments (IfcZone grouping rooms) to an IFC
// written by Ollic Sketch (IFC4, millimetres), as Revit exports them. rooms: [{ name, longName, storey: "Level 1",
// poly: [[x, y], ...] in mm on the plan, height (mm), zone }]. Returns the new IFC text.
export function addSpaces(text, rooms) {
  const lines = text.split("\n");
  let next = Math.max(...lines.map(l => +(l.match(/^#(\d+)=/)?.[1] || 0))) + 1;
  const storeyId = name => { const l = lines.find(x => x.includes("IFCBUILDINGSTOREY(") && x.includes(`'${name}'`)); return l && +l.match(/^#(\d+)=/)[1]; };
  const placementOf = id => +lines.find(x => x.startsWith(`#${id}=`)).match(/IFCBUILDINGSTOREY\('[^']*',[^,]*,'[^']*',[^,]*,[^,]*,#(\d+)/)[1];
  const guid = () => { const c = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$"; let s = ""; for (let i = 0; i < 22; i++) s += c[(i * 7 + next * 13 + i * next) % 64]; return s; };
  const add = body => { const id = next++; out.push(`#${id}=${body};`); return id; };
  const out = [];
  const byStorey = new Map(), byZone = new Map();
  const up = add("IFCDIRECTION((0.,0.,1.))");
  for (const r of rooms) {
    const st = storeyId(r.storey);
    if (!st) throw new Error(`no storey ${r.storey}`);
    const pts = r.poly.map(([x, y]) => add(`IFCCARTESIANPOINT((${x.toFixed(1)},${y.toFixed(1)}))`));
    const poly = add(`IFCPOLYLINE((${[...pts, pts[0]].map(p => "#" + p).join(",")}))`);
    const prof = add(`IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#${poly})`);
    const origin = add("IFCCARTESIANPOINT((0.,0.,0.))"), axis = add(`IFCAXIS2PLACEMENT3D(#${origin},$,$)`);
    const solid = add(`IFCEXTRUDEDAREASOLID(#${prof},#${axis},#${up},${(r.height || 2700).toFixed(1)})`);
    const rep = add(`IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#${solid}))`), shape = add(`IFCPRODUCTDEFINITIONSHAPE($,$,(#${rep}))`);
    const place = add(`IFCLOCALPLACEMENT(#${placementOf(st)},#2)`);
    const sp = add(`IFCSPACE('${guid()}',$,'${r.name}',$,$,#${place},#${shape},${r.longName ? `'${r.longName}'` : "$"},.ELEMENT.,.INTERNAL.,$)`);
    byStorey.set(st, [...(byStorey.get(st) || []), sp]);
    if (r.zone) byZone.set(r.zone, [...(byZone.get(r.zone) || []), sp]);
  }
  for (const [st, list] of byStorey) add(`IFCRELAGGREGATES('${guid()}',$,$,$,#${st},(${list.map(x => "#" + x).join(",")}))`);
  for (const [name, list] of byZone) {
    const z = add(`IFCZONE('${guid()}',$,'${name}',$,$,$)`);
    add(`IFCRELASSIGNSTOGROUP('${guid()}',$,$,$,(${list.map(x => "#" + x).join(",")}),$,#${z})`);
  }
  const end = lines.lastIndexOf("ENDSEC;");
  lines.splice(end, 0, ...out);
  return lines.join("\n");
}

/** A floor of flats: n flats side by side (each w by d mm) at x0, each with a living room, a kitchen and its bedrooms. */
export function flatsOn(storey, prefix, n, { x0 = 0, y0 = 0, w = 5000, d = 8000, bedrooms = [2, 1], zones = false, height = 2700 } = {}) {
  const rooms = [];
  for (let i = 0; i < n; i++) {
    const flat = `${prefix}${String.fromCharCode(65 + i)}`, x = x0 + i * w, beds = bedrooms[i % bedrooms.length];
    const unitName = zones ? `${flat}` : `Flat ${flat}`;
    const live = d * 0.5, bedD = (d - live) / Math.max(1, beds);
    const tag = s => (zones ? s : `Flat ${flat} ${s}`);
    rooms.push({ name: `${flat}-01`, longName: tag("Living room"), storey, height, zone: zones ? unitName : null, poly: [[x, y0], [x + w * 0.65, y0], [x + w * 0.65, y0 + live], [x, y0 + live]] });
    rooms.push({ name: `${flat}-02`, longName: tag("Kitchen"), storey, height, zone: zones ? unitName : null, poly: [[x + w * 0.65, y0], [x + w, y0], [x + w, y0 + live], [x + w * 0.65, y0 + live]] });
    for (let b = 0; b < beds; b++) rooms.push({ name: `${flat}-1${b}`, longName: tag(`Bedroom ${b + 1}`), storey, height, zone: zones ? unitName : null,
      poly: [[x, y0 + live + b * bedD], [x + w, y0 + live + b * bedD], [x + w, y0 + live + (b + 1) * bedD], [x, y0 + live + (b + 1) * bedD]] });
  }
  return rooms;
}
