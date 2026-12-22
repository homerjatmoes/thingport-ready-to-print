// Models by the colors they use: which print with a picked color, or one close to it, and which name no color at all.
// Plain data in, plain data out: tested in test.mjs.

import { hexToLab } from "./colour.js";
import { CLOSE, distance, family, needsOf, SAME } from "./match.js";
import { isSpecial, paintDistance, paintOf, readPaint } from "./paint.js";

/** The most colors picked at once. */
export const MAX_PICKS = 8;

/** Grays from dark to light, then the rest around the color wheel, as a row of swatches reads best. */
export function inHueOrder(a, b) {
  const place = (hex) => {
    const [l, x, y] = hexToLab(hex);
    if (Math.hypot(x, y) < 10) return [0, l];
    return [1, (Math.atan2(y, x) * 180) / Math.PI + (Math.atan2(y, x) < -0.35 ? 360 : 0), l];
  };
  const [p, q] = [place(a), place(b)];
  return p[0] - q[0] || p[1] - q[1] || (p[2] ?? 0) - (q[2] ?? 0);
}

/** What these spools look like, each look once as `hex` with the spools that have it: clear and tinted ones first, then
 *  solid colors, then gradients and dual colors, which are one thing to pick and not each of their colors. */
export function colorsOf(spools) {
  const found = new Map();
  for (const spool of spools) {
    const paint = paintOf(spool);
    if (paint) found.set(paint, [...(found.get(paint) ?? []), spool]);
  }
  const kind = (text) => ["see", "solid", "multi"].indexOf(readPaint(text).kind);
  const first = (text) => readPaint(text).colors[0];
  return [...found].map(([hex, of]) => ({ hex, spools: of })).toSorted((a, b) => kind(a.hex) - kind(b.hex) || inHueOrder(first(a.hex), first(b.hex)));
}

/** How far a filament is from what was picked, or null where they're different kinds of thing. */
const apart = (pick, need) =>
  isSpecial(pick) ? (need.special ? paintDistance(pick, need.special, distance) : null) : need.color ? distance(pick, need.color) : null;

const gradeOf = (delta) => (delta <= SAME ? "same" : delta <= CLOSE ? "close" : null);

/** Which of a profile's filaments each picked color stands for, a filament of its own for each; null where none is. */
function hitsFor(needs, picks) {
  const pairs = picks
    .flatMap((pick) => needs.map((need) => ({ pick, need, delta: apart(pick, need) })))
    .filter((pair) => pair.delta !== null && gradeOf(pair.delta))
    .toSorted((a, b) => a.delta - b.delta);
  const hits = new Map();
  const used = new Set();
  for (const pair of pairs) {
    if (hits.has(pair.pick) || used.has(pair.need)) continue;
    hits.set(pair.pick, { ...pair, grade: gradeOf(pair.delta) });
    used.add(pair.need);
  }
  return picks.map((pick) => hits.get(pick) ?? null);
}

/**
 * How a model uses the picked colors: `status` "same" or "close", with the filaments in `hits`; "none" where no file
 * names a color; null where they're other colors. With `all`, every picked color has to be in it, and it's "same" only
 * if each is. `material` is a family to keep to, or null for any.
 */
export function byColor(model, picks, { all = false, material = null } = {}) {
  let best = null;
  let named = false;
  let other = false;
  for (const file of model.files) {
    const needs = needsOf(file.profile?.filaments);
    if (needs.some((need) => need.color || need.special)) named = true;
    else if (material && needs.length && !needs.some((need) => !need.type || family(need.type) === material)) other = true;
    const fits = needs.filter((need) => !material || !need.type || family(need.type) === material);
    const found = hitsFor(fits, picks);
    const hits = found.filter(Boolean);
    if (!hits.length || (all && hits.length < picks.length)) continue;
    const grades = hits.map((hit) => hit.grade);
    const same = all ? grades.every((grade) => grade === "same") : grades.includes("same");
    const delta = all ? Math.max(...hits.map((hit) => hit.delta)) : Math.min(...hits.map((hit) => hit.delta));
    const result = { status: same ? "same" : "close", file, needs, hits, delta };
    const better = !best || (same && best.status === "close") || (result.status === best.status && delta < best.delta);
    if (better) best = result;
  }
  if (best) return best;
  if (named || other) return { status: null, file: null, needs: [], hits: [], delta: 0 };
  return { status: "none", file: null, needs: [], hits: [], delta: 0 };
}

/** The first plate that prints with a filament's color, where the profile says each plate's; else null, for all. */
export function plateWith(profile, wanted) {
  if ((profile?.plates?.length ?? 0) < 2) return null;
  return profile.plates.find((plate) => needsOf(plate.filaments).some((need) => need.key === wanted.key))?.index ?? null;
}
