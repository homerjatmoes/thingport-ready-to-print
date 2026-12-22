// A 3MF's triangles by filament, so a picture of it can be drawn with one of its colors changed. Reads what Bambu
// Studio, OrcaSlicer and the 3MF core spec write: a filament for an object, for a part of one and for painted
// triangles, and the file's own color groups. A triangle painted in several takes one of them whole.

import { normaliseHex } from "./colour.js";

/** More than this and it isn't drawn: a browser would stall on it. */
const MAX_TRIANGLES = 3_000_000;
const MAX_XML = 400_000_000;
const PAUSE_EVERY = 150_000;

const pause = () => new Promise((resolve) => setTimeout(resolve));

/** The files in a zip by name, each read when asked for. */
export function openZip(buffer) {
  const view = new DataView(buffer);
  let end = buffer.byteLength - 22;
  const last = Math.max(0, end - 65_535);
  while (end >= last && view.getUint32(end, true) !== 0x06054b50) end -= 1;
  if (end < last || end < 0) throw new Error("not a 3MF");
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const entries = new Map();
  for (let i = 0; i < count; i += 1) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error("not a 3MF");
    const nameLength = view.getUint16(at + 28, true);
    const name = new TextDecoder().decode(new Uint8Array(buffer, at + 46, nameLength));
    entries.set(name.replace(/^\//, "").toLowerCase(), {
      name,
      method: view.getUint16(at + 10, true),
      packed: view.getUint32(at + 20, true),
      size: view.getUint32(at + 24, true),
      offset: view.getUint32(at + 42, true),
    });
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return {
    names: [...entries.values()].map((entry) => entry.name),
    async text(name) {
      const entry = entries.get(name.replace(/^\//, "").toLowerCase());
      if (!entry) return null;
      if (entry.size > MAX_XML) throw new Error("too large to draw");
      const start = entry.offset + 30 + view.getUint16(entry.offset + 26, true) + view.getUint16(entry.offset + 28, true);
      const bytes = new Uint8Array(buffer, start, entry.packed);
      if (entry.method === 0) return new TextDecoder().decode(bytes);
      if (entry.method !== 8) throw new Error("packed in a way this can't read");
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      return new Response(stream).text();
    },
  };
}

const attribute = (tag, name) => tag.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`))?.[1] ?? null;
const blocks = (xml, name) => [...xml.matchAll(new RegExp(`<${name}\\b([^>]*[^/>]|)>([\\s\\S]*?)</${name}>`, "g"))].map(([, tag, body]) => ({ tag, body }));
/** A block's own `<metadata key= value=>`, those of the blocks inside it left out by the caller. */
const metadata = (xml, key) => xml.match(new RegExp(`<metadata\\s+key="${key}"\\s+value="([^"]*)"`))?.[1] ?? null;

/** The filament slot a slicer's paint code names, from 0; null for unpainted. Only its first piece's is read. */
export function paintSlot(code) {
  if (!code) return null;
  const bits = Number.parseInt(code.slice(-2), 16);
  if (!Number.isFinite(bits)) return null;
  let state = (bits >> 2) & 3;
  if (state === 3) state = 3 + ((bits >> 4) & 15);
  return state > 0 ? state - 1 : null;
}

const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
function readTransform(text) {
  const values = text?.trim().split(/\s+/).map(Number) ?? [];
  return values.length >= 12 && values.every(Number.isFinite) ? values.slice(0, 12) : IDENTITY;
}
/** `a` and then `b`, points being rows: x' = x*m0 + y*m3 + z*m6 + m9. */
function then(a, b) {
  const out = [];
  for (let row = 0; row < 4; row += 1)
    for (let col = 0; col < 3; col += 1)
      out.push(a[row * 3] * b[col] + a[row * 3 + 1] * b[3 + col] + a[row * 3 + 2] * b[6 + col] + (row === 3 ? b[9 + col] : 0));
  return out;
}

