// node --test source/test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { factsOf, openLibrary } from "./library.js";
import { assign, evaluate, grade, groupParts, hasShort, needsOf, plateRange } from "./match.js";
import { fetchLoaded, readLoaded } from "./spoolswitch.js";

let nextId = 1;
const spool = (material, colors, grams = 800, more = {}) => ({ id: nextId++, brand: "B", material, name: "", colors: [colors].flat(), grams, location: "", ...more });
const printer = (key, spools) => ({ key, name: key, slots: spools.map((s, i) => ({ key: `${key}-${i + 1}`, label: String(i + 1), spool: s, conflict: [] })) });
const f = (type, color, grams = 10) => ({ type, color, grams });
const model = (filaments, plates = []) => ({ files: [{ id: "f", name: "a.3mf", profile: { name: null, filaments, plates: plates.map((p, i) => ({ index: i + 1, name: null, filaments: p })) } }] });
const RED = "#E02020", BLACK = "#000000", WHITE = "#FFFFFF", BLUE = "#1040D0", GREEN = "#20A040";

test("material family and color both have to fit", () => {
  assert.equal(grade(f("PLA", RED), spool("PLA+ Matte", RED)).grade, "same");
  assert.equal(grade(f("PLA", RED), spool("PETG", RED)), null);
  assert.equal(grade(f("PLA", RED), spool("PLA", BLUE)), null);
  assert.equal(grade(f("PLA", BLACK), spool("PLA", "#202020"), "close").grade, "close");
  assert.equal(grade(f("PLA", BLACK), spool("PLA", "#202020"), "same"), null);
  assert.equal(grade(f("PLA", RED), spool("PLA", BLUE), "any").grade, "any");
});
test("no color in Spoolman never counts as a color; an empty spool never counts; nor does a dual-color one unless any will do", () => {
  assert.equal(grade(f("PLA", WHITE), spool("PLA", [])), null);
  assert.equal(grade(f("PLA", RED), spool("PLA", RED, 0)), null);
  assert.equal(grade(f("PLA", RED), spool("PLA", [RED, BLUE])), null);
  assert.equal(grade(f("PLA", RED), spool("PLA", [RED, BLUE]), "any").grade, "any");
});
test("two needed colors never share one slot", () => {
  const p = printer("A", [spool("PLA", BLACK), spool("PLA", RED)]);
  const rows = assign(needsOf([f("PLA", BLACK), f("PLA", "#181818")]), p.slots);
  assert.equal(rows.filter((r) => r.pick).length, 1);
});
test("gives up a nearer color when that fits more filaments", () => {
  // Slot 1 suits both needs, slot 2 only the first.
  const p = printer("A", [spool("PLA", "#101010"), spool("PLA", BLACK)]);
  const rows = assign(needsOf([f("PLA", "#080808"), f("PLA", "#1C1C1C")]), p.slots);
  assert.ok(rows.every((r) => r.pick));
  assert.notEqual(rows[0].pick.slot.key, rows[1].pick.slot.key);
});
test("of two spools the same color, the one with enough left", () => {
  const p = printer("A", [spool("PLA", RED, 5), spool("PLA", RED, 500)]);
  const r = evaluate(model([f("PLA", RED, 50)]), { printers: [p], shelf: [] });
  assert.equal(r.parts[0].rows[0].pick.slot.label, "2");
  assert.equal(hasShort(r), false);
});
test("colors on different printers don't add up to ready", () => {
  const a = printer("A", [spool("PLA", RED)]), b = printer("B", [spool("PLA", BLUE)]);
  assert.equal(evaluate(model([f("PLA", RED), f("PLA", BLUE)]), { printers: [a, b], shelf: [] }).status, "tooMany");
  const c = printer("C", [spool("PLA", RED), null]);
  assert.equal(evaluate(model([f("PLA", RED), f("PLA", BLUE)]), { printers: [c, b], shelf: [] }).swaps[0].inSlot.printer.key, "B");
});
test("but plates may go to different printers", () => {
  const a = printer("A", [spool("PLA", RED), null]), b = printer("B", [spool("PLA", BLUE), null]);
  const r = evaluate(model([f("PLA", RED), f("PLA", BLUE)], [[f("PLA", RED)], [f("PLA", BLUE)]]), { printers: [a, b], shelf: [] });
  assert.equal(r.status, "ready");
  assert.deepEqual(r.parts.map((p) => p.printer.key), ["A", "B"]);
});
test("one swap: names a shelf spool and a slot the print doesn't use, an empty one first", () => {
  const p = printer("A", [spool("PLA", RED), spool("PLA", GREEN), null]);
  const blue = spool("PLA", BLUE);
  const r = evaluate(model([f("PLA", RED), f("PLA", BLUE)]), { printers: [p], shelf: [spool("PETG", BLUE), blue] });
  assert.equal(r.status, "swap");
  assert.equal(r.swaps[0].spool.id, blue.id);
  assert.equal(r.swaps[0].slot.label, "3");
  assert.equal(evaluate(model([f("PLA", RED), f("PLA", BLUE)]), { printers: [p], shelf: [] }).status, "missing");
});
test("one shelf spool isn't promised to two filaments", () => {
  const p = printer("A", [null, null]);
  const r = evaluate(model([f("PLA", BLACK), f("PLA", "#101010")]), { printers: [p], shelf: [spool("PLA", BLACK)] });
  assert.equal(r.status, "missing");
});
test("plates that together use more than is left are flagged", () => {
  const p = printer("A", [spool("PLA", RED, 60)]);
  const plates = [[f("PLA", RED, 50)], [f("PLA", RED, 50)]];
  assert.ok(hasShort(evaluate(model([f("PLA", RED, 100)], plates), { printers: [p], shelf: [] })));
});
test("the best profile wins, and no filaments is unknown", () => {
  const p = printer("A", [spool("PLA", RED)]);
  const two = { files: [...model([f("PLA", BLUE)]).files, { ...model([f("PLA", RED)]).files[0], id: "red" }] };
  assert.equal(evaluate(two, { printers: [p], shelf: [] }).file.id, "red");
  assert.equal(evaluate({ files: [] }, { printers: [p], shelf: [] }).status, "unknown");
  assert.equal(evaluate(two, { printers: [], shelf: [] }).status, "unknown");
});

