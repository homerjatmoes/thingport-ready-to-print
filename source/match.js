// What can be printed with what's loaded: which slot stands in for each filament a print needs, on which printer, and
// what has to be loaded first where something's missing. Plain data in, plain data out: tested in test_match.mjs.
//
// The material families and the two color distances are those of Thingport's Filament shelf, so both tools agree.

import { colourDistance, isHex, normaliseHex } from "./colour.js";
import { isSpecial, OPAQUE, paintDistance, paintOf, paintText } from "./paint.js";

/** CIEDE2000 up to which a color counts as the same as the one needed, and up to which as close. */
export const SAME = 6;
export const CLOSE = 15;

/** How colors are compared: "close" takes the same or a near one, "same" only the same, "any" looks at materials only. */
export const MODES = ["close", "same", "any"];

const word = (name) => new RegExp(`(?:^|[^A-Z])${name}(?:[^A-Z]|$)`);
const FAMILIES = [
  ["PETG", [word("PETG")]],
  ["PLA", [word("PLA")]],
  ["ASA", [word("ASA")]],
  ["ABS", [word("ABS")]],
  ["TPU", [word("TPU")]],
  ["PC", [word("PC")]],
  ["PA", [word("PA"), word("PAHT"), /NYLON/]],
  ["PVA", [word("PVA")]],
  ["HIPS", [word("HIPS")]],
];

/** Answers kept by key: the same few colors and materials are compared over and over. Emptied when it grows large. */
function remember(work, limit = 50_000) {
  const kept = new Map();
  return (key, ...args) => {
    if (!kept.has(key)) {
      if (kept.size >= limit) kept.clear();
      kept.set(key, work(...args));
    }
    return kept.get(key);
  };
}
const distances = remember(colourDistance);
export const distance = (a, b) => distances(`${a}${b}`, a, b);

/** The material family a name belongs to ("PLA Matte" and "Silk PLA+" are PLA); an unknown name is its own. */
export const family = (type) => (typeof type === "string" ? families(type, type) : null);
const families = remember((type) => {
  const name = type.toUpperCase().replace(/\s+/g, " ").trim().replace(/PET[ -]G/, "PETG");
  if (!name) return null;
  for (const [known, patterns] of FAMILIES) if (patterns.some((pattern) => pattern.test(name))) return known;
  return name;
});

const gramsOf = (value) => (Number.isFinite(value) && value >= 0 ? value : null);

/** A profile's filaments as needs: the same material and color once, its grams added up. */
export function needsOf(filaments) {
  const needs = new Map();
  for (const filament of filaments ?? []) {
    const type = typeof filament?.type === "string" && filament.type.trim() ? filament.type.trim() : null;
    const color = normaliseHex(filament?.color);
    // Clear, a gradient, a dual color: only ever set by hand, as a print file can't say it.
    const special = isSpecial(filament?.special) ? paintText(filament.special) : null;
    if (!type && !color && !special) continue;
    const key = `${family(type) ?? "?"}|${special ?? color ?? "?"}`;
    const grams = gramsOf(filament.grams);
    const had = needs.get(key);
    if (!had) needs.set(key, { key, type, color: special ? null : color, grams, ...(special && { special }), ...(filament.was !== undefined && { was: filament.was }) });
    else had.grams = had.grams === null || grams === null ? null : had.grams + grams;
  }
  return [...needs.values()];
}

export const isClear = (spool) => (spool.opacity ?? 1) < OPAQUE;

/**
 * How well a spool stands in for a need, or null when it can't: `grade` "same", "close" or "any", and `delta` how far
 * apart the colors look. A spool with no color in Spoolman matches no color, and one wound in several (a dual-color
 * silk) stands in for no single one: both only count where any color will do.
 */
