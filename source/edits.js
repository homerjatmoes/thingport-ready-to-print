// The colors a person set for a model where Thingport's aren't right. What Thingport says is kept as it was and the
// edit laid over it, so a reset is just taking the edit away. Plain data in, plain data out: tested in test.mjs.
//
// An edit of one file: `swaps` gives a filament, by its material and color as Thingport has them, others to use;
// `removed` lists ones the print doesn't use; `added` ones it does and Thingport doesn't name.

import { normaliseHex } from "./colour.js";
import { needsOf } from "./match.js";
import { CLEAR, paintText } from "./paint.js";

export const EDITS_KEY = "edits";
/** The most filaments a model can be given. */
export const MAX_ROWS = 16;

/** What 1.5.0 kept as `clear`, and what's kept now. */
const specialOf = (one) => (one?.clear === true ? CLEAR : one?.special ? paintText(one.special) : null);

const cleanType = (type) => (typeof type === "string" && type.trim() ? type.trim().slice(0, 60) : null);
const keyOf = (filament) => needsOf([filament])[0]?.key ?? null;

/** What the editor starts from: a row for each filament as edited, `from` the one of Thingport's it stands for. */
export function rowsOf(profile, edit) {
  const removed = new Set(edit?.removed ?? []);
  const rows = needsOf(profile?.filaments)
    .filter((need) => !removed.has(need.key))
    .map((need) => {
      const swap = edit?.swaps?.[need.key];
      return { from: need, type: swap ? swap.type : need.type, color: swap ? swap.color : need.color, special: specialOf(swap) };
    });
  return [...rows, ...(edit?.added ?? []).map((one) => ({ from: null, type: one.type, color: one.color, special: specialOf(one) }))];
}

/** The edit the editor's rows make, or null where they're what Thingport has. */
export function editFrom(profile, rows) {
  const swaps = {};
  const kept = new Set();
  const added = [];
  for (const row of rows) {
    const special = specialOf(row);
    const [type, color] = [cleanType(row.type), special ? null : normaliseHex(row.color)];
    const set = { type, color, ...(special && { special }) };
    if (!row.from) {
      if (type || color || special) added.push(set);
      continue;
    }
    kept.add(row.from.key);
    if (special || type !== row.from.type || color !== row.from.color) swaps[row.from.key] = set;
  }
  const removed = needsOf(profile?.filaments)
    .map((need) => need.key)
    .filter((key) => !kept.has(key));
  return Object.keys(swaps).length || removed.length || added.length ? { swaps, removed, added } : null;
}

/** A profile with an edit laid over it: each changed filament says in `was` the color the file has it in. */
export function applyEdit(profile, edit) {
  if (!edit) return profile;
  const removed = new Set(edit.removed);
  const change = (list) =>
    (list ?? []).flatMap((filament) => {
      const key = keyOf(filament);
      if (removed.has(key)) return [];
      const swap = edit.swaps[key];
      return [{ ...filament, ...swap, was: normaliseHex(filament.color) }];
    });
  return {
    name: profile?.name ?? null,
    filaments: [...change(profile?.filaments), ...edit.added.map((one) => ({ ...one, grams: null }))],
    // Nobody said which plate an added filament is on, so then they can't be told apart.
    plates: edit.added.length ? [] : (profile?.plates ?? []).map((plate) => ({ ...plate, filaments: change(plate.filaments) })),
  };
}

/** Which of the file's colors an edit changes, as pairs, for drawing it. */
export const changesOf = (edit, profile) =>
  needsOf(profile?.filaments).flatMap((need) => {
    const swap = edit?.swaps?.[need.key];
    const to = swap?.special ?? swap?.color;
    return need.color && to && to !== need.color ? [[need.color, to]] : [];
  });

/** Stored edits that are well formed; anything else is left out. */
export function readEdits(stored) {
  const edits = new Map();
  for (const [id, edit] of Object.entries(stored && typeof stored === "object" ? stored : {})) {
    if (!edit || typeof edit !== "object") continue;
    const pair = (one) => ({ type: cleanType(one?.type), color: normaliseHex(one?.color), ...(specialOf(one) && { special: specialOf(one) }) });
    edits.set(id, {
      swaps: Object.fromEntries(Object.entries(edit.swaps ?? {}).map(([key, one]) => [key, pair(one)])),
      removed: (Array.isArray(edit.removed) ? edit.removed : []).filter((key) => typeof key === "string"),
      added: (Array.isArray(edit.added) ? edit.added : []).map(pair).filter((one) => one.type || one.color || one.special),
    });
  }
  return edits;
}
