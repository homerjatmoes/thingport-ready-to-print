// node --test source/test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import zlib from "node:zlib";
import { bucketOf, colourDistance, nameOf } from "./colour.js";
import { applyEdit, changesOf, editFrom, readEdits, rowsOf } from "./edits.js";
import { byColor, colorsOf, plateWith } from "./bycolor.js";
import { openZip, paintSlot, readThreeMf, recolor } from "./threemf.js";
import { distance } from "./match.js";
import { CLEAR, paintDistance, paintOf, paintText, readPaint } from "./paint.js";
import { factsOf, openLibrary } from "./library.js";
import { assign, evaluate, grade, groupParts, hasShort, needsOf, plateRange } from "./match.js";
import { fetchLoaded, readLoaded, undercolored } from "./spoolswitch.js";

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

test("by color: exact, close, other and none", () => {
  const files = (...filaments) => model(filaments);
  assert.equal(byColor(files(f("PLA", RED), f("PLA", BLACK)), [RED]).status, "same");
  const close = byColor(files(f("PLA", "#35B560"), f("PLA", BLACK)), ["#00AE42"]);
  assert.ok(["same", "close"].includes(close.status));
  assert.equal(byColor(files(f("PLA", "#202020")), [BLACK]).status, "close");
  assert.equal(byColor(files(f("PLA", BLUE)), [RED]).status, null);
  assert.equal(byColor({ files: [] }, [RED]).status, "none");
  assert.equal(byColor(files(f("PLA", null)), [RED]).status, "none");
  assert.equal(byColor(files(f("PETG", RED)), [RED], { material: "PLA" }).status, null);
  assert.equal(byColor(files(f("PETG", null)), [RED], { material: "PLA" }).status, null);
});
test("by several colors: any, or each with a filament of its own", () => {
  const m = model([f("PLA", RED), f("PLA", BLACK)]);
  assert.equal(byColor(m, [RED, BLUE]).status, "same");
  assert.equal(byColor(m, [RED, BLUE], { all: true }).status, null);
  assert.equal(byColor(m, [RED, "#202020"], { all: true }).status, "close");
  assert.equal(byColor(m, [BLACK, "#080808"], { all: true }).status, null);
});
test("the inventory's colors once each, and the plate a color is on", () => {
  assert.deepEqual(colorsOf([spool("PLA", RED), spool("PETG", RED), spool("PLA", [])]).map((c) => [c.hex, c.spools.length]), [[RED, 2]]);
  assert.equal(plateWith(model([], [[f("PLA", RED)], [f("PLA", BLUE)]]).files[0].profile, needsOf([f("PLA", BLUE)])[0]), 2);
  assert.equal(plateWith({ plates: [] }, { key: "x" }), null);
});