export function grade(need, spool, mode = "close") {
  if (!spool || spool.grams === 0) return null;
  if (need.type && family(need.type) !== family(spool.material)) return null;
  const colors = spool.colors.filter(isHex);
  const delta = need.color && colors.length ? Math.min(...colors.map((c) => distance(need.color, c))) : null;
  const paint = paintOf(spool);
  // A see-through spool is none of the solid colors, though clear is kept as white.
  if (mode === "any") return { grade: "any", delta: isClear(spool) || need.special ? 100 : (delta ?? 100) };
  if (need.special) {
    const apart = paint && paintDistance(need.special, paint, distance);
    if (apart === null) return null;
    return apart <= SAME ? { grade: "same", delta: apart } : apart <= CLOSE && mode === "close" ? { grade: "close", delta: apart } : null;
  }
  if (!need.color) return { grade: "same", delta: 0 };
  if (delta === null || colors.length > 1 || isClear(spool)) return null;
  if (delta <= SAME) return { grade: "same", delta };
  if (delta <= CLOSE && mode === "close") return { grade: "close", delta };
  return null;
}

const isShort = (need, spool) => need.grams !== null && spool.grams !== null && spool.grams < need.grams;

/**
 * A slot of its own for each need, as many needs as can have one and then the nearest colors; a spool with too little
 * left only where no other will do. A place in the list for each need: null where nothing loaded does.
 */
export function assign(needs, slots, mode = "close") {
  // The best way to have used each set of slots so far: how many needs have one, at what cost, and which.
  let best = new Map([[0, { count: 0, cost: 0, picks: [] }]]);
  for (const need of needs) {
    const next = new Map();
    const offer = (mask, way) => {
      const had = next.get(mask);
      if (!had || way.count > had.count || (way.count === had.count && way.cost < had.cost)) next.set(mask, way);
    };
    const fits = slots.map((slot) => slot.spool && grade(need, slot.spool, mode));
    for (const [mask, way] of best) {
      offer(mask, { ...way, picks: [...way.picks, null] });
      fits.forEach((fit, i) => {
        if (!fit || mask & (1 << i)) return;
        const short = isShort(need, slots[i].spool);
        const cost = way.cost + fit.delta + (fit.grade === "close" ? 100 : 0) + (short ? 1000 : 0);
        offer(mask | (1 << i), {
          count: way.count + 1,
          cost,
          picks: [...way.picks, { slot: slots[i], ...fit, short }],
        });
      });
    }
    best = next;
  }
  let winner = null;
  for (const way of best.values())
    if (!winner || way.count > winner.count || (way.count === winner.count && way.cost < winner.cost)) winner = way;
  return needs.map((need, i) => ({ need, pick: winner.picks[i] }));
}

const isFull = (rows) => rows.every((row) => row.pick);

/** Each plate's needs, where the profile says them for every plate; else null, and only the whole can be looked at. */
function platesOf(profile) {
  const plates = (profile.plates ?? []).map((plate) => ({
    index: plate.index,
    name: plate.name ?? null,
    needs: needsOf(plate.filaments),
  }));
  return plates.length > 1 && plates.every((plate) => plate.needs.length) ? plates : null;
}

const picksOf = (parts) => parts.flatMap((part) => part.rows.filter((row) => row.pick));

/** Marks the picks of spools that plates together use more of than is left, each plate alone having looked fine. */
function markShort(parts) {
  const used = new Map();
  for (const { need, pick } of picksOf(parts))
    used.set(pick.slot.spool.id, (used.get(pick.slot.spool.id) ?? 0) + (need.grams ?? 0));
  for (const { pick } of picksOf(parts)) {
    const left = pick.slot.spool.grams;
    if (left !== null && used.get(pick.slot.spool.id) > left) pick.short = true;
  }
}

const compareRanks = (x, y) => {
  const at = x.findIndex((value, i) => value !== y[i]);
  return at < 0 ? 0 : x[at] - y[at];
};

/**
 * The spools in the inventory that would do for a need on a printer, best first: with enough left, the same color
 * before a close one, on the shelf before in another printer (`inSlot`), then the nearest color and the most left.
 */
export function inInventory(need, printer, world, taken = new Set()) {
  const where = placesOf(world);
  return fitsOf(need, world)
    .filter(({ spool }) => !taken.has(spool.id) && where.get(spool.id)?.printer.key !== printer.key)
    .map((fit) => ({ ...fit, inSlot: where.get(fit.spool.id) ?? null }))
    .toSorted((a, b) => compareRanks(rankFit(a), rankFit(b)));
}
const rankFit = ({ short, grade: how, inSlot, delta, spool }) => [
  short ? 1 : 0,
  how === "close" ? 1 : 0,
  inSlot ? 1 : 0,
  Math.round(delta),
  -(spool.grams ?? 0),
];

