'use strict';

/**
 * Colour helpers for shop themes, following WCAG 2.1:
 *   relative luminance  https://www.w3.org/TR/WCAG21/#dfn-relative-luminance
 *   contrast ratio      (L1 + 0.05) / (L2 + 0.05), from 1:1 (none) to 21:1 (black on white)
 */

const HEX = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

/** "#abc" / "abcdef" / "#ABCDEF" -> "#ABCDEF", or null if not a colour. */
function normalizeHex(value) {
  if (typeof value !== 'string') return null;
  const m = HEX.exec(value.trim());
  if (!m) return null;
  const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
  return `#${h.toUpperCase()}`;
}

function toRgb(hex) {
  const n = parseInt(normalizeHex(hex).slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function toHex([r, g, b]) {
  return `#${[r, g, b]
    .map((v) =>
      Math.round(Math.min(255, Math.max(0, v)))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`.toUpperCase();
}

function luminance(hex) {
  const [r, g, b] = toRgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Black or white, whichever reads better on `background`. */
function bestTextOn(background) {
  return contrastRatio('#FFFFFF', background) >= contrastRatio('#000000', background) ? '#FFFFFF' : '#000000';
}

/**
 * The closest colour to `color` (mixing towards black or white in small steps)
 * that reaches `target` contrast against `against`. Keeps the vendor's hue as
 * much as possible instead of just replacing it with black.
 */
function adjustForContrast(color, against, target) {
  if (contrastRatio(color, against) >= target) return normalizeHex(color);
  const rgb = toRgb(color);
  const towards = luminance(against) > 0.5 ? [0, 0, 0] : [255, 255, 255];
  for (let step = 1; step <= 20; step += 1) {
    const t = step / 20;
    const candidate = toHex(rgb.map((v, i) => v + (towards[i] - v) * t));
    if (contrastRatio(candidate, against) >= target) return candidate;
  }
  return toHex(towards);
}

module.exports = { normalizeHex, luminance, contrastRatio, bestTextOn, adjustForContrast };