/** The objects, parts and plates as the slicer set them up. */
function readSettings(xml) {
  const slots = new Map(); // object id, or "object:part" → slot
  const skipped = new Set(); // "object:part" that isn't printed: a modifier, a support blocker
  const plateOf = new Map();
  const slotIn = (text) => {
    const n = Number.parseInt(metadata(text, "extruder") ?? "", 10);
    return n > 0 ? n - 1 : null;
  };
  for (const object of blocks(xml ?? "", "object")) {
    const id = attribute(object.tag, "id");
    const own = slotIn(object.body.replace(/<part\b[\s\S]*?<\/part>/g, ""));
    if (own !== null) slots.set(id, own);
    for (const part of blocks(object.body, "part")) {
      const key = `${id}:${attribute(part.tag, "id")}`;
      const slot = slotIn(part.body);
      if (slot !== null) slots.set(key, slot);
      if ((attribute(part.tag, "subtype") ?? "normal_part") !== "normal_part") skipped.add(key);
    }
  }
  for (const plate of blocks(xml ?? "", "plate")) {
    const index = Number.parseInt(metadata(plate.body, "plater_id") ?? "", 10);
    for (const [, id] of plate.body.matchAll(/<metadata\s+key="object_id"\s+value="([^"]*)"/g)) if (index > 0) plateOf.set(id, index);
  }
  return { slots, skipped, plateOf };
}

/** A model file's color groups, added to the palette: which slot a group's entry is. */
function readGroups(xml, palette) {
  const first = xml.indexOf("<object");
  const head = first > 0 ? xml.slice(0, first) : xml.slice(0, 1_000_000);
  const slots = new Map();
  for (const [, , tag, body] of head.matchAll(/<((?:m:)?colorgroup|basematerials)\b([^>]*)>([\s\S]*?)<\/\1>/g)) {
    let index = 0;
    for (const [, entry] of body.matchAll(/<(?:base|(?:m:)?color)\b([^>]*)>/g)) {
      const color = normaliseHex(attribute(entry, "color") ?? attribute(entry, "displaycolor"));
      if (color) slots.set(`${attribute(tag, "id")}:${index}`, palette.push(color) - 1);
      index += 1;
    }
  }
  return slots;
}

/**
 * `{ palette, parts: [{ slot, plate, positions }] }`: the colors by slot, and each slot's triangles on each build plate
 * (null where the file doesn't say) in place, three corners of three numbers each. `plate` keeps to one build plate, where the file says what's on it.
 */