/** Which slot each loaded spool is in, kept for a set of printers as they stand. */
const places = new WeakMap();
function placesOf({ printers, idle = [] }) {
  if (!places.has(printers)) {
    const where = new Map();
    for (const printer of [...printers, ...idle])
      for (const slot of printer.slots) if (slot.spool) where.set(slot.spool.id, { printer, slot });
    places.set(printers, where);
  }
  return places.get(printers);
}

/** Every spool there is that would do for a need, wherever it is: the same for each model, so kept with the shelf. */
const fits = new WeakMap();
function fitsOf(need, { spools, shelf, mode }) {
  if (!fits.has(shelf)) fits.set(shelf, new Map());
  const kept = fits.get(shelf);
  const key = `${mode}|${need.key}|${need.grams}|${spools.length}`;
  if (!kept.has(key))
    kept.set(
      key,
      spools.flatMap((spool) => {
        const fit = grade(need, spool, mode);
        return fit ? [{ spool, ...fit, short: isShort(need, spool) }] : [];
      }),
    );
  return kept.get(key);
}

/**
 * What to load for the needs without a slot: a spool for each and a slot this print doesn't use, an empty one first,
 * then one nothing in `wanted` (what else the model needs) could use. The rows get the slot as it'll be, marked
 * `loading`; a need no spool will do for keeps none, and its swap has `spool` null.
 */
function loadFor(rows, printer, world, wanted) {
  const used = new Set(rows.filter((row) => row.pick).map((row) => row.pick.slot.key));
  const worth = (slot) => (!slot.spool ? 0 : wanted.some((need) => grade(need, slot.spool, world.mode)) ? 2 : 1);
  const free = printer.slots.filter((slot) => !used.has(slot.key)).toSorted((a, b) => worth(a) - worth(b));
  const taken = new Set();
  const swaps = [];
  const filled = rows.map((row) => {
    if (row.pick) return { need: row.need, pick: { ...row.pick } };
    const [found, ...others] = inInventory(row.need, printer, world, taken);
    if (!found) {
      swaps.push({ need: row.need, printer, spool: null, inSlot: null, grade: null, short: false, slot: null, others: [], after: [] });
      return row;
    }
    taken.add(found.spool.id);
    const slot = free.shift();
    const { spool, inSlot, grade: how, delta, short } = found;
    swaps.push({ need: row.need, printer, spool, inSlot, grade: how, short, slot, others: others.slice(0, 2), after: [] });
    return { need: row.need, pick: { slot: { ...slot, spool }, grade: how, delta, short, loading: true } };
  });
  return { rows: filled, swaps };
}

const statusOf = (swaps) => (!swaps.length ? "ready" : swaps.every((swap) => swap.spool) ? "swap" : "missing");
const cost = (rows) =>
  rows.reduce((sum, { pick }) => sum + (pick ? pick.delta + (pick.grade === "close" ? 100 : 0) + (pick.short ? 1000 : 0) : 0), 0);

/** A profile printed in one go on one printer. */
function whole(needs, printer, world) {
  const rows = assign(needs, printer.slots, world.mode);
  if (isFull(rows)) return { status: "ready", parts: [{ plate: null, printer, rows, also: [] }], swaps: [] };
  // More colors than it has slots: no one loading prints it.
  if (needs.length > printer.slots.length) return { status: "tooMany", parts: [{ plate: null, printer, rows, also: [] }], swaps: [] };
  const loaded = loadFor(rows, printer, world, []);
  return { status: statusOf(loaded.swaps), parts: [{ plate: null, printer, rows: loaded.rows, also: [] }], swaps: loaded.swaps };
}

