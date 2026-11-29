// Units from rooms: by the IFC's apartment groups, else by room names; floor, bedrooms and area.
import { test } from "node:test";
import assert from "node:assert/strict";
import { findUnits, unitKey, isBedroom, unitFromRooms, naira } from "../../web/assets/units.js";

const R = (id, name, longName, storey, area, zones = []) => ({ id, name, longName, storey, area, zones });

test("unit names are read from room names", () => {
  assert.equal(unitKey("Flat 2b Kitchen"), "Flat 2B");
  assert.equal(unitKey("APARTMENT 3 - Living"), "Apartment 3");
  assert.equal(unitKey("Apt. 12A Bedroom 1"), "Apartment 12A");
  assert.equal(unitKey("Unit no. 4"), "Unit 4");
  assert.equal(unitKey("Shop B2"), "Shop B2");
  assert.equal(unitKey("Living room"), null);
  assert.equal(unitKey("Bedroom 2"), null);
});

test("bedrooms are counted, bathrooms are not", () => {
  for (const n of ["Bedroom 1", "Master bedroom", "Guest room", "BED 2", "Master"]) assert.ok(isBedroom({ longName: n }), n);
  for (const n of ["Master bathroom", "Bedroom wardrobe", "Living room", "Kitchen", "Toilet"]) assert.ok(!isBedroom({ longName: n }), n);
});

test("units from room names: floor, bedrooms and area", () => {
  const rooms = [R("a", "101", "Flat 1A Living room", "Ground", 22.5), R("b", "102", "Flat 1A Bedroom 1", "Ground", 14), R("c", "103", "Flat 1A Bedroom 2", "Ground", 12.25),
    R("d", "104", "Flat 1B Living room", "Ground", 20), R("e", "105", "Flat 1B Bedroom", "Ground", 13), R("f", "201", "Flat 2A Living", "First", 22.5), R("g", "001", "Lobby", "Ground", 30)];
  const { how, units } = findUnits(rooms, ["Ground", "First"]);
  assert.equal(how, "names");
  assert.deepEqual(units.map(u => [u.name, u.floor, u.bedrooms, u.area, u.spaces.length, u.status]),
    [["Flat 1A", "Ground", 2, 48.8, 3, "available"], ["Flat 1B", "Ground", 1, 33, 2, "available"], ["Flat 2A", "First", 0, 22.5, 1, "available"]]);
});

test("the IFC's apartment groups win over names", () => {
  const rooms = [R("a", "1", "Living", "L1", 20, ["Apartment North"]), R("b", "2", "Bedroom 1", "L1", 12, ["Apartment North"]), R("c", "3", "Flat 9Z Kitchen", "L1", 8)];
  const { how, units } = findUnits(rooms, ["L1"]);
  assert.equal(how, "zones");
  assert.deepEqual(units.map(u => [u.name, u.bedrooms, u.area]), [["Apartment North", 1, 32]]);
});

test("nothing to find, and a unit picked by the owner", () => {
  assert.deepEqual(findUnits([R("a", "1", "Living", "L1", 20)], ["L1"]), { how: "none", units: [] });
  const u = unitFromRooms("Penthouse", [R("a", "1", "Living", "L5", 40), R("b", "2", "Master bedroom", "L5", 20), R("c", "3", "Bedroom 2", "L5", 15)], ["L5"]);
  assert.deepEqual([u.name, u.floor, u.bedrooms, u.area, u.spaces], ["Penthouse", "L5", 2, 75, ["a", "b", "c"]]);
});

test("prices in naira", () => {
  assert.equal(naira(85000000), "₦85,000,000");
  assert.equal(naira(85500000, { short: true }), "₦85.5m");
  assert.equal(naira(null), "");
});
