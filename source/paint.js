// What a filament looks like beyond one solid color, as text that can be picked, stored and compared:
//   "#RRGGBB"                 a solid color
//   "see:#RRGGBBAA"           see-through: clear at an opacity of 0, tinted above
//   "multi:#A,#B"             several colors side by side along the strand (dual-color)
//   "multi:#A,#B:gradient"    several, one after another

import { hexToLab, normaliseHex } from "./colour.js";

/** Below this a filament is see-through; up to TINTED it's clear, whatever its color. */
export const OPAQUE = 0.95;
const TINTED = 0.3;
const MAX_COLORS = 14;
export const CLEAR = "see:#FFFFFF00";

/** A paint read from its text, or null for anything else: only what this checked ever reaches a style. */
export function readPaint(text) {
  if (typeof text !== "string") return null;
  if (text.startsWith("see:")) {
    const hex = normaliseHex(text.slice(4, 11));
    const alpha = text.match(/^see:#[0-9a-f]{6}([0-9a-f]{2})$/i)?.[1];
    return hex && alpha ? { kind: "see", colors: [hex], opacity: Number.parseInt(alpha, 16) / 255 } : null;
  }
  if (text.startsWith("multi:")) {
    const [, list, how] = text.split(":");
    const colors = list.split(",").map(normaliseHex);
    return colors.length > 1 && colors.length <= MAX_COLORS && colors.every(Boolean) ? { kind: "multi", colors, gradient: how === "gradient" } : null;
  }
  const hex = normaliseHex(text);
  return hex && { kind: "solid", colors: [hex] };
}

/** The same paint always as the same text, or null. */
export function paintText(text) {
  const paint = readPaint(text);
  if (!paint) return null;
  if (paint.kind === "solid") return paint.colors[0];
  if (paint.kind === "multi") return `multi:${paint.colors.join(",")}${paint.gradient ? ":gradient" : ""}`;
  return text.slice(0, 4) + text.slice(4).toUpperCase();
}

/** Whether it's anything but one solid color. */
export const isSpecial = (text) => typeof text === "string" && !text.startsWith("#") && readPaint(text) !== null;

/** A spool's paint; null where Spoolman has no color for it. */
export function paintOf(spool) {
  if (!spool.colors.length) return null;
  if (spool.colors.length > 1) return paintText(`multi:${spool.colors.slice(0, MAX_COLORS).join(",")}${spool.gradient ? ":gradient" : ""}`);
  const opacity = spool.opacity ?? 1;
  if (opacity >= OPAQUE) return spool.colors[0];
  return `see:${spool.colors[0]}${Math.round(opacity * 255).toString(16).padStart(2, "0").toUpperCase()}`;
}

/**
 * How far one special paint is from another, as a color distance: clear from any clear is nothing, a tinted one is near
 * clear, and two sets of colors are as far as their worst color. Null where they're different kinds of thing.
 */
export function paintDistance(wanted, had, distance) {
  const [a, b] = [readPaint(wanted), readPaint(had)];
  if (!a || !b || a.kind !== b.kind || a.kind === "solid") return null;
  if (a.kind === "see") {
    if (a.opacity <= TINTED) return b.opacity <= TINTED ? b.opacity : 10;
    return b.opacity <= TINTED ? null : distance(a.colors[0], b.colors[0]);
  }
  const worst = (from, to) => Math.max(...from.map((x) => Math.min(...to.map((y) => distance(x, y)))));
  return Math.max(worst(a.colors, b.colors), worst(b.colors, a.colors));
}

const CHECKER = "repeating-conic-gradient(#bbb 0 25%, #fff 0 50%) 0 0 / 8px 8px";
const mix = (hex, opacity) => `color-mix(in srgb, ${hex} ${Math.round(opacity * 100)}%, transparent)`;

/** A CSS background that shows a paint in a swatch. */
export function paintCss(text) {
  const paint = readPaint(text);
  if (!paint) return "transparent";
  const { kind, colors } = paint;
  if (kind === "solid") return colors[0];
  if (kind === "see") return `linear-gradient(${mix(colors[0], paint.opacity)}, ${mix(colors[0], paint.opacity)}), ${CHECKER}`;
  const share = 100 / colors.length;
  return `linear-gradient(90deg, ${paint.gradient ? colors.join(", ") : colors.map((c, i) => `${c} ${i * share}% ${(i + 1) * share}%`).join(", ")})`;
}

/** A color as it's drawn: the darkest a little lighter, or no shape would show in them. */
export function drawnColor(hex) {
  const [l] = hexToLab(hex);
  if (l >= 24) return hex;
  const lift = (24 - l) / 100;
  const channel = (i) => Math.round(Number.parseInt(hex.slice(i, i + 2), 16) * (1 - lift) + 255 * lift);
  return `#${[1, 3, 5].map((i) => channel(i).toString(16).padStart(2, "0")).join("")}`.toUpperCase();
}