/** A zip of these files, packed. */
function zip(files) {
  const parts = [], central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text), data = zlib.deflateRawSync(raw), n = Buffer.from(name);
    const head = Buffer.alloc(30), entry = Buffer.alloc(46);
    head.writeUInt32LE(0x04034b50); head.writeUInt16LE(8, 8); head.writeUInt32LE(data.length, 18); head.writeUInt32LE(raw.length, 22); head.writeUInt16LE(n.length, 26);
    entry.writeUInt32LE(0x02014b50); entry.writeUInt16LE(8, 10); entry.writeUInt32LE(data.length, 20); entry.writeUInt32LE(raw.length, 24); entry.writeUInt16LE(n.length, 28); entry.writeUInt32LE(offset, 42);
    parts.push(head, n, data); central.push(entry, n);
    offset += 30 + n.length + data.length;
  }
  const dir = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  const all = Buffer.concat([...parts, dir, end]);
  return all.buffer.slice(all.byteOffset, all.byteOffset + all.length);
}
const TRI = (paint = "") => `<mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/><triangle v1="0" v2="2" v3="1"${paint}/></triangles></mesh>`;
const project = {
  "_rels/.rels": '<Relationships><Relationship Target="/3D/3dmodel.model" Id="r" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>',
  "3D/3dmodel.model": `<model><resources><object id="1" type="model"><components><component p:path="/3D/Objects/a.model" objectid="5" transform="1 0 0 0 1 0 0 0 1 10 0 0"/><component p:path="/3D/Objects/a.model" objectid="6"/></components></object><object id="2" type="model">${TRI(' paint_color="8"')}</object></resources><build><item objectid="1" transform="0 1 0 -1 0 0 0 0 1 0 0 5"/><item objectid="2"/></build></model>`,
  "3D/Objects/a.model": `<model><resources><object id="5" type="model">${TRI()}</object><object id="6" type="model">${TRI()}</object></resources></model>`,
  "Metadata/project_settings.config": JSON.stringify({ filament_colour: ["#E02020FF", "#000000", "#1040D0"] }),
  "Metadata/model_settings.config": `<config><object id="1"><metadata key="extruder" value="1"/><part id="5" subtype="normal_part"><metadata key="extruder" value="3"/></part><part id="6" subtype="modifier_part"><metadata key="extruder" value="2"/></part></object><object id="2"><metadata key="extruder" value="1"/></object><plate><metadata key="plater_id" value="1"/><model_instance><metadata key="object_id" value="1"/></model_instance></plate><plate><metadata key="plater_id" value="2"/><model_instance><metadata key="object_id" value="2"/></model_instance></plate></config>`,
};
test("a 3MF's triangles come out by filament, in place, modifiers left out", async () => {
  const { palette, parts } = await readThreeMf(zip(project));
  assert.deepEqual(palette, [RED, BLACK, BLUE]);
  const bySlot = new Map(parts.map((part) => [part.slot, part.positions]));
  assert.deepEqual([...bySlot.keys()].toSorted(), [0, 1, 2]); // the object's, the painted triangle's, the part's
  // The part moves 10 along x, then its item turns that to y and lifts it 5.
  assert.deepEqual([...bySlot.get(2).slice(0, 3)], [0, 10, 5]);
  assert.equal(bySlot.get(2).length, 18);
  assert.deepEqual(new Map(parts.map((part) => [part.slot, part.plate])).get(2), 1);
});
test("one plate on its own", async () => {
  const { parts } = await readThreeMf(zip(project), 2);
  assert.deepEqual(parts.map((part) => part.slot).toSorted(), [0, 1]);
});
test("a file's own color groups", async () => {
  const xml = `<model><resources><m:colorgroup id="9"><m:color color="#20A040FF"/><m:color color="#FFFFFF"/></m:colorgroup><object id="1" pid="9" pindex="0">${TRI(' pid="9" p1="1"')}</object></resources><build><item objectid="1"/></build></model>`;
  const { palette, parts } = await readThreeMf(zip({ "3D/3dmodel.model": xml }));
  assert.deepEqual(palette, [GREEN, WHITE]);
  assert.deepEqual(parts.map((part) => part.slot).toSorted(), [0, 1]);
});
test("only the named color changes, and one that isn't there changes nothing", () => {
  assert.deepEqual(recolor([RED, BLACK, null], [[RED, BLUE]], distance), [BLUE, BLACK, null]);
  assert.equal(recolor([RED, BLACK], [[GREEN, BLUE]], distance), null);
  assert.deepEqual(["4", "8", "0C", "1C", "", null].map(paintSlot), [0, 1, 2, 3, null, null]);
  assert.throws(() => openZip(new ArrayBuffer(40)), /not a 3MF/);
});

test("a color the file doesn't have goes by its place, where the counts agree", () => {
  assert.deepEqual(recolor([RED, BLACK, WHITE], [[GREEN, BLUE]], distance, [GREEN, WHITE], [2, 0]), [BLUE, BLACK, WHITE]);
  assert.equal(recolor([RED, BLACK, WHITE], [[GREEN, BLUE]], distance, [GREEN, WHITE], [0, 1, 2]), null);
});
test("two colors can trade places in a picture", () => {
  assert.deepEqual(recolor([RED, BLUE], [[RED, BLUE], [BLUE, RED]], distance), [BLUE, RED]);
});
const wrong = { name: "p", filaments: [f("PLA", RED, 30), f("PLA", BLACK)], plates: [{ index: 1, name: null, filaments: [f("PLA", RED, 30)] }, { index: 2, name: null, filaments: [f("PLA", BLACK)] }] };
test("setting a color changes it in the profile and on its plates, the rest left alone", () => {
  const rows = rowsOf(wrong, null);
  rows[0].color = "#1040d0";
  const edit = editFrom(wrong, rows);
  const set = applyEdit(wrong, edit);
  assert.deepEqual(needsOf(set.filaments).map((n) => [n.color, n.grams, n.was]), [[BLUE, 30, RED], [BLACK, 10, BLACK]]);
  assert.equal(needsOf(set.plates[0].filaments)[0].color, BLUE);
  assert.deepEqual(changesOf(edit, wrong), [[RED, BLUE]]);
  assert.deepEqual(rowsOf(wrong, edit).map((r) => r.color), [BLUE, BLACK]);
  assert.equal(wrong.filaments[0].color, RED);
  const p = printer("A", [spool("PLA", BLUE), spool("PLA", BLACK)]);
  const result = (profile, edited) => evaluate({ files: [{ id: "f", name: "a", profile, edited }] }, { printers: [p], shelf: [] }).status;
  assert.deepEqual([result(wrong), result(set, true)], ["missing", "ready"]);
});
test("filaments can be added and removed; nothing changed is no edit", () => {
  assert.equal(editFrom(wrong, rowsOf(wrong, null)), null);
  const edit = editFrom(wrong, [rowsOf(wrong, null)[1], { from: null, type: "PETG", color: GREEN }, { from: null, type: " ", color: null }]);
  assert.deepEqual(needsOf(applyEdit(wrong, edit).filaments).map((n) => n.color), [BLACK, GREEN]);
  assert.deepEqual(applyEdit(wrong, edit).plates, []);
  assert.deepEqual(applyEdit(null, editFrom(null, [{ from: null, type: "PLA", color: RED }])).filaments, [{ type: "PLA", color: RED, grams: null }]);
  assert.deepEqual(readEdits(JSON.parse(JSON.stringify({ x: edit, y: null }))), new Map([["x", edit]]));
});
test("set colors outlast a new window, and a reset brings Thingport's back", async () => {
  const x = fakeThingport(2);
  const lib = openLibrary(x.thingport);
  await lib.update();
  const own = lib.models()[0].files[0].profile;
  await lib.setEdit("f0", editFrom(own, [{ ...rowsOf(own, null)[0], color: BLUE }]));
  await lib.setEdit("f1", editFrom(null, [{ from: null, type: "PLA", color: GREEN }])); // an STL
  const again = openLibrary(x.thingport);
  await again.update({ fresh: true });
  assert.deepEqual(again.models().map((m) => m.files[0].profile.filaments[0].color), [BLUE, GREEN]);
  assert.equal(again.models()[0].files[0].original.filaments[0].color, RED);
  await again.setEdit("f0", null);
  assert.equal(again.models()[0].files[0].profile.filaments[0].color, RED);
});