/** The printers after a spool goes into a slot, and out of the one it was in; those it doesn't touch as they were. */
const afterSwap = (printers, swap) =>
  printers.map((printer) => {
    const here = printer.key === swap.printer.key;
    if (!here && swap.inSlot?.printer.key !== printer.key) return printer;
    const slots = printer.slots.map((slot) => {
      if (here && slot.key === swap.slot.key) return { ...slot, spool: swap.spool };
      return slot.spool?.id === swap.spool.id ? { ...slot, spool: null } : slot;
    });
    return { ...printer, slots };
  });

/**
 * A profile plate by plate, each on whichever of `among` suits it. Plates that print with what's loaded go first; then
 * each other plate goes where it takes the fewest changes, spools loaded for one plate serving the next. `prefer`
 * settles ties. Null when a plate has more colors than any printer has slots.
 *
 * `now` is each plate on each printer as loaded: `now.get(plate).get(printer.key)`.
 */
function byPlate(plates, among, world, now, prefer) {
  const all = plates.flatMap((plate) => plate.needs);
  const keys = new Set(among.map((printer) => printer.key));
  const parts = [];
  const swaps = [];
  let { printers } = world;
  const wait = [];
  for (const plate of plates) {
    const ways = among
      .map((printer) => ({ printer, rows: now.get(plate).get(printer.key) }))
      .filter((way) => isFull(way.rows))
      .map((way) => ({ ...way, rank: [way.rows.some((row) => row.pick.short) ? 1 : 0, way.printer.key === prefer ? 0 : 1, cost(way.rows)] }))
      .toSorted((a, b) => compareRanks(a.rank, b.rank));
    if (!ways.length) wait.push(plate);
    else parts.push({ plate, printer: ways[0].printer, rows: ways[0].rows.map((row) => ({ ...row, pick: { ...row.pick } })) });
  }
  for (const plate of wait) {
    const here = { ...world, printers };
    let best = null;
    for (const printer of printers) {
      if (!keys.has(printer.key) || plate.needs.length > printer.slots.length) continue;
      // As loaded, unless a swap has changed this printer since.
      const same = world.printers.includes(printer);
      const rows = same ? now.get(plate).get(printer.key) : assign(plate.needs, printer.slots, world.mode);
      const way = { printer, ...loadFor(rows, printer, here, all) };
      way.rank = [
        way.swaps.filter((swap) => !swap.spool).length,
        way.swaps.length,
        way.swaps.some((swap) => swap.short) ? 1 : 0,
        printer.key === prefer ? 0 : 1,
        cost(way.rows),
      ];
      if (!best || compareRanks(way.rank, best.rank) < 0) best = way;
    }
    if (!best) return null;
    for (const swap of best.swaps) {
      if (swap.spool) {
        // Plates that use what this takes out, or takes from another printer, print first.
        swap.after = parts
          .filter((part) => part.rows.some(({ pick }) => pick && (pick.slot.key === swap.slot.key || pick.slot.spool.id === swap.spool.id)))
          .filter((part) => part.printer.key === swap.printer.key || swap.inSlot?.printer.key === part.printer.key)
          .map((part) => part.plate.index);
        printers = afterSwap(printers, swap);
      }
      // One missing filament is one gap, however many plates want it.
      if (swap.spool || !swaps.some((had) => !had.spool && had.need.key === swap.need.key)) swaps.push(swap);
    }
    parts.push({ plate, printer: best.printer, rows: best.rows });
  }
  markShort(parts);
  for (const part of parts)
    part.also = world.printers.filter((printer) => printer.key !== part.printer.key && isFull(now.get(part.plate).get(printer.key)));
  return { status: statusOf(swaps), parts: parts.toSorted((a, b) => a.plate.index - b.plate.index), swaps };
}

const STATUS = ["ready", "swap", "missing", "tooMany"];

/** Lower is better: ready before a swap before a gap, fewer swaps, an exact color to load before a close one, enough on
 *  the spools, nothing to wait for, fewer printers, then nearer colors. */
