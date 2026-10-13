'use strict';

/**
 * CSV for exports that open in Excel / Google Sheets.
 * Cells that start with = + - @ are prefixed with ' so a spreadsheet never runs
 * them as formulas (CSV / formula injection).
 */

function csvCell(v) {
  if (v === null || v === undefined) return '';
  let s = v instanceof Date ? v.toISOString() : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** header: column names; rows: arrays of values in the same order. */
function toCsv(header, rows) {
  return `${[header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

module.exports = { csvCell, toCsv };
