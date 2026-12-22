// The library's filaments. Thingport's list of models leaves out what a print profile's page and its slices say, so
// each model with a 3MF is read once on its own and what it needs is kept in the tool's storage; after that only new
// and changed models are read.

import { applyEdit, EDITS_KEY, readEdits } from "./edits.js";

/** The shape of what's kept: raise it when that changes, and everything is read again. */
const VERSION = 1;
const PREFIX = `facts${VERSION}:`;
/** Storage takes 1 MB a value: shards stay well under it. */
const SHARD = 400_000;
const PAGE = 200;
const AT_ONCE = 4;

export const isProject = (file) => /\.3mf$/i.test(file.name);

/** What says a model's files are the ones read: a hash of their ids and sizes. */
export function signature(model) {
  let hash = 5381;
  for (const char of model.files.map((file) => `${file.id}:${file.size}`).join("|"))
    hash = ((hash * 33) ^ char.codePointAt(0)) >>> 0;
  return `${model.files.length}.${hash.toString(36)}`;
}

const slim = ({ type, color, grams }) => ({ type, color, grams });

/** What's kept of a model: the files that say their filaments. */
export function factsOf(model) {
  return {
    sig: signature(model),
    at: Date.now(),
    files: model.files
      .filter((file) => file.profile?.filaments?.length)
      .map((file) => ({
        id: file.id,
        name: file.name,
        profile: {
          name: file.profile.name,
          filaments: file.profile.filaments.map(slim),
          plates: (file.profile.plates ?? []).map((plate) => ({
            index: plate.index,
            name: plate.name,
            filaments: plate.filaments.map(slim),
          })),
        },
      })),
  };
}

/** Read so soon after it was added that Thingport may not have been done with its profiles: worth one more read. */
const readEarly = (model, kept, now = Date.now()) =>
  kept.at - Date.parse(model.createdAt ?? "") < 10 * 60_000 && now - kept.at > 60_000;

/** Whether a kept model names a color anywhere. Without one there's nothing to match but the material. */
export const hasColors = (facts) => facts.files.some((file) => file.profile.filaments.some((f) => f.color));

/** Runs `work` over the items a few at a time, until done or `stopped()`. */
async function each(items, work, stopped, atOnce = AT_ONCE) {
  const queue = [...items];
  const lane = async () => {
    while (queue.length && !stopped()) await work(queue.shift());
  };
  await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, lane));
}

