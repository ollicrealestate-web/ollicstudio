// Units (flats, shops) for a Buyer page, found from the model's rooms: first from the apartments the IFC groups rooms
// in (IfcZone: Revit's areas and zones), else from room names like "Flat 2B", "Apartment 3" or "Unit 4 Kitchen". Each unit
// gets its floor, bedrooms (rooms named bedroom, master or guest room) and area (its rooms' floor areas). Pure: works on
// plain room lists, so it is tested the same in the browser and in Node.

export const STATUSES = { available: "Available", reserved: "Reserved", sold: "Sold" };
const UNIT_WORDS = "flat|apartment|apt|unit|suite|shop|office|penthouse|duplex|studio|maisonette";
const UNIT_RE = new RegExp(`\\b(${UNIT_WORDS})\\.?\\s*(?:no\\.?\\s*)?([A-Za-z]?\\d+[A-Za-z]?|[A-Za-z]\\d*)\\b`, "i");
const BEDROOM = /\b(bed\s*room|bedroom|master(\s*bed)?|guest\s*room|en-?suite\s*bed|bed\s*\d)\b/i;
const NOT_BEDROOM = /\b(bath|shower|toilet|wc\b|wardrobe|closet|dressing|store)/i;

const title = w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
/** "flat 2b kitchen" -> "Flat 2B"; null when the words name no unit. */
export function unitKey(text) {
  const m = UNIT_RE.exec(String(text || ""));
  if (!m) return null;
  const word = m[1].toLowerCase() === "apt" ? "Apartment" : title(m[1]);
  return `${word} ${m[2].toUpperCase()}`;
}
export const isBedroom = r => { const t = `${r.longName || ""} ${r.name || ""}`; return BEDROOM.test(t) && !NOT_BEDROOM.test(t); };

/**
 * rooms: [{ id (GlobalId), name, longName, zones: [..], storey, area (m²) }]. storeys: storey names bottom to top.
 * Returns [{ id, name, floor, bedrooms, area, spaces: [ids], status: "available", price: null }], in floor then name order.
 * how: "zones" | "names" | "none".
 */
export function findUnits(rooms, storeys = []) {
  const groups = new Map();
  let how = "none";
  const zoned = rooms.filter(r => r.zones?.length);
  if (zoned.length) {
    how = "zones";
    for (const r of zoned) for (const z of r.zones) groups.set(z, [...(groups.get(z) || []), r]);
  } else {
    for (const r of rooms) {
      const k = unitKey(r.longName) || unitKey(r.name);
      if (k) groups.set(k, [...(groups.get(k) || []), r]);
    }
    if (groups.size) how = "names";
  }
  const order = s => { const i = storeys.indexOf(s); return i < 0 ? 999 : i; };
  const units = [...groups].map(([name, list]) => {
    const floors = new Map();
    for (const r of list) floors.set(r.storey, (floors.get(r.storey) || 0) + (r.area || 0) + 1e-6);
    const floor = [...floors].sort((a, b) => b[1] - a[1] || order(a[0]) - order(b[0]))[0][0] || null;
    const beds = list.filter(isBedroom).length;
    const area = +list.reduce((s, r) => s + (r.area || 0), 0).toFixed(1);
    return { id: slugId(name), name, floor, bedrooms: beds, area, spaces: list.map(r => r.id), status: "available", price: null };
  });
  units.sort((a, b) => order(a.floor) - order(b.floor) || a.name.localeCompare(b.name, undefined, { numeric: true }));
  return { how, units };
}
const slugId = name => "u-" + String(name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);

/** A unit made from rooms the owner picked: its floor, bedrooms and area worked out the same way. */
export function unitFromRooms(name, rooms, storeys = []) {
  const { units } = findUnits(rooms.map(r => ({ ...r, zones: [name] })), storeys);
  return units[0] ? { ...units[0], name } : null;
}

/** Money as the page shows it: ₦ 85,000,000 (or ₦ 85m with short). */
export function naira(n, { short = false } = {}) {
  if (n == null || !Number.isFinite(+n)) return "";
  const v = +n;
  if (short && v >= 1e6) return `₦${(v / 1e6).toLocaleString("en-NG", { maximumFractionDigits: 1 })}m`;
  return "₦" + v.toLocaleString("en-NG", { maximumFractionDigits: 0 });
}
