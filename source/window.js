// The window: the printers and what's in them along the top, and below them the library's models that print with it.

import { nameOf } from "./colour.js";
import { evaluate, groupParts, hasClose, hasShort, MODES, plateRange } from "./match.js";
import { openLibrary } from "./library.js";
import { fetchLoaded } from "./spoolswitch.js";

const TABS = ["ready", "one", "swap", "missing", "unknown"];
const SHOWN = 60;
/** How often what's loaded is looked at again while the window is open. */
const EVERY_MS = 60_000;
const VIEW_KEY = "view";

const escapeHtml = (text) =>
  String(text ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// Only checked "#RRGGBB" colors reach a style: colour.js made every one.
function swatch(colors, size = "") {
  if (!colors.length) return `<span class="rp-sw rp-what ${size}" aria-hidden="true"></span>`;
  const step = 100 / colors.length;
  const stops = colors.map((c, i) => `${c} ${i * step}% ${(i + 1) * step}%`).join(", ");
  const fill = colors.length > 1 ? `linear-gradient(90deg, ${stops})` : colors[0];
  return `<span class="rp-sw ${size}" style="background:${fill}" aria-hidden="true"></span>`;
}

const COLOR_WORDS = { lightGrey: "light gray", grey: "gray", darkGrey: "dark gray", cyan: "sky blue" };
const colorWord = (hex) => COLOR_WORDS[nameOf(hex)] ?? nameOf(hex);
const needName = (need) => [need.type, need.color && `${colorWord(need.color)} (${need.color})`].filter(Boolean).join(" ");
const spoolName = (spool) => `${[spool.brand, spool.name || spool.material].filter(Boolean).join(" ")} (#${spool.id})`;

export default async function mount(thingport) {
  const { root, storage, models, t } = thingport;
  const at = (name) => root.querySelector(`[data-${name}]`);
  const el = { printers: at("printers"), tabs: at("tabs"), search: at("search"), mode: at("mode"), min: at("min"), notes: at("notes"), list: at("list"), refresh: root.querySelector('[data-act="refresh"]') };
  const library = openLibrary(thingport);

  // What's picked, kept for next time: printers left out, how colors compare, the fewest colors and the tab.
  const view = { off: [], mode: "close", min: 1, tab: "ready" };
  const kept = await storage.get(VIEW_KEY).catch(() => null);
  if (kept && typeof kept === "object") {
    if (Array.isArray(kept.off)) view.off = kept.off.filter((key) => typeof key === "string");
    if (MODES.includes(kept.mode)) view.mode = kept.mode;
    if ([1, 2, 3, 4].includes(kept.min)) view.min = kept.min;
    if (TABS.includes(kept.tab)) view.tab = kept.tab;
  }
  const saveView = () => void storage.set(VIEW_KEY, view).catch(() => {});

  let loaded = null;
  let results = null;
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

  const isOn = (printer) => !view.off.includes(printer.key);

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
              mark = swatch([], "rp-l");
              word = t("slot.twice");
            } else if (spool) {
              const facts = [spoolName(spool), spool.material, spool.grams !== null && `${spool.grams} g`, !spool.colors.length && t("slot.noColor")];
              title = `${slot.label}: ${facts.filter(Boolean).join(" · ")}`;
              mark = swatch(spool.colors, "rp-l");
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
    if (progress) note(t("progress", progress));
    if (reading) note(t("missing.progress", reading), false, `<button type="button" class="rp-btn" data-act="stop">${escapeHtml(t("missing.stop"))}</button>`);
    else if (view.tab === "unknown" && libraryRead && !busy) {
      const count = library.unread().length;
      if (count) note(t("missing.text", { count }), false, `<button type="button" class="rp-btn" data-act="read">${escapeHtml(t("missing.read"))}</button>`);
    }
    el.notes.innerHTML = notes.join("");
  }

  /** Every model against the picked printers. */
  function work() {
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
    const wanted = swatch(need.color ? [need.color] : []);
    if (!pick) return `<li title="${escapeHtml(needName(need))}">${wanted}–</li>`;
    const { slot, loading } = pick;
    const said = `${needName(need)} → ${slot.label}: ${spoolName(slot.spool)}`;
    return `<li title="${escapeHtml(said)}"><span class="rp-pair">${wanted}${swatch(slot.spool.colors)}</span>${escapeHtml(slot.label)}${loading ? ` <i>${escapeHtml(t("row.load"))}</i>` : ""}</li>`;
  }

  const placeOf = ({ spool, inSlot }) => (inSlot ? `${inSlot.printer.name} ${inSlot.slot.label}` : spool.location);
  const gradeWord = (found) => t(`grade.${found.grade}`);

  function swapLine({ need, spool, inSlot, grade, printer, slot, others, after }, several) {
    if (!spool) return `<div class="rp-swap">${swatch(need.color ? [need.color] : [])}<span>${escapeHtml(t("swap.none", { need: needName(need) }))}</span></div>`;
    const from = placeOf({ spool, inSlot });
    const label = several ? `${printer.name} ${slot.label}` : slot.label;
    const words = escapeHtml(t(from ? "swap.load.from" : "swap.load", { spool: spoolName(spool), from, slot: "\u0000" }));
    // The slot opens on its page in SpoolSwitch, where the change is made.
    const link = `<a href="${escapeHtml(`${loaded.base}/s/${encodeURIComponent(slot.key)}`)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`;
    const more = [
      after.length && t("swap.after", { plates: plateRange(after) }),
      others.length && t("swap.or", { names: others.map((o) => `${spoolName(o.spool)}${placeOf(o) ? `, ${placeOf(o)}` : ""} (${gradeWord(o)})`).join("; ") }),
    ].filter(Boolean);
    return `<div class="rp-swap">${swatch(spool.colors)}<span>${words.replace("\u0000", () => link)} <b class="rp-grade rp-${grade}">${escapeHtml(gradeWord({ grade }))}</b>${more.map((line) => `<br><span class="rp-dim">${escapeHtml(line)}</span>`).join("")}</span></div>`;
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

  function drawList() {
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
    const rest = here.length - shown;
    el.list.innerHTML = `<div class="rp-grid">${cards(here)}</div>${rest > 0 ? `<div class="rp-more"><button type="button" class="rp-btn" data-act="more">${escapeHtml(t("more", { count: Math.min(rest, SHOWN) }))}</button></div>` : ""}`;
  }

  function draw() {
    if (closed) return;
    el.refresh.disabled = busy || Boolean(reading);
    el.refresh.textContent = t(busy ? "refreshing" : "refresh");
    drawPrinters();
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
    await Promise.all([readPrinters().then((changed) => changed && !closed && drawPrinters()), readLibrary()]);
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

  root.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    const { printer, tab, open, act } = button.dataset;
    if (open) return models.open(open);
    if (act === "refresh") return void refresh();
    if (act === "read") return void readMissing();
    if (act === "stop") return stopReading();
    if (act === "more") {
      shown += SHOWN;
      return drawList();
    }
    if (tab) {
      view.tab = tab;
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
  };
}