const rankOf = (result) => [
  STATUS.indexOf(result.status),
  result.swaps.filter((swap) => !swap.spool).length,
  result.swaps.length,
  result.swaps.filter((swap) => swap.grade === "close").length,
  hasShort(result) ? 1 : 0,
  result.swaps.filter((swap) => swap.inSlot).length,
  result.swaps.filter((swap) => swap.after.length).length,
  new Set(result.parts.map((part) => part.printer.key)).size,
  result.parts.reduce((sum, part) => sum + cost(part.rows), 0),
];
export const compareResults = (a, b) => compareRanks(rankOf(a), rankOf(b));

/**
 * What a model takes to print: the best of its profiles, on the best printer or with its plates over several. `status`
 * is "ready", "swap" (load spools from the inventory first), "missing" (a filament no spool will do for), "tooMany"
 * (more colors than a printer has slots) or "unknown" (no file says its filaments). `parts` says what goes where, by
 * plate where the profile says each one's filaments, with the other printers that could take it now in `also`.
 */
export function evaluate(model, { printers, shelf, mode = "close", inventory = printers }) {
  // Spools in a printer that's left out can still be moved, though nothing prints there.
  const idle = inventory.filter((printer) => !printers.some((one) => one.key === printer.key));
  const loaded = [...printers, ...idle].flatMap((printer) => printer.slots.flatMap((slot) => slot.spool ?? []));
  const world = { printers, idle, shelf, mode, spools: [...shelf, ...loaded] };
  let best = null;
  for (const file of model.files) {
    const needs = needsOf(file.profile?.filaments);
    if (!needs.length || !printers.length) continue;
    const plates = platesOf(file.profile);
    let results = [];
    if (plates) {
      const now = new Map(
        plates.map((plate) => [plate, new Map(printers.map((printer) => [printer.key, assign(plate.needs, printer.slots, mode)]))]),
      );
      results = printers
        .flatMap((printer) => [byPlate(plates, [printer], world, now, printer.key), byPlate(plates, printers, world, now, printer.key)])
        .filter(Boolean);
    }
    if (!results.length) results = printers.map((printer) => whole(needs, printer, world));
    results.sort(compareResults);
    const [first] = results;
    if (!first.parts[0].plate)
      first.parts[0].also = results.slice(1).filter((result) => result.status === "ready").map((result) => result.parts[0].printer);
    const result = {
      ...first,
      file,
      needs,
      // The project's own list has no weights: it can name filaments that are set up but not used.
      unsliced: !file.edited && needs.every((need) => need.grams === null),
      // Several plates, but not which filaments each takes: they can't be placed one by one.
      blindPlates: !plates && (file.profile.plates?.length ?? 0) > 1 ? file.profile.plates.length : 0,
    };
    if (!best || compareResults(result, best) < 0) best = result;
  }
  return best ?? { status: "unknown", parts: [], swaps: [], needs: [], file: null, unsliced: false, blindPlates: 0 };
}

/** Whether any spool a result uses has less left than the print takes. */
export const hasShort = (result) => picksOf(result.parts).some((row) => row.pick.short);
/** Whether a color already loaded is only close; what's still to load says how it matches itself. */
export const hasClose = (result) => picksOf(result.parts).some((row) => row.pick.grade === "close" && !row.pick.loading);

/** Plates that go to the same printer and slots, and could go to the same others, together. */
export function groupParts(parts) {
  const groups = new Map();
  for (const part of parts) {
    const rows = part.rows.map(({ need, pick }) => `${need.key}>${pick ? `${pick.slot.key}${pick.loading ? "+" : ""}` : ""}`);
    const key = [part.printer.key, rows.toSorted().join(), part.also.map((printer) => printer.key).join()].join("|");
    const had = groups.get(key);
    if (had) had.plates.push(part.plate.index);
    else groups.set(key, { ...part, plates: part.plate ? [part.plate.index] : [] });
  }
  return [...groups.values()];
}

/** Plate numbers in short: "1-3, 5". */
export function plateRange(plates) {
  const runs = [];
  for (const n of plates.toSorted((a, b) => a - b)) {
    const run = runs.at(-1);
    if (run && run[1] === n - 1) run[1] = n;
    else runs.push([n, n]);
  }
  return runs.map(([from, to]) => (from === to ? `${from}` : `${from}-${to}`)).join(", ");
}