export function openLibrary(thingport) {
  const { models, storage } = thingport;
  let facts = new Map();
  let list = [];
  let edits = null;

  async function readKept() {
    facts = new Map();
    const keys = (await storage.keys()).filter((key) => key.startsWith(PREFIX));
    for (const shard of await Promise.all(keys.map((key) => storage.get(key))))
      for (const [id, kept] of Object.entries(shard ?? {})) if (kept?.sig && Array.isArray(kept.files)) facts.set(id, kept);
  }

  /** Keeps what's been read, models no longer in the library left out. */
  async function keep() {
    const present = new Set(list.map((model) => model.id));
    const shards = [];
    let shard = {};
    let size = 0;
    for (const [id, kept] of facts) {
      if (!present.has(id)) continue;
      const cost = JSON.stringify(kept).length + id.length + 6;
      if (size && size + cost > SHARD) {
        shards.push(shard);
        shard = {};
        size = 0;
      }
      shard[id] = kept;
      size += cost;
    }
    shards.push(shard);
    for (const [i, value] of shards.entries()) await storage.set(`${PREFIX}${i}`, value);
    // Shards past the last, and those of an older version.
    for (const key of await storage.keys()) {
      const past = key.startsWith(PREFIX) && Number(key.slice(PREFIX.length)) >= shards.length;
      if (past || (/^facts\d+:/.test(key) && !key.startsWith(PREFIX))) await storage.remove(key);
    }
  }

  async function readList(stopped) {
    const all = new Map();
    for (let offset = 0; !stopped(); offset += PAGE) {
      const page = await models.list({ limit: PAGE, offset });
      for (const model of page.models) all.set(model.id, model);
      if (!page.hasMore || !page.models.length) break;
    }
    return [...all.values()];
  }

  /**
   * Brings the index up to date, `onProgress({ done, total })` as it goes. `fresh` reads every model again. A model
   * that can't be read is counted in `failed` and tried again next time.
   */
  async function update({ fresh = false, onProgress = () => {}, stopped = () => false } = {}) {
    if (!facts.size && !fresh) await readKept().catch(() => {});
    // Not caught: without them, saving one would lose the rest.
    edits ??= readEdits(await storage.get(EDITS_KEY));
    const next = await readList(stopped);
    if (stopped()) return { failed: 0 };
    list = next;
    const stale = list.filter((model) => {
      if (!model.files.some(isProject)) return false;
      const kept = facts.get(model.id);
      return fresh || kept?.sig !== signature(model) || readEarly(model, kept);
    });
    let done = 0;
    let failed = 0;
    if (stale.length) onProgress({ done, total: stale.length });
    await each(
      stale,
      async (model) => {
        try {
          facts.set(model.id, factsOf(await models.get(model.id)));
        } catch {
          failed += 1;
        }
        done += 1;
        onProgress({ done, total: stale.length });
      },
      stopped,
    );
    if (done) await keep();
    return { failed };
  }

  /** Models with a 3MF that names no colors, which Thingport may not have read yet: it does as their page is opened. */
  const unread = () =>
    list.filter((model) => {
      const kept = facts.get(model.id);
      return kept && !kept.asked && !hasColors(kept) && !model.files.some((file) => edits?.has(file.id));
    });

  /**
   * Has Thingport read those models' profiles, as opening their pages would: from the 3MF, and from the site it came
   * from where that lists filaments. One at a time, so a site isn't asked for many at once.
   */
  async function readMissing({ onProgress = () => {}, stopped = () => false, wait = 1000 } = {}) {
    const todo = unread();
    let found = 0;
    let done = 0;
    const ask = async (path, init) => {
      const res = await thingport.api(path, init);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    };
    onProgress({ done, total: todo.length });
    await each(
      todo,
      async (model) => {
        try {
          const path = `/print/${encodeURIComponent(model.id)}/profiles`;
          let state = await ask(`${path}/fill`, { method: "POST" });
          for (let tries = 0; state.filling && tries < 30 && !stopped(); tries += 1) {
            await new Promise((resolve) => setTimeout(resolve, wait));
            state = await ask(path);
          }
          if (stopped() && state.filling) return;
          const kept = factsOf(await models.get(model.id));
          // Read, and there's no more to say: not offered again until its files change.
          facts.set(model.id, state.filling || state.pending ? kept : { ...kept, asked: true });
          if (hasColors(kept)) found += 1;
        } catch {
          // Left as it was, to be tried again.
        }
        done += 1;
        onProgress({ done, total: todo.length });
      },
      stopped,
      1,
    );
    if (done) await keep();
    return { found, done };
  }

  /** A model's files with what's been set for them, those Thingport names no filaments for included. */
  function filesOf(model) {
    const known = new Map((facts.get(model.id)?.files ?? []).map((file) => [file.id, file]));
    return model.files.flatMap(({ id, name }) => {
      const file = known.get(id);
      const edit = edits?.get(id);
      if (!edit) return file ? [file] : [];
      return [{ id, name, profile: applyEdit(file?.profile, edit), original: file?.profile ?? null, edited: true, edit }];
    });
  }

  /** Keeps the colors set for a file, or with null goes back to Thingport's. */
  async function setEdit(fileId, edit) {
    const next = new Map(edits);
    if (edit) next.set(fileId, edit);
    else next.delete(fileId);
    await storage.set(EDITS_KEY, Object.fromEntries(next));
    edits = next;
  }

  return {
    update,
    unread,
    readMissing,
    setEdit,
    /** Every model, with the files that say their filaments. Pictures and names come from the list just read. */
    models: () =>
      list.map((model) => ({
        id: model.id,
        name: model.name,
        thumbnail: model.thumbnail,
        files: filesOf(model),
        all: model.files.map(({ id, name, size }) => ({ id, name, size })),
      })),
  };
}