export async function readThreeMf(buffer, plate = null) {
  const zip = openZip(buffer);
  const palette = [];
  try {
    const project = JSON.parse((await zip.text("Metadata/project_settings.config")) ?? "{}");
    for (const color of Array.isArray(project.filament_colour) ? project.filament_colour : []) palette.push(normaliseHex(color));
  } catch {
    // A project whose settings don't read still has its shapes, and may have colors of its own.
  }
  const { slots, skipped, plateOf } = readSettings(await zip.text("Metadata/model_settings.config"));

  const documents = new Map();
  const open = async (path) => {
    const key = path.replace(/^\//, "").toLowerCase();
    if (!documents.has(key)) {
      const xml = await zip.text(path);
      const objects = new Map();
      if (xml) for (const object of blocks(xml, "object")) objects.set(attribute(object.tag, "id"), object);
      documents.set(key, xml ? { path, xml, objects, groups: readGroups(xml, palette), meshes: new Map() } : null);
    }
    return documents.get(key);
  };

  const start = (await zip.text("_rels/.rels"))?.match(/<Relationship\b[^>]*3dmodel"[^>]*>/)?.[0];
  const main = await open((start && attribute(start, "Target")) || zip.names.find((name) => /3dmodel\.model$/i.test(name)) || "3D/3dmodel.model");
  if (!main) throw new Error("no model in the 3MF");

  /** An object's own mesh, read once however often it's placed. */
  const meshOf = async (doc, id) => {
    if (doc.meshes.has(id)) return doc.meshes.get(id);
    const { tag, body } = doc.objects.get(id);
    const points = [];
    for (const [, x, y, z] of body.matchAll(/<vertex\b[^>]*?\sx="([^"]+)"[^>]*?\sy="([^"]+)"[^>]*?\sz="([^"]+)"/g)) {
      points.push(Number(x), Number(y), Number(z));
      if (points.length % (PAUSE_EVERY * 3) === 0) await pause();
    }
    const pid = attribute(tag, "pid");
    const corners = [];
    const painted = [];
    for (const [, v1, v2, v3, rest] of body.matchAll(/<triangle\b[^>]*?\sv1="(\d+)"[^>]*?\sv2="(\d+)"[^>]*?\sv3="(\d+)"([^>]*)>/g)) {
      corners.push(Number(v1), Number(v2), Number(v3));
      let slot = null;
      if (rest.length > 2) {
        slot = paintSlot(attribute(rest, "paint_color"));
        const p1 = slot === null && doc.groups.size ? attribute(rest, "p1") : null;
        if (p1 !== null) slot = doc.groups.get(`${attribute(rest, "pid") ?? pid}:${p1}`) ?? null;
      }
      painted.push(slot);
      if (painted.length % PAUSE_EVERY === 0) await pause();
    }
    const mesh = { points, corners, painted, slot: doc.groups.get(`${pid}:${attribute(tag, "pindex") ?? 0}`) ?? null };
    doc.meshes.set(id, mesh);
    return mesh;
  };

  const bySlot = new Map();
  let triangles = 0;
  let on = null; // the plate being placed
  const place = async (doc, id, matrix, slot, top, depth) => {
    const object = doc?.objects.get(id);
    if (!object || depth > 12) return;
    if (object.body.includes("<mesh")) {
      const { points, corners, painted, slot: own } = await meshOf(doc, id);
      triangles += painted.length;
      if (triangles > MAX_TRIANGLES) throw new Error("too detailed to draw");
      for (let face = 0; face < painted.length; face += 1) {
        const use = painted[face] ?? own ?? slot;
        const key = `${on}:${use}`;
        if (!bySlot.has(key)) bySlot.set(key, { slot: use, plate: on, positions: [] });
        const out = bySlot.get(key).positions;
        for (let corner = 0; corner < 3; corner += 1) {
          const at = corners[face * 3 + corner] * 3;
          const [x, y, z] = [points[at], points[at + 1], points[at + 2]];
          for (let k = 0; k < 3; k += 1) out.push(x * matrix[k] + y * matrix[3 + k] + z * matrix[6 + k] + matrix[9 + k]);
        }
        if (face % PAUSE_EVERY === PAUSE_EVERY - 1) await pause();
      }
    }
    for (const [, tag] of object.body.matchAll(/<component\b([^>]*)>/g)) {
      const child = attribute(tag, "objectid");
      const key = `${top}:${child}`;
      if (skipped.has(key)) continue;
      const path = tag.match(/\s(?:\w+:)?path="([^"]*)"/)?.[1];
      const within = then(readTransform(attribute(tag, "transform")), matrix);
      await place(path ? await open(path) : doc, child, within, slots.get(key) ?? slot, top, depth + 1);
    }
  };

  const build = main.xml.slice(main.xml.lastIndexOf("<build"));
  const items = [...build.matchAll(/<item\b([^>]*)>/g)].map(([, tag]) => ({ id: attribute(tag, "objectid"), tag }));
  const onPlate = plate === null ? [] : items.filter((item) => plateOf.get(item.id) === plate);
  for (const { id, tag } of onPlate.length ? onPlate : items) {
    if (attribute(tag, "printable") === "0") continue;
    on = plateOf.get(id) ?? null;
    await place(main, id, readTransform(attribute(tag, "transform")), slots.get(id) ?? 0, id, 0);
  }
  const parts = [...bySlot.values()].map((part) => ({ ...part, positions: new Float32Array(part.positions) }));
  if (!parts.length) throw new Error("nothing to draw");
  return { palette, parts };
}

/**
 * The palette with some of a print's colors changed, `changes` pairs of the color it names and the one to draw: every
 * slot of that color, or the nearest one. A pair no slot is near changes nothing; null where that's all of them.
 *
 * A site can name other colors than the file has. So a color no slot is near goes by its place instead: `named` is the
 * print's colors in order, `used` the slots its shapes are in, and with as many of each, the third is the third.
 */
export function recolor(palette, changes, distance, named = [], used = []) {
  const byPlace = named.length && named.length === used.length ? used.toSorted((a, b) => a - b) : null;
  const out = [...palette];
  let hit = false;
  for (const [from, to] of changes) {
    const near = palette.map((color) => (color ? distance(color, from) : Infinity));
    const least = Math.min(Infinity, ...near);
    if (least > 6) {
      const slot = byPlace?.[named.indexOf(from)];
      if (slot !== undefined) {
        out[slot] = to;
        hit = true;
      }
      continue;
    }
    hit = true;
    near.forEach((delta, i) => {
      if (delta <= Math.max(least, 1)) out[i] = to;
    });
  }
  return hit ? out : null;
}