test("spools named for several colors that have one are found, plain ones left alone", () => {
  const named = (name, colors = [RED]) => ({ ...spool("PLA", colors), name });
  const yes = ["Dual Black Purple", "Silk Red/Blue", "Rainbow", "PLA Tri-Color Silk", "Multicolor", "Gradient Sunset", "Two-Tone"].map((n) => named(n));
  const no = ["Matte Black", "Silk Copper", "Red", "Individual Blue", "PLA+ 1.75/1kg", "Triton Gray"].map((n) => named(n));
  assert.deepEqual(undercolored([...yes, ...no]).map((s) => s.name), yes.map((s) => s.name));
  assert.deepEqual(undercolored([named("Rainbow", [RED, BLUE])]), []);
});

test("clear filament is never white, and is matched where a print is set to clear", () => {
  const { shelf: [clear, tint, white] } = readLoaded({ printers: [] }, { source: "spoolswitch", spools: ["#FFFFFF00", "#00AEEF80", "#FFFFFFFF"].map((c, i) => ({ id: 900 + i, material: "PETG", name: "x", brand: "", colors: [c], remaining_g: 500, location: "" })) });
  const need = needsOf([f("PETG", WHITE)])[0], wants = needsOf([{ type: "PETG", color: null, special: CLEAR, grams: 1 }])[0];
  assert.deepEqual([clear, tint, white].map((s) => grade(need, s)?.grade ?? null), [null, null, "same"]);
  assert.deepEqual([clear, tint, white].map((s) => grade(wants, s)?.grade ?? null), ["same", "close", null]);
  assert.deepEqual([clear, tint, white].map((s) => grade(need, s, "any").grade), ["any", "any", "any"]);
  assert.ok(grade(need, clear, "any").delta > grade(need, white, "any").delta);
  assert.deepEqual(colorsOf([white, tint, clear]).map((c) => c.hex), [CLEAR, "see:#00AEEF80", WHITE]);
  const own = { name: "p", filaments: [f("PETG", WHITE, 5)], plates: [] };
  const edit = editFrom(own, [{ ...rowsOf(own, null)[0], special: CLEAR }]);
  assert.deepEqual(readEdits(JSON.parse(JSON.stringify({ a: edit }))).get("a"), edit);
  assert.equal(rowsOf(own, edit)[0].special, CLEAR);
  // As 1.5.0 kept it.
  assert.deepEqual(readEdits({ a: { ...edit, swaps: { "PETG|#FFFFFF": { type: "PETG", color: null, clear: true } } } }).get("a"), edit);
  const p = printer("A", [white, clear]);
  const run = (profile) => evaluate({ files: [{ id: "f", name: "a", profile }] }, { printers: [p], shelf: [] }).parts[0].rows[0].pick.slot.label;
  assert.deepEqual([run(own), run(applyEdit(own, edit))], ["1", "2"]);
});

