// What's loaded, from SpoolSwitch: which spool is in each printer's slots (/api/state), and what each spool is and how
// much is left (/api/export/spools). Read only: nothing here writes to SpoolSwitch, Spoolman or a printer.

import { normaliseHex } from "./colour.js";

/** Where SpoolSwitch is tried, in order. Empty in the repository: the installer asks for the address(es) and puts them
 *  here and in the metadata's `hosts`. It looks for this line exactly; keep it on one line. */
export const SPOOLSWITCH_URLS = [] /* set by the installer */;
export const URL_KEY = "spoolswitch.url";

const text = (value) => (typeof value === "string" ? value.trim() : "");

/** SpoolSwitch's two answers as printers with their slots, and the spools that are in none. */
export function readLoaded(state, exported) {
  if (!Array.isArray(state?.printers) || exported?.source !== "spoolswitch" || !Array.isArray(exported.spools))
    throw new Error("not a SpoolSwitch answer");
  const spools = new Map();
  for (const spool of exported.spools) {
    if (!Number.isInteger(spool?.id)) continue;
    spools.set(spool.id, {
      id: spool.id,
      brand: text(spool.brand),
      material: text(spool.material),
      name: text(spool.name),
      colors: (Array.isArray(spool.colors) ? spool.colors : []).map((c) => normaliseHex(String(c))).filter(Boolean),
      grams: Number.isFinite(spool.remaining_g) ? Math.max(0, Math.round(spool.remaining_g)) : null,
      location: text(spool.location),
    });
  }
  const loaded = new Set();
  const printers = state.printers.map((printer) => ({
    key: text(printer.alias) || text(printer.name),
    name: text(printer.name),
    slots: (printer.slots ?? []).map((slot) => {
      const spool = spools.get(slot.spool?.id) ?? null;
      if (spool) loaded.add(spool.id);
      // Two spools said to be in one slot: neither can be counted on, and neither is on the shelf.
      const conflict = Array.isArray(slot.conflict) ? slot.conflict : [];
      for (const id of conflict) loaded.add(id);
      return { key: text(slot.key), label: text(slot.label), spool, conflict };
    }),
  }));
  return { printers, shelf: [...spools.values()].filter((spool) => !loaded.has(spool.id)) };
}

/** What's loaded now, from the first address that answers; the one that did is tried first next time. */
export async function fetchLoaded(thingport, urls = SPOOLSWITCH_URLS) {
  if (!urls.length) throw new Error("No SpoolSwitch address set. Run the installer again and enter it.");
  const remembered = await thingport.storage.get(URL_KEY).catch(() => null);
  const order = [...new Set([remembered, ...urls].filter((url) => urls.includes(url)))];
  const failures = [];
  const read = async (url) => {
    const res = await thingport.fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return JSON.parse(await res.text());
  };
  for (const base of order) {
    try {
      const [state, exported] = await Promise.all([read(`${base}/api/state`), read(`${base}/api/export/spools`)]);
      const loaded = readLoaded(state, exported);
      if (remembered !== base) await thingport.storage.set(URL_KEY, base).catch(() => {});
      return { base, ...loaded };
    } catch (error) {
      failures.push(`${base}: ${error?.message || error}`);
    }
  }
  throw new Error(`SpoolSwitch didn't answer (${failures.join("; ")})`);
}