const state = { printers: [{ name: "Q2", alias: "Q2", slots: [{ key: "Q2-1", label: "1", spool: { id: 7 }, conflict: null }, { key: "Q2-2", label: "2", spool: null, conflict: [8, 9] }] }] };
const exported = { source: "spoolswitch", spools: [7, 8, 9, 10].map((id) => ({ id, brand: "X", material: "PLA", name: "n", colors: ["#ff0000"], remaining_g: 99.6, location: "" })) };
test("SpoolSwitch's answers join up; disputed spools count nowhere", () => {
  const { printers, shelf } = readLoaded(state, exported);
  assert.equal(printers[0].slots[0].spool.grams, 100);
  assert.equal(printers[0].slots[1].spool, null);
  assert.deepEqual(shelf.map((s) => s.id), [10]);
  assert.throws(() => readLoaded({}, exported));
});
test("falls back to the next address", async () => {
  const store = new Map();
  const tp = { storage: { get: async (k) => store.get(k), set: async (k, v) => void store.set(k, v) },
    fetch: async (u) => { if (u.startsWith("http://lan")) throw new Error("no"); return { ok: true, text: async () => JSON.stringify(u.endsWith("state") ? state : exported) }; } };
  assert.equal((await fetchLoaded(tp, ["http://lan", "https://pub"])).base, "https://pub");
  await assert.rejects(fetchLoaded(tp, []), /No SpoolSwitch address/);
});

