// The window: the printers and what's in them along the top, and below them the library's models that print with it.

import { byColor, colorsOf, MAX_PICKS, plateWith } from "./bycolor.js";
import { nameOf, normaliseHex } from "./colour.js";
import { openEditor } from "./editor.js";
import { changesOf, editFrom } from "./edits.js";
import { evaluate, family, groupParts, hasClose, hasShort, MODES, needsOf, plateRange } from "./match.js";
import { isSpecial, paintCss, paintOf, paintText, readPaint } from "./paint.js";
import { openLibrary } from "./library.js";
import { createPictures, drawable, DRAW_BY_ITSELF } from "./pictures.js";
import { fetchLoaded, undercolored } from "./spoolswitch.js";

const TABS = ["ready", "one", "swap", "missing", "unknown"];
/** The other view's: models by a picked color, exact, close, and those that name none. */
const COLOR_TABS = ["same", "close", "none"];
const SHOWN = 60;
/** How often what's loaded is looked at again while the window is open. */
const EVERY_MS = 60_000;
const VIEW_KEY = "view";

const escapeHtml = (text) =>
  String(text ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// Only checked "#RRGGBB" colors reach a style: colour.js made every one.
/** A swatch of a paint (paint.js), or of one that isn't known. */
const swatch = (paint, size = "") =>
  paint
    ? `<span class="rp-sw ${size}" style="background:${paintCss(paint)}" aria-hidden="true"></span>`
    : `<span class="rp-sw rp-what ${size}" aria-hidden="true"></span>`;
const spoolSwatch = (spool, size) => swatch(paintOf(spool), size);
const needSwatch = (need) => swatch(need.special ?? need.color);

const COLOR_WORDS = { lightGrey: "light gray", grey: "gray", darkGrey: "dark gray", cyan: "sky blue" };
const solidWord = (hex) => COLOR_WORDS[nameOf(hex)] ?? nameOf(hex);
/** A paint in words: "green (#00AE42)", "clear", "red/blue gradient". */
function colorWord(text) {
  const paint = readPaint(text);
  if (paint.kind === "solid") return `${solidWord(text)} (${text})`;
  if (paint.kind === "see") return paint.opacity <= 0.3 ? "clear" : `see-through ${solidWord(paint.colors[0])}`;
  return `${[...new Set(paint.colors.map(solidWord))].join("/")} ${paint.gradient ? "gradient" : "multicolor"}`;
}
const needName = (need) => [need.type, (need.special ?? need.color) && colorWord(need.special ?? need.color)].filter(Boolean).join(" ");
const spoolName = (spool) => `${[spool.brand, spool.name || spool.material].filter(Boolean).join(" ")} (#${spool.id})`;

export default async function mount(thingport) {
  const { root, storage, models, t } = thingport;
  const at = (name) => root.querySelector(`[data-${name}]`);
  const el = { printers: at("printers"), tabs: at("tabs"), search: at("search"), mode: at("mode"), min: at("min"), notes: at("notes"), list: at("list"), by: at("by"), picker: at("picker"), refresh: root.querySelector('[data-act="refresh"]') };
  const library = openLibrary(thingport);

  // What's picked, kept for next time: printers left out, how colors compare, the fewest colors and the tab.
  const view = { off: [], mode: "close", min: 1, tab: "ready", by: "loaded", colorTab: "same", picks: [], shownIn: null, all: false, material: "", hushed: [] };
  const kept = await storage.get(VIEW_KEY).catch(() => null);
  if (kept && typeof kept === "object") {
    if (Array.isArray(kept.off)) view.off = kept.off.filter((key) => typeof key === "string");
    if (MODES.includes(kept.mode)) view.mode = kept.mode;
    if ([1, 2, 3, 4].includes(kept.min)) view.min = kept.min;
    if (TABS.includes(kept.tab)) view.tab = kept.tab;
    if (kept.by === "color") view.by = "color";
    if (COLOR_TABS.includes(kept.colorTab)) view.colorTab = kept.colorTab;
    if (Array.isArray(kept.picks)) view.picks = [...new Set(kept.picks.map(paintText).filter(Boolean))].slice(0, MAX_PICKS);
    view.shownIn = view.picks.includes(kept.shownIn) ? kept.shownIn : (view.picks[0] ?? null);
    view.all = kept.all === true;
    if (Array.isArray(kept.hushed)) view.hushed = kept.hushed.filter(Number.isInteger);
    if (typeof kept.material === "string") view.material = kept.material;
  }
  const saveView = () => void storage.set(VIEW_KEY, view).catch(() => {});

  let loaded = null;
  let results = null;
  let byColors = null;
  const pictures = createPictures(thingport, el.list);
  let query = "";
  let shown = SHOWN;
  let closed = false;
  let busy = false;
  let libraryRead = false;
  let progress = null;
  let reading = null; // { done, total, stop }
  const problems = { printers: null, library: null, failed: 0 };

  el.printers.setAttribute("aria-label", t("printers"));
  el.search.placeholder = t("filter.search");
  el.search.setAttribute("aria-label", t("filter.search"));
  el.mode.innerHTML = MODES.map((mode) => `<option value="${mode}">${escapeHtml(t(`color.${mode}`))}</option>`).join("");
  el.mode.value = view.mode;
  el.mode.setAttribute("aria-label", t("filter.colors"));
  el.min.innerHTML = [1, 2, 3, 4].map((n) => `<option value="${n}">${escapeHtml(t(`filter.min${n}`))}</option>`).join("");
  el.min.value = String(view.min);
  el.min.setAttribute("aria-label", t("filter.colors"));

  const inColors = () => view.by === "color";
  const spoolsAll = () => [...loaded.printers.flatMap((printer) => printer.slots.flatMap((slot) => slot.spool ?? [])), ...loaded.shelf];
  const isOn = (printer) => !view.off.includes(printer.key);

  function drawViews() {
    el.by.innerHTML = ["loaded", "color"]
      .map((by) => `<button type="button" data-by="${by}" aria-pressed="${view.by === by}">${escapeHtml(t(`by.${by}`))}</button>`)
      .join("");
    el.printers.hidden = inColors();
    el.picker.hidden = !inColors();
    el.mode.hidden = inColors();
  }

  /** The colors to pick from: what's loaded, the rest of the inventory, and any other. */
  function drawPicker() {
    const row = (title, spools) => {
      const colors = colorsOf(spools);
      if (!colors.length) return "";
      const dots = colors
        .map(({ hex, spools: of }) => {
          const names = of.slice(0, 4).map(spoolName).join("; ");
          const said = `${colorWord(hex)}: ${names}${of.length > 4 ? ` +${of.length - 4}` : ""}`;
          return `<button type="button" class="rp-dot" data-pick="${hex}" aria-pressed="${view.picks.includes(hex)}" title="${escapeHtml(said)}" aria-label="${escapeHtml(said)}" style="background:${paintCss(hex)}"></button>`;
        })
        .join("");
      return `<div class="rp-dots"><span class="rp-dim">${escapeHtml(title)}</span><div>${dots}</div></div>`;
    };
    const spools = loaded ? spoolsAll() : [];
    const mine = spools.filter((spool) => !view.material || family(spool.material) === view.material);
    const families = [...new Set(spools.map((spool) => family(spool.material)).filter(Boolean))].toSorted();
    if (view.material && !families.includes(view.material)) families.push(view.material);
    const onShelf = new Set((loaded?.shelf ?? []).map((spool) => spool.id));
    const chips = view.picks
      .map((hex) => {
        const word = colorWord(hex);
        return `<span class="rp-chip${view.shownIn === hex ? " rp-on" : ""}"><button type="button" data-show="${hex}" aria-pressed="${view.shownIn === hex}" title="${escapeHtml(t("pick.show"))}">${swatch(hex)}${escapeHtml(word)}</button><button type="button" data-drop="${hex}" aria-label="${escapeHtml(t("pick.remove", { color: word }))}">×</button></span>`;
      })
      .join("");
    const several = view.picks.length > 1;
    const scroll = el.picker.querySelector(".rp-shelf")?.scrollTop ?? 0;
    el.picker.innerHTML = `
      <div class="rp-shelf">${row(t("pick.loaded"), mine.filter((spool) => !onShelf.has(spool.id)))}${row(t("pick.shelf"), mine.filter((spool) => onShelf.has(spool.id)))}</div>
      <div class="rp-bar">
        <label class="rp-any"><input type="color" data-any value="${(view.shownIn && !isSpecial(view.shownIn) ? view.shownIn : "#2E9D57").toLowerCase()}">${escapeHtml(t("pick.other"))}</label>
        <select class="rp-field" data-material aria-label="${escapeHtml(t("pick.material"))}"><option value="">${escapeHtml(t("pick.anyMaterial"))}</option>${families.map((name) => `<option${name === view.material ? " selected" : ""}>${escapeHtml(name)}</option>`).join("")}</select>
        ${chips}
        ${several ? `<select class="rp-field" data-all aria-label="${escapeHtml(t("pick.how"))}"><option value="any"${view.all ? "" : " selected"}>${escapeHtml(t("pick.uses.any"))}</option><option value="all"${view.all ? " selected" : ""}>${escapeHtml(t("pick.uses.all"))}</option></select>` : ""}
      </div>${several ? `<div class="rp-dim">${escapeHtml(t("pick.hint"))}</div>` : ""}`;
    const shelf = el.picker.querySelector(".rp-shelf");
    if (shelf) shelf.scrollTop = scroll;
  }

  function drawPrinters() {
    el.printers.innerHTML = (loaded?.printers ?? [])
      .map((printer) => {
        const slots = printer.slots
          .map((slot) => {
            const { spool, conflict } = slot;
            let title = t("slot.emptyTitle", { slot: slot.label });
            let mark = '<span class="rp-sw rp-l rp-none" aria-hidden="true"></span>';
            let word = t("slot.empty");
            if (conflict.length) {
              title = t("slot.conflict", { slot: slot.label, ids: conflict.join(", #") });
              mark = swatch(null, "rp-l");
              word = t("slot.twice");
            } else if (spool) {
              const facts = [spoolName(spool), spool.material, spool.grams !== null && `${spool.grams} g`, !spool.colors.length && t("slot.noColor")];
              title = `${slot.label}: ${facts.filter(Boolean).join(" · ")}`;
              mark = spoolSwatch(spool, "rp-l");
              word = spool.material;
            }
            return `<span class="rp-slot" title="${escapeHtml(title)}">${mark}<span>${escapeHtml(slot.label)} ${escapeHtml(word)}</span></span>`;
          })
          .join("");
        return `<button type="button" class="rp-printer" data-printer="${escapeHtml(printer.key)}" aria-pressed="${isOn(printer)}"><b>${escapeHtml(printer.name)}</b><span class="rp-slots">${slots}</span></button>`;
      })
      .join("");
  }

  function drawNotes() {
    const notes = [];
    const note = (text, bad = false, button = "") => notes.push(`<div class="rp-note${bad ? " rp-bad" : ""}"><span>${escapeHtml(text)}</span>${button}</div>`);
    if (problems.printers) note(t("error.printers", { error: problems.printers }), true);
    if (problems.library) note(t("error.library", { error: problems.library }), true);
    if (problems.failed) note(t("error.failed", { count: problems.failed }), true);
    const plain = loaded ? undercolored(spoolsAll()).filter((spool) => !view.hushed.includes(spool.id)) : [];
    if (plain.length)
      notes.push(
        `<div class="rp-note"><details><summary>${escapeHtml(t(plain.length === 1 ? "several.one" : "several.many", { count: plain.length }))}</summary><div class="rp-dim">${escapeHtml(t("several.fix"))}</div><ul>${plain.map((spool) => `<li>${spoolSwatch(spool)} ${escapeHtml(spoolName(spool))}${spool.location ? ` · ${escapeHtml(spool.location)}` : ""}</li>`).join("")}</ul></details><button type="button" class="rp-btn" data-act="hush">${escapeHtml(t("several.hide"))}</button></div>`,
      );
    if (progress) note(t("progress", progress));
    if (reading) note(t("missing.progress", reading), false, `<button type="button" class="rp-btn" data-act="stop">${escapeHtml(t("missing.stop"))}</button>`);
    else if ((inColors() ? view.colorTab === "none" : view.tab === "unknown") && libraryRead && !busy) {
      const count = library.unread().length;
      if (count) note(t("missing.text", { count }), false, `<button type="button" class="rp-btn" data-act="read">${escapeHtml(t("missing.read"))}</button>`);
    }
    const opened = el.notes.querySelector("details")?.open;
    el.notes.innerHTML = notes.join("");
    if (opened) el.notes.querySelector("details")?.setAttribute("open", "");
  }

  /** Every model against the picked colors. */
  function workColors() {
    byColors = null;
    if (!libraryRead || !view.picks.length) return;
    const how = { all: view.all, material: view.material || null };
    byColors = library.models().map((model, order) => ({ model, order, result: byColor(model, view.picks, how) }));
  }

  /** Every model against the picked printers, or colors. */
  function work() {
    if (inColors()) return workColors();
    if (!loaded || !libraryRead) return;
    const printers = loaded.printers.filter(isOn);
    results = library
      .models()
      .map((model, order) => ({ model, order, result: evaluate(model, { printers, inventory: loaded.printers, shelf: loaded.shelf, mode: view.mode }) }));
  }

  const tabOf = ({ status, swaps }) => (status === "tooMany" ? "missing" : status === "swap" && swaps.length === 1 ? "one" : status);
  /** How the one spool to load matches, which the "one" tab lists apart: 0 exact, 1 close. */
  const closeness = (result) => (tabOf(result) === "one" && result.swaps[0].grade === "close" ? 1 : 0);

  function matching() {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return results.filter(
      ({ model, result }) =>
        words.every((one) => model.name.toLowerCase().includes(one)) &&
        (result.status === "unknown" ? view.min === 1 : result.needs.length >= view.min),
    );
  }

  /** The nearest fits first, by group; then the most colors, then the newest. */
  function inOrder(a, b) {
    const [x, y] = [a.result, b.result];
    return (
      closeness(x) - closeness(y) ||
      Number(hasShort(x)) - Number(hasShort(y)) ||
      x.swaps.length - y.swaps.length ||
      Number(hasClose(x)) - Number(hasClose(y)) ||
      y.needs.length - x.needs.length ||
      a.order - b.order
    );
  }

  function row({ need, pick }) {
    const wanted = needSwatch(need);
    if (!pick) return `<li title="${escapeHtml(needName(need))}">${wanted}–</li>`;
    const { slot, loading } = pick;
    const said = `${needName(need)} → ${slot.label}: ${spoolName(slot.spool)}`;
    return `<li title="${escapeHtml(said)}"><span class="rp-pair">${wanted}${spoolSwatch(slot.spool)}</span>${escapeHtml(slot.label)}${loading ? ` <i>${escapeHtml(t("row.load"))}</i>` : ""}</li>`;
  }

  const placeOf = ({ spool, inSlot }) => (inSlot ? `${inSlot.printer.name} ${inSlot.slot.label}` : spool.location);
  const gradeWord = (found) => t(`grade.${found.grade}`);

  function swapLine({ need, spool, inSlot, grade, printer, slot, others, after }, several) {
    if (!spool) return `<div class="rp-swap">${needSwatch(need)}<span>${escapeHtml(t("swap.none", { need: needName(need) }))}</span></div>`;
    const from = placeOf({ spool, inSlot });
    const label = several ? `${printer.name} ${slot.label}` : slot.label;
    const words = escapeHtml(t(from ? "swap.load.from" : "swap.load", { spool: spoolName(spool), from, slot: "\u0000" }));
    // The slot opens on its page in SpoolSwitch, where the change is made.
    const link = `<a href="${escapeHtml(`${loaded.base}/s/${encodeURIComponent(slot.key)}`)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`;
    const more = [
      after.length && t("swap.after", { plates: plateRange(after) }),
      others.length && t("swap.or", { names: others.map((o) => `${spoolName(o.spool)}${placeOf(o) ? `, ${placeOf(o)}` : ""} (${gradeWord(o)})`).join("; ") }),
    ].filter(Boolean);
    return `<div class="rp-swap">${spoolSwatch(spool)}<span>${words.replace("\u0000", () => link)} <b class="rp-grade rp-${grade}">${escapeHtml(gradeWord({ grade }))}</b>${more.map((line) => `<br><span class="rp-dim">${escapeHtml(line)}</span>`).join("")}</span></div>`;
  }

  /** The button that sets a model's colors, and a word where they've been set. */
  function editLine(model, file) {
    const target = file ?? model.files[0] ?? drawable(model.all);
    if (!target) return "";
    const set = target.edited ? `<span class="rp-edited">${escapeHtml(t("edit.done"))}</span>` : "";
    return `<div class="rp-rows">${set}<button type="button" class="rp-link" data-edit="${escapeHtml(model.id)}" data-file="${escapeHtml(target.id)}">${escapeHtml(t(file || target.edited ? "edit.open" : "edit.set"))}</button></div>`;
  }

  function card({ model, result }) {
    const { status, parts, swaps, file, needs } = result;
    const printersUsed = [...new Map(parts.map((part) => [part.printer.key, part.printer])).values()];
    const names = printersUsed.map((printer) => printer.name).join(", ");
    const several = printersUsed.length > 1;
    const lines = [];
    const dim = (text) => lines.push(`<div class="rp-dim">${escapeHtml(text)}</div>`);
    if (status === "unknown") dim(t("result.unknown"));
    else if (status === "tooMany") lines.push(`<div class="rp-where">${escapeHtml(t("result.tooMany", { count: needs.length }))}</div>`);
    else lines.push(`<div class="rp-where${status === "ready" ? " rp-ok" : ""}">${escapeHtml(t(`result.${status}`, { names }))}</div>`);
    for (const part of groupParts(parts)) {
      if (part.plates.length) {
        const all = part.plates.length === parts.length;
        const label = all ? t("plate.all", { count: parts.length }) : t(part.plates.length > 1 ? "plate.many" : "plate.one", { plates: plateRange(part.plates) });
        dim(several ? `${label}: ${part.printer.name}` : label);
      }
      lines.push(`<ul class="rp-rows">${part.rows.map(row).join("")}</ul>`);
      if (part.also.length && status !== "tooMany")
        dim(t(part.plates.length ? "plate.also" : "result.also", { names: part.also.map((p) => p.name).join(", ") }));
    }
    for (const swap of swaps) lines.push(swapLine(swap, several));
    if (status !== "unknown") {
      if (hasShort(result)) lines.push(`<div class="rp-warn">${escapeHtml(t("warn.short"))}</div>`);
      if (hasClose(result)) dim(t("warn.close"));
      if (result.blindPlates) dim(t("warn.plates", { count: result.blindPlates }));
      if (model.files.length > 1) dim(t("result.profile", { name: file.profile.name || file.name }));
      if (result.unsliced && needs.length > 1) dim(t("warn.unsliced"));
    }
    lines.push(editLine(model, file));
    const open = `data-open="${escapeHtml(model.id)}"`;
    return `<article class="rp-card"><button type="button" class="rp-pic" ${open} tabindex="-1" aria-hidden="true">${model.thumbnail ? `<img src="${escapeHtml(model.thumbnail)}" alt="" loading="lazy">` : ""}</button><div class="rp-body"><button type="button" class="rp-name" ${open}>${escapeHtml(model.name)}</button>${lines.join("")}</div></article>`;
  }

  /** The cards, the "one" tab's under a heading for each way the spool to load matches. */
  function cards(here) {
    const page = here.slice(0, shown);
    if (view.tab !== "one" || view.mode === "any") return page.map(card).join("");
    return [0, 1]
      .map((close) => {
        const count = here.filter(({ result }) => closeness(result) === close).length;
        const drawn = page.filter(({ result }) => closeness(result) === close);
        return drawn.length ? `<h3 class="rp-head">${escapeHtml(t(close ? "one.close" : "one.same", { count }))}</h3>${drawn.map(card).join("")}` : "";
      })
      .join("");
  }

  const picture = (model) => (model.thumbnail ? `<img src="${escapeHtml(model.thumbnail)}" alt="" loading="lazy">` : "");

  /** What to draw a card's picture as, or null to leave the model's own. */
  function pictureJob({ model, result }) {
    if (result.status === "none") {
      const file = drawable(model.all);
      return file && { kind: "tint", fileId: file.id, color: view.shownIn, large: false };
    }
    const hit = result.status === "close" ? result.hits.find((one) => one.grade === "close") : null;
    const file = model.all.find((one) => one.id === result.file.id);
    // An exact match is shown as it is, unless its colors were set here.
    if (!file || (!hit && !result.file.edited)) return null;
    const shown = hit ?? result.hits[0];
    const color = hit ? hit.pick : (shown.need.special ?? shown.need.color);
    // One filament: the whole of it changes, so Thingport's own render does.
    if (result.needs.length === 1) return { kind: "tint", fileId: file.id, color, large: false };
    const own = result.file.original ?? result.file.profile;
    const from = shown.need.was ?? shown.need.color;
    const changes = [...changesOf(result.file.edit, own).filter(([was]) => was !== from), ...(from ? [[from, color]] : [])];
    return { kind: "draw", modelId: model.id, fileId: file.id, plate: plateWith(result.file.profile, shown.need), changes, named: needsOf(own.filaments).map((need) => need.color), color, large: file.size > DRAW_BY_ITSELF };
  }

  function colorCard(entry, i) {
    const { model, result } = entry;
    const job = pictureJob(entry);
    const lines = result.hits.map(
      ({ pick, need, grade }) =>
        `<div class="rp-swap"><span class="rp-pair">${needSwatch(need)}${swatch(pick)}</span><span>${escapeHtml(needName(need))} <b class="rp-grade rp-${grade}">${escapeHtml(t(`grade.${grade}`))}</b></span></div>`,
    );
    const rest = result.needs.filter((need) => !result.hits.some((hit) => hit.need === need));
    if (rest.length)
      lines.push(`<div class="rp-rows"><span class="rp-dim">${escapeHtml(t("color.also"))}</span>${rest.map((need) => `<span title="${escapeHtml(needName(need))}">${needSwatch(need)}</span>`).join("")}</div>`);
    if (result.file && model.files.length > 1) lines.push(`<div class="rp-dim">${escapeHtml(t("result.profile", { name: result.file.profile.name || result.file.name }))}</div>`);
    if (job) lines.push(`<div class="rp-dim" data-caption>${escapeHtml(t(job.large ? "color.original" : "color.drawing"))}</div>`);
    lines.push(editLine(model, result.file));
    const open = `data-open="${escapeHtml(model.id)}"`;
    const ask = job?.large ? `<button type="button" class="rp-btn" data-draw="${i}">${escapeHtml(t("color.show"))}</button>` : "";
    return `<article class="rp-card rp-tall" data-card="${i}"><button type="button" class="rp-pic" ${open} tabindex="-1" aria-hidden="true">${picture(model)}</button><div class="rp-body"><button type="button" class="rp-name" ${open}>${escapeHtml(model.name)}</button>${lines.join("")}${ask}</div></article>`;
  }

  /** Starts a card's picture, its caption saying which color it's in, or that it's the model's own. */
  function startPicture(card, entry, asked = false) {
    const job = pictureJob(entry);
    if (!job || (job.large && !asked)) return;
    const caption = card.querySelector("[data-caption]");
    const say = (key) => caption && (caption.textContent = t(key, { color: colorWord(job.color) }));
    if (asked) say("color.drawing");
    pictures[asked ? "now" : "watch"](card.querySelector(".rp-pic"), { ...job, done: () => say("color.shown"), failed: () => say("color.failed") });
  }

  let onScreen = [];
  function drawColors() {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const found = (byColors ?? []).filter(
      ({ model, result }) =>
        words.every((one) => model.name.toLowerCase().includes(one)) && (result.status === "none" ? view.min === 1 : result.needs.length >= view.min),
    );
    el.tabs.innerHTML = COLOR_TABS.map((tab) => {
      const count = byColors ? ` ${found.filter(({ result }) => result.status === tab).length}` : "";
      return `<button type="button" data-tab="${tab}" aria-pressed="${view.colorTab === tab}">${escapeHtml(t(`tab.color.${tab}`))}${count}</button>`;
    }).join("");
    onScreen = [];
    if (!byColors) {
      el.list.innerHTML = `<div class="rp-empty">${escapeHtml(t(view.picks.length ? (busy ? "loading" : "empty.none") : "pick.first"))}</div>`;
      return;
    }
    const here = found
      .filter(({ result }) => result.status === view.colorTab)
      .toSorted((a, b) => (view.colorTab === "close" ? a.result.delta - b.result.delta : 0) || a.order - b.order);
    if (!here.length) {
      el.list.innerHTML = `<div class="rp-empty">${escapeHtml(t(query || view.min > 1 ? "empty.none" : `empty.color.${view.colorTab}`))}</div>`;
      return;
    }
    onScreen = here.slice(0, shown);
    el.list.innerHTML = `<div class="rp-grid rp-pics">${onScreen.map(colorCard).join("")}</div>${moreButton(here.length - shown)}`;
    for (const card of el.list.querySelectorAll("[data-card]")) startPicture(card, onScreen[Number(card.dataset.card)]);
  }

  const moreButton = (rest) =>
    rest > 0 ? `<div class="rp-more"><button type="button" class="rp-btn" data-act="more">${escapeHtml(t("more", { count: Math.min(rest, SHOWN) }))}</button></div>` : "";

  function drawList() {
    pictures.clear();
    if (inColors()) return drawColors();
    const found = results ? matching() : [];
    el.tabs.innerHTML = TABS.map((tab) => {
      const count = results ? ` ${found.filter(({ result }) => tabOf(result) === tab).length}` : "";
      return `<button type="button" data-tab="${tab}" aria-pressed="${view.tab === tab}">${escapeHtml(t(`tab.${tab}`))}${count}</button>`;
    }).join("");
    if (!results) {
      el.list.innerHTML = busy ? `<div class="rp-empty">${escapeHtml(t("loading"))}</div>` : "";
      return;
    }
    const here = found.filter(({ result }) => tabOf(result) === view.tab).toSorted(inOrder);
    if (!here.length) {
      el.list.innerHTML = `<div class="rp-empty">${escapeHtml(t(query || view.min > 1 ? "empty.none" : `empty.${view.tab}`))}</div>`;
      return;
    }
    el.list.innerHTML = `<div class="rp-grid">${cards(here)}</div>${moreButton(here.length - shown)}`;
  }

  function draw() {
    if (closed) return;
    el.refresh.disabled = busy || Boolean(reading);
    el.refresh.textContent = t(busy ? "refreshing" : "refresh");
    drawViews();
    if (inColors()) drawPicker();
    else drawPrinters();
    drawNotes();
    drawList();
  }

  let lastLoaded = "";
  async function readPrinters() {
    try {
      const next = await fetchLoaded(thingport);
      if (closed) return false;
      const had = problems.printers;
      problems.printers = null;
      const said = JSON.stringify(next);
      if (said === lastLoaded && !had) return false;
      lastLoaded = said;
      loaded = next;
    } catch (error) {
      if (closed) return false;
      problems.printers = error?.message || String(error);
    }
    return true;
  }

  async function readLibrary() {
    try {
      const { failed } = await library.update({
        stopped: () => closed,
        onProgress: (now) => {
          progress = now;
          if (!closed) drawNotes();
        },
      });
      problems.library = null;
      problems.failed = failed;
      libraryRead = true;
    } catch (error) {
      problems.library = error?.message || String(error);
    }
    progress = null;
  }

  async function refresh() {
    if (busy || reading) return;
    busy = true;
    draw();
    await Promise.all([readPrinters().then((changed) => changed && !closed && (inColors() ? drawPicker() : drawPrinters())), readLibrary()]);
    busy = false;
    if (closed) return;
    work();
    draw();
  }

  /** Only what's loaded, quietly: nothing is drawn again unless it changed. */
  async function look() {
    if (busy || closed || document.visibilityState !== "visible") return;
    if ((await readPrinters()) && !closed) {
      work();
      draw();
    }
  }

  async function readMissing() {
    if (busy || reading) return;
    let stop = false;
    reading = { done: 0, total: library.unread().length };
    stopReading = () => (stop = true);
    draw();
    const { found, done } = await library.readMissing({
      stopped: () => stop || closed,
      onProgress: (now) => {
        reading = now;
        if (!closed) drawNotes();
      },
    });
    reading = null;
    if (closed) return;
    work();
    draw();
    thingport.ui.toast(t("missing.done", { found, done }), "info");
  }
  let stopReading = () => {};

  /** Picks a color or lets it go; the last picked is the one models with no color are shown in. */
  function togglePick(hex) {
    if (view.picks.includes(hex)) view.picks = view.picks.filter((one) => one !== hex);
    else view.picks = [...view.picks.slice(-(MAX_PICKS - 1)), hex];
    view.shownIn = view.picks.includes(hex) ? hex : view.picks.includes(view.shownIn) ? view.shownIn : (view.picks.at(-1) ?? null);
    shown = SHOWN;
    work();
    // Few models are set to clear or a gradient: the ones that name no color are what there is to look at.
    if (isSpecial(hex) && view.shownIn === hex && !byColors?.some(({ result }) => result.status === "same" || result.status === "close")) view.colorTab = "none";
    draw();
    el.picker.querySelector(`[data-pick="${hex}"]`)?.focus();
  }

  el.picker.addEventListener("change", (event) => {
    const { target } = event;
    if (target.matches("[data-any]")) {
      const hex = normaliseHex(target.value);
      if (hex && !view.picks.includes(hex)) togglePick(hex);
    } else {
      if (target.matches("[data-all]")) view.all = target.value === "all";
      else view.material = target.value;
      shown = SHOWN;
      work();
      draw();
    }
    saveView();
  });

  let closeEditor = null;
  /** The dialog for one file's colors; what's saved is worked through at once. */
  function edit(modelId, fileId) {
    const model = library.models().find((one) => one.id === modelId);
    if (!model || closeEditor) return;
    const file = model.files.find((one) => one.id === fileId);
    const own = file?.edited ? file.original : (file?.profile ?? null);
    closeEditor = openEditor({
      host: root.querySelector(".rp"),
      t,
      look: { escapeHtml, swatch, colorWord, spoolName },
      name: model.files.length > 1 && file ? `${model.name} (${own?.name || file.name})` : model.name,
      profile: own,
      edit: file?.edit ?? null,
      spools: loaded ? spoolsAll() : [],
      onSave: async (rows) => {
        try {
          await library.setEdit(fileId, rows && editFrom(own, rows));
        } catch (error) {
          thingport.ui.toast(t("edit.failed", { error: error?.message || String(error) }), "error");
          return false;
        }
        if (!closed) {
          const top = el.list.scrollTop;
          work();
          draw();
          el.list.scrollTop = top;
        }
        return true;
      },
      onClose: () => {
        closeEditor = null;
        root.querySelector(`[data-edit="${CSS.escape(modelId)}"]`)?.focus();
      },
    });
  }

  root.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    const { printer, tab, open, act, by, pick, show, drop, draw: ask, edit: editing, file } = button.dataset;
    if (open) return models.open(open);
    if (editing) return edit(editing, file);
    if (act === "refresh") return void refresh();
    if (act === "read") return void readMissing();
    if (act === "hush") {
      view.hushed = [...new Set([...view.hushed, ...undercolored(spoolsAll()).map((spool) => spool.id)])];
      saveView();
      return drawNotes();
    }
    if (act === "stop") return stopReading();
    if (act === "more") {
      shown += SHOWN;
      return drawList();
    }
    if (ask) {
      button.remove();
      return startPicture(el.list.querySelector(`[data-card="${ask}"]`), onScreen[Number(ask)], true);
    }
    if (by) {
      view.by = by;
      shown = SHOWN;
      work();
      draw();
      el.by.querySelector(`[data-by="${by}"]`)?.focus();
    } else if (pick) togglePick(pick);
    else if (drop) togglePick(drop);
    else if (show) {
      view.shownIn = show;
      drawPicker();
      drawList();
      el.picker.querySelector(`[data-show="${show}"]`)?.focus();
    } else if (tab) {
      view[inColors() ? "colorTab" : "tab"] = tab;
      shown = SHOWN;
      el.list.scrollTop = 0;
      drawNotes();
      drawList();
      el.tabs.querySelector(`[data-tab="${tab}"]`)?.focus();
    } else if (printer) {
      view.off = view.off.includes(printer) ? view.off.filter((key) => key !== printer) : [...view.off, printer];
      work();
      draw();
      [...el.printers.children].find((one) => one.dataset.printer === printer)?.focus();
    } else return;
    saveView();
  });
  el.search.addEventListener("input", () => {
    query = el.search.value;
    shown = SHOWN;
    drawList();
  });
  el.mode.addEventListener("change", () => {
    view.mode = el.mode.value;
    saveView();
    work();
    drawList();
  });
  el.min.addEventListener("change", () => {
    view.min = Number(el.min.value);
    saveView();
    drawList();
  });

  const timer = setInterval(() => void look(), EVERY_MS);
  const back = () => void look();
  document.addEventListener("visibilitychange", back);
  void refresh();
  return () => {
    closed = true;
    clearInterval(timer);
    document.removeEventListener("visibilitychange", back);
    pictures.close();
  };
}