const SUNSET = "multi:#FF3B30,#FFD60A,#AF52DE:gradient";
test("a paint reads back as it was written, and nothing else gets through", () => {
  for (const one of [RED, CLEAR, SUNSET, "multi:#C02020,#2030C0"]) assert.equal(paintText(one), one);
  for (const bad of ["red", "see:#FFFFFF", "multi:#FF0000", "multi:#FF0000,url(x)", "see:x;y", null, 5]) assert.equal(readPaint(bad), null);
  assert.equal(paintOf({ colors: ["#FF3B30", "#FFD60A", "#AF52DE"], gradient: true }), SUNSET);
  assert.equal(paintOf({ colors: [WHITE], opacity: 0 }), CLEAR);
  assert.equal(paintOf({ colors: [] }), null);
  assert.equal(paintDistance(SUNSET, "multi:#FFD60A,#FF3B30,#AF52DE", distance), 0);
  assert.ok(paintDistance(SUNSET, "multi:#C02020,#2030C0", distance) > 15);
  assert.equal(paintDistance(SUNSET, CLEAR, distance), null);
});
test("a gradient matches only prints set to it, and takes models with no color", () => {
  const sunset = spool("PLA", ["#FF3B30", "#FFD60A", "#AF52DE"], 500, { gradient: true });
  const own = { name: "p", filaments: [f("PLA", WHITE)], plates: [] };
  const edit = editFrom(own, [{ ...rowsOf(own, null)[0], special: SUNSET }]);
  const p = printer("A", [spool("PLA", WHITE), sunset]);
  const run = (profile) => evaluate({ files: [{ id: "f", name: "a", profile }] }, { printers: [p], shelf: [] }).parts[0].rows[0].pick.slot.label;
  assert.deepEqual([run(own), run(applyEdit(own, edit))], ["1", "2"]);
  assert.deepEqual(changesOf(edit, own), [[WHITE, SUNSET]]);
  const set = { files: [{ id: "f", name: "a", profile: applyEdit(own, edit) }] };
  assert.equal(byColor(set, [SUNSET]).status, "same");
  assert.equal(byColor(set, [WHITE]).status, null);
  assert.equal(byColor(model([f("PLA", "#FF3B30")]), [SUNSET]).status, null);
  assert.equal(byColor({ files: [] }, [SUNSET]).status, "none");
  assert.deepEqual(colorsOf([sunset, spool("PLA", RED)]).map((c) => c.hex), [RED, SUNSET]);
});

// The Filament shelf fork's own cases (its source/test_shelf.mjs), so both tools name colors alike.
test("a color gets its plain name", () => {
  assert.equal(nameOf("#F3F2EE"), "white");
  assert.equal(nameOf("#1B1B1D"), "black");
  assert.equal(nameOf("#C62828"), "red");
});
test("names and buckets go by hue: blues stay blue, dark purple is indigo", () => {
  const cases = [
    ["#0000FF", "blue", "blue"], ["#192FA6", "blue", "blue"], ["#0A2989", "navy", "blue"], ["#11204B", "navy", "blue"],
    ["#21003F", "indigo", "purple"], ["#7142A3", "purple", "purple"], ["#AEEAFF", "cyan", "blue"], ["#15A9C2", "cyan", "blue"],
    ["#FFFF00", "yellow", "yellow"], ["#C4D100", "lime", "green"], ["#EEE7D4", "beige", "beige"], ["#E7E7DE", "white", "white"],
    ["#D5D8DD", "lightGrey", "grey"], ["#2B4739", "green", "green"], ["#825244", "brown", "brown"], ["#E3B5D9", "pink", "pink"],
    ["#800020", "red", "red"], ["#F57C00", "orange", "orange"], ["#D4AF37", "gold", "yellow"],
  ];
  for (const [hex, name, bucket] of cases) {
    assert.equal(nameOf(hex), name, `${hex} name`);
    assert.equal(bucketOf(hex), bucket, `${hex} bucket`);
  }
});
test("matching still goes by CIEDE2000, not by name", () => {
  assert.ok(Math.abs(colourDistance("#FFFFFF", "#000000") - 100) < 0.01);
  // Both are "blue", and too far apart to stand in for each other; these two have different names and are close.
  assert.equal(nameOf("#0000FF"), nameOf("#1F5FBF"));
  assert.equal(grade(f("PLA", "#0000FF"), spool("PLA", "#1F5FBF")), null);
  assert.notEqual(nameOf("#EEE7D4"), nameOf("#E7E7DE"));
  assert.ok(grade(f("PLA", "#EEE7D4"), spool("PLA", "#E7E7DE")));
});