function fakeThingport(count) {
  const store = new Map();
  const lib = Array.from({ length: count }, (_, i) => ({ id: `m${i}`, name: `M${i}`, thumbnail: null, files: [{ id: `f${i}`, name: i % 2 ? "a.stl" : "a.3mf", size: 1, profile: null }] }));
  const calls = { get: 0 };
  return { store, lib, calls, thingport: {
    storage: { get: async (k) => structuredClone(store.get(k)), set: async (k, v) => void store.set(k, structuredClone(v)), keys: async () => [...store.keys()], remove: async (k) => void store.delete(k) },
    models: { list: async ({ limit, offset }) => ({ models: lib.slice(offset, offset + limit), hasMore: offset + limit < lib.length }),
      get: async (id) => { calls.get++; const m = lib.find((x) => x.id === id); return { ...m, files: m.files.map((x) => ({ ...x, profile: m.dark ? null : { name: "p", filaments: [f("PLA", RED)], plates: [] } })) }; } },
    api: async (path) => { const m = lib.find((x) => path.includes(`/${x.id}/`)); if (path.endsWith("/fill")) return { ok: true, json: async () => ({ pending: true, filling: true }) }; m.dark = false; return { ok: true, json: async () => ({ pending: false, filling: false }) }; },
  } };
}
test("reads each 3MF model once, then only what changed, past one page", async () => {
  const x = fakeThingport(450);
  const first = openLibrary(x.thingport);
  await first.update();
  assert.equal(x.calls.get, 225);
  assert.equal(first.models().length, 450);
  const again = openLibrary(x.thingport); // a new window
  await again.update();
  assert.equal(x.calls.get, 225);
  x.lib[0].files[0].size = 2;
  x.lib.pop();
  await again.update();
  assert.equal(x.calls.get, 226);
  assert.equal(again.models()[0].files.length, 1);
});
test("a model whose profile wasn't read yet is found once Thingport reads it", async () => {
  const x = fakeThingport(1);
  x.lib[0].dark = true;
  const lib = openLibrary(x.thingport);
  await lib.update();
  assert.equal(lib.unread().length, 1);
  assert.deepEqual(await lib.readMissing({ wait: 0 }), { found: 1, done: 1 });
  assert.equal(lib.unread().length, 0);
});
test("a large library's index is split under the storage limit", async () => {
  const x = fakeThingport(4000);
  for (const m of x.lib) m.files = Array.from({ length: 3 }, (_, i) => ({ id: `${m.id}-${i}`, name: `${"n".repeat(150)}.3mf`, size: 1, profile: null }));
  await openLibrary(x.thingport).update();
  const sizes = [...x.store.values()].map((v) => JSON.stringify(v).length);
  assert.ok(sizes.length > 1 && Math.max(...sizes) < 1_000_000);
});

