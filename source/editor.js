// The dialog that sets a model's colors: a row for each filament, and the inventory to take one from.

import { colorsOf } from "./bycolor.js";
import { normaliseHex } from "./colour.js";
import { isClear } from "./match.js";
import { MAX_ROWS, rowsOf } from "./edits.js";

const TYPES = ["PLA", "PETG", "ABS", "ASA", "TPU", "PC", "PA", "PVA"];

/**
 * Opens over the window. `look` has the window's own helpers (`escapeHtml`, `swatch`, `colorWord`, `spoolName`).
 * `onSave(rows)` gets the rows, or null for Thingport's own colors back; the dialog closes once it's done.
 */
export function openEditor({ host, t, look, name, profile, edit, spools, onSave, onClose }) {
  const { escapeHtml, swatch, colorWord, spoolName } = look;
  let rows = rowsOf(profile, edit);
  if (!rows.length) rows = [{ from: null, type: "PLA", color: null }];
  let active = 0;
  const box = document.createElement("div");
  box.className = "rp-over";
  host.append(box);

  const dots = colorsOf(spools)
    .map(({ hex, spools: of }) => {
      const said = `${colorWord(hex)} ${hex}: ${of.slice(0, 4).map(spoolName).join("; ")}`;
      return `<button type="button" class="rp-dot" data-use="${hex}" data-type="${escapeHtml(of[0].material)}" title="${escapeHtml(said)}" aria-label="${escapeHtml(said)}" style="background:${hex}"></button>`;
    })
    .join("");
  // One button for all of them: a print asks for clear, not for whose.
  const clears = spools.filter(isClear);
  const clearSaid = escapeHtml([t("edit.clear"), clears.slice(0, 4).map(spoolName).join("; ")].filter(Boolean).join(": "));
  const clearDot = `<button type="button" class="rp-dot rp-clear" data-clear data-type="${escapeHtml(clears[0]?.material ?? "")}" title="${clearSaid}" aria-label="${clearSaid}"></button>`;

  function draw() {
    const lines = rows
      .map((row, i) => {
        const was = row.from ? `${swatch(row.from.color ? [row.from.color] : [])}<span class="rp-dim">→</span>` : "";
        const title = row.from ? t("edit.was", { was: [row.from.type, row.from.color].filter(Boolean).join(" ") }) : t("edit.new");
        return `<div class="rp-row${i === active ? " rp-on" : ""}" data-row="${i}">
          <span class="rp-was" title="${escapeHtml(title)}">${was}</span>
          <input type="color" data-color="${i}" value="${(row.color ?? "#FFFFFF").toLowerCase()}" aria-label="${escapeHtml(t("edit.color", { n: i + 1 }))}">
          <input class="rp-field rp-hex" data-hex="${i}" value="${escapeHtml(row.clear ? t("edit.clear") : (row.color ?? ""))}" maxlength="20" placeholder="${escapeHtml(t("edit.noColor"))}" aria-label="${escapeHtml(t("edit.hex", { n: i + 1 }))}">
          <input class="rp-field rp-type" data-material="${i}" value="${escapeHtml(row.type ?? "")}" maxlength="60" list="rp-types" placeholder="${escapeHtml(t("edit.material"))}" aria-label="${escapeHtml(t("edit.materialOf", { n: i + 1 }))}">
          <button type="button" class="rp-x" data-remove="${i}" aria-label="${escapeHtml(t("edit.remove", { n: i + 1 }))}" title="${escapeHtml(t("edit.remove", { n: i + 1 }))}">×</button>
        </div>`;
      })
      .join("");
    box.innerHTML = `<div class="rp-dialog" role="dialog" aria-modal="true" aria-label="${escapeHtml(t("edit.title"))}">
      <h3 class="rp-head">${escapeHtml(t("edit.title"))}: ${escapeHtml(name)}</h3>
      <div class="rp-dim">${escapeHtml(t("edit.hint"))}</div>
      <div class="rp-lines">${lines}</div>
      <datalist id="rp-types">${TYPES.map((type) => `<option value="${type}"></option>`).join("")}</datalist>
      <button type="button" class="rp-btn" data-do="add"${rows.length >= MAX_ROWS ? " disabled" : ""}>${escapeHtml(t("edit.add"))}</button>
      <div class="rp-dim">${escapeHtml(t("edit.inventory", { n: active + 1 }))}</div><div class="rp-use">${clearDot}${dots}</div>
      <div class="rp-bar rp-end">${edit ? `<button type="button" class="rp-btn" data-do="reset">${escapeHtml(t("edit.reset"))}</button>` : ""}<span style="flex:1"></span><button type="button" class="rp-btn" data-do="cancel">${escapeHtml(t("edit.cancel"))}</button><button type="button" class="rp-btn rp-main" data-do="save">${escapeHtml(t("edit.save"))}</button></div>
    </div>`;
  }

  const close = () => {
    box.remove();
    onClose();
  };
  const finish = async (value) => {
    for (const button of box.querySelectorAll("button")) button.disabled = true;
    if (await onSave(value)) close();
    else for (const button of box.querySelectorAll("button")) button.disabled = false;
  };
  const pickRow = (i) => {
    if (i === active || !rows[i]) return;
    active = i;
    for (const row of box.querySelectorAll("[data-row]")) row.classList.toggle("rp-on", Number(row.dataset.row) === i);
    const label = box.querySelector(".rp-use")?.previousElementSibling;
    if (label) label.textContent = t("edit.inventory", { n: i + 1 });
  };

  box.addEventListener("focusin", (event) => {
    const row = event.target.closest("[data-row]");
    if (row) pickRow(Number(row.dataset.row));
  });
  box.addEventListener("input", (event) => {
    const { color, hex, material } = event.target.dataset;
    if (color !== undefined) {
      rows[color].color = normaliseHex(event.target.value);
      rows[color].clear = false;
      box.querySelector(`[data-hex="${color}"]`).value = rows[color].color;
    } else if (hex !== undefined) {
      const typed = event.target.value.trim();
      const read = normaliseHex(typed);
      const clear = typed.toLowerCase() === t("edit.clear").toLowerCase();
      event.target.setAttribute("aria-invalid", String(typed !== "" && !read && !clear));
      if (read || !typed || clear) Object.assign(rows[hex], { color: read, clear });
      if (read) box.querySelector(`[data-color="${hex}"]`).value = read.toLowerCase();
    } else if (material !== undefined) rows[material].type = event.target.value;
  });
  box.addEventListener("click", (event) => {
    event.stopPropagation(); // the window's own buttons are under this
    if (event.target === box) return close();
    const button = event.target.closest("button");
    if (!button) return;
    const { do: act, remove, use, type } = button.dataset;
    if (button.matches("[data-clear]")) {
      Object.assign(rows[active], { color: null, clear: true, type: type || rows[active].type });
      draw();
      box.querySelector("[data-clear]")?.focus();
    } else if (use) {
      rows[active].clear = false;
      rows[active].color = use;
      rows[active].type = type || rows[active].type;
      draw();
      box.querySelector(`[data-use="${use}"]`)?.focus();
    } else if (remove !== undefined) {
      rows.splice(Number(remove), 1);
      if (!rows.length) rows = [{ from: null, type: null, color: null }];
      active = Math.min(active, rows.length - 1);
      draw();
      box.querySelector(`[data-hex="${active}"]`)?.focus();
    } else if (act === "add") {
      rows.push({ from: null, type: rows.at(-1)?.type ?? "PLA", color: null });
      active = rows.length - 1;
      draw();
      box.querySelector(`[data-hex="${active}"]`)?.focus();
    } else if (act === "cancel") close();
    else if (act === "reset") void finish(null);
    else if (act === "save") void finish(rows);
  });
  box.addEventListener("keydown", (event) => {
    event.stopPropagation(); // Escape closes this, not the tool's window
    if (event.key === "Escape") close();
    if (event.key !== "Tab") return;
    const stops = [...box.querySelectorAll("button:not(:disabled), input")];
    const edge = event.shiftKey ? stops[0] : stops.at(-1);
    if (document.activeElement === edge || box.getRootNode().activeElement === edge) {
      event.preventDefault();
      (event.shiftKey ? stops.at(-1) : stops[0]).focus();
    }
  });
  draw();
  box.querySelector('[data-hex="0"]')?.focus();
  return close;
}