test("every plate says which other printers could take it", () => {
  const a = printer("A", [spool("PLA", RED), spool("PLA", BLUE)]), b = printer("B", [spool("PLA", BLUE), null]);
  const r = evaluate(model([f("PLA", RED), f("PLA", BLUE)], [[f("PLA", RED)], [f("PLA", BLUE)], [f("PLA", BLUE)]]), { printers: [a, b], shelf: [] });
  assert.equal(r.status, "ready");
  assert.deepEqual(r.parts.map((p) => [p.printer.key, p.also.map((x) => x.key)]), [["A", []], ["A", ["B"]], ["A", ["B"]]]);
  assert.deepEqual(groupParts(r.parts).map((g) => g.plates), [[1], [2, 3]]);
});
test("a plate goes to another printer rather than run a spool out", () => {
  const a = printer("A", [spool("PLA", RED, 60)]), b = printer("B", [spool("PLA", RED, 900)]);
  const r = evaluate(model([f("PLA", RED, 100)], [[f("PLA", RED, 50)], [f("PLA", RED, 50)]]), { printers: [a, b], shelf: [] });
  assert.equal(hasShort(r), false);
});
test("one spool loaded once serves every plate that needs it, beside plates printing elsewhere", () => {
  const a = printer("A", [spool("PLA", RED), spool("PLA", WHITE)]), b = printer("B", [spool("ABS", BLACK), null]);
  const blue = spool("PLA", BLUE);
  const plates = [[f("ABS", BLACK)], [f("PLA", RED), f("PLA", BLUE)], [f("PLA", BLUE)]];
  const r = evaluate(model([f("ABS", BLACK), f("PLA", RED), f("PLA", BLUE)], plates), { printers: [a, b], shelf: [blue] });
  assert.equal(r.status, "swap");
  assert.equal(r.swaps.length, 1);
  assert.equal(r.swaps[0].slot.key, "A-2");
  assert.deepEqual(r.parts.map((p) => p.printer.key), ["B", "A", "A"]);
});
test("a slot another plate uses is swapped only after that plate, and it says so", () => {
  const p = printer("A", [spool("PLA", RED)]);
  const r = evaluate(model([f("PLA", RED), f("PLA", BLUE)], [[f("PLA", RED)], [f("PLA", BLUE)]]), { printers: [p], shelf: [spool("PLA", BLUE)] });
  assert.equal(r.status, "swap");
  assert.deepEqual(r.swaps[0].after, [1]);
});
test("the inventory: exact before close, shelf before another printer, others offered", () => {
  const near = spool("PLA", "#202020"), exact = spool("PLA", BLACK), a = printer("A", [spool("PLA", RED), null]);
  const want = model([f("PLA", RED), f("PLA", BLACK)]);
  let r = evaluate(want, { printers: [a], shelf: [near, exact] });
  assert.equal(r.swaps[0].spool.id, exact.id);
  assert.deepEqual(r.swaps[0].others.map((o) => [o.spool.id, o.grade]), [[near.id, "close"]]);
  r = evaluate(want, { printers: [a], shelf: [near] });
  assert.equal(r.swaps[0].grade, "close");
  assert.equal(evaluate(want, { printers: [a], shelf: [near], mode: "same" }).status, "missing");
  // In a printer that's switched off in the tool: still in the inventory.
  const b = printer("B", [exact]);
  r = evaluate(want, { printers: [a], inventory: [a, b], shelf: [near] });
  assert.equal(r.swaps[0].inSlot.printer.key, "B");
  assert.deepEqual(r.parts.map((p) => p.printer.key), ["A"]);
});
test("a filament nobody has, on several plates, is one gap", () => {
  const p = printer("A", [spool("PLA", RED), null]);
  const r = evaluate(model([f("PLA", BLUE)], [[f("PLA", BLUE)], [f("PLA", BLUE)]]), { printers: [p], shelf: [] });
  assert.equal(r.status, "missing");
  assert.equal(r.swaps.length, 1);
});
test("plates whose filaments aren't said are flagged, and ranges are short", () => {
  const p = printer("A", [spool("PLA", RED)]);
  assert.equal(evaluate(model([f("PLA", RED)], [[], []]), { printers: [p], shelf: [] }).blindPlates, 2);
  assert.equal(plateRange([5, 1, 2, 3]), "1-3, 5");
});
test("a big library is quick to work through", () => {
  const colors = [RED, BLACK, WHITE, BLUE, GREEN, "#FFD700", "#7B3FA0", "#FF7A1A"];
  const ps = ["A", "B", "C", "D"].map((k, i) => printer(k, [0, 1, 2, 3].map((j) => spool("PLA", colors[(i * 2 + j) % 8]))));
  const shelf = Array.from({ length: 170 }, (_, i) => spool(i % 3 ? "PLA" : "PETG", colors[i % 8]));
  const plates = [0, 1, 2, 3, 4, 5].map((i) => [f("PLA", colors[i]), f("PLA", colors[(i * 3 + 1) % 8]), f("PLA", colors[(i + 5) % 8])]);
  const m = model(colors.map((c) => f("PLA", c)), plates);
  const from = performance.now();
  for (let i = 0; i < 500; i += 1) evaluate(m, { printers: ps, shelf });
  const ms = performance.now() - from;
  console.log(`# 500 six-plate models: ${Math.round(ms)} ms`);
  assert.ok(ms < 5000);
});
