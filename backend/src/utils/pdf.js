'use strict';

/**
 * A small, dependency-free PDF writer for AfriCart reports (finance exports,
 * rankings). Landscape A4, the standard Helvetica fonts (no embedding), an
 * AfriCart header band, and flowing blocks:
 *
 *   { type: 'heading', text }
 *   { type: 'paragraph', text }
 *   { type: 'kv', rows: [[label, value], ...] }            two-column facts
 *   { type: 'table', columns: [{ header, weight?, align? }], rows: [[cell, ...]] }
 *
 * Tables repeat their header on every page; cells that do not fit are shortened
 * with "...". Every page has a footer with the page number and a confidentiality
 * line. Text is WinAnsi (Latin-1); other characters are replaced.
 */

const PAGE_W = 842;
const PAGE_H = 595;
const MARGIN = 32;
const BRAND = [0.059, 0.482, 0.373]; // #0f7b5f
const INK = [0.086, 0.129, 0.114];
const MUTED = [0.36, 0.42, 0.39];
const STRIPES = [
  [0.059, 0.482, 0.373],
  [0.961, 0.651, 0.137],
  [0.769, 0.333, 0.227],
  [0.122, 0.478, 0.549],
];

// Helvetica / Helvetica-Bold advance widths (1/1000 em) for character codes 32..126.
const W_REG = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556,
  556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833,
  722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556,
  556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334,
  260, 334, 584,
];
const W_BOLD = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556,
  556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833,
  722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611,
  556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389,
  280, 389, 584,
];

// A few common non-ASCII characters mapped to WinAnsi.
const WIN_ANSI = {
  '·': 0xb7,
  '–': 0x96,
  '—': 0x97,
  '’': 0x92,
  '‘': 0x91,
  '“': 0x93,
  '”': 0x94,
  '•': 0x95,
  '…': 0x85,
  '€': 0x80,
};

function encode(text) {
  const out = [];
  for (const ch of String(text ?? '')) {
    const code = ch.codePointAt(0);
    if (code >= 32 && code <= 126) out.push(code);
    else if (WIN_ANSI[ch]) out.push(WIN_ANSI[ch]);
    else if (code >= 0xa0 && code <= 0xff) out.push(code);
    else if (code === 10 || code === 9) out.push(32);
    else out.push(63); // ?
  }
  return out;
}

function widthOf(codes, size, bold) {
  const table = bold ? W_BOLD : W_REG;
  let w = 0;
  for (const c of codes) w += c >= 32 && c <= 126 ? table[c - 32] : 556;
  return (w * size) / 1000;
}

/** Shortens text to fit `max` points, adding "..." when cut. */
function fit(text, max, size, bold) {
  let codes = encode(text);
  if (widthOf(codes, size, bold) <= max) return codes;
  const dots = [46, 46, 46];
  while (codes.length && widthOf([...codes, ...dots], size, bold) > max) codes = codes.slice(0, -1);
  return [...codes, ...dots];
}

/** Splits text into lines no wider than `max`. */
function wrap(text, max, size, bold) {
  const words = String(text ?? '')
    .split(/\s+/)
    .filter(Boolean);
  const lines = [];
  let line = '';
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (widthOf(encode(next), size, bold) <= max) line = next;
    else {
      if (line) lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}

const pdfString = (codes) =>
  `(${codes
    .map((c) =>
      c === 40 || c === 41 || c === 92
        ? `\\${String.fromCharCode(c)}`
        : c < 32 || c > 126
          ? `\\${c.toString(8).padStart(3, '0')}`
          : String.fromCharCode(c),
    )
    .join('')})`;
const rgb = (c, op) => `${c.map((x) => x.toFixed(3)).join(' ')} ${op}`;

class Page {
  constructor() {
    this.ops = [];
  }
  rect(x, y, w, h, color) {
    this.ops.push(`${rgb(color, 'rg')} ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`);
  }
  text(x, y, codes, { size = 9, bold = false, color = INK } = {}) {
    this.ops.push(
      `BT /${bold ? 'F2' : 'F1'} ${size} Tf ${rgb(color, 'rg')} ${x.toFixed(2)} ${y.toFixed(2)} Td ${pdfString(codes)} Tj ET`,
    );
  }
  line(x1, y1, x2, y2, color = [0.85, 0.83, 0.78], width = 0.5) {
    this.ops.push(`${rgb(color, 'RG')} ${width} w ${x1} ${y1} m ${x2} ${y2} l S`);
  }
}

/**
 * @param doc { title, subtitle?, meta?: string[], blocks: [...], confidential?: string }
 * @returns Buffer (application/pdf)
 */
function renderPdf(doc) {
  const pages = [];
  let page;
  let y;
  const contentWidth = PAGE_W - 2 * MARGIN;
  const bottom = MARGIN + 28;

  const header = (p, first) => {
    const bandH = first ? 64 : 34;
    p.rect(0, PAGE_H - bandH, PAGE_W, bandH, BRAND);
    STRIPES.forEach((c, i) => p.rect(0, PAGE_H - bandH - 4 - i * 3, PAGE_W, 3, c));
    p.text(MARGIN, PAGE_H - (first ? 30 : 22), fit(`AfriCart  |  ${doc.title}`, contentWidth, first ? 17 : 11, true), {
      size: first ? 17 : 11,
      bold: true,
      color: [1, 1, 1],
    });
    if (first && doc.subtitle) {
      p.text(MARGIN, PAGE_H - 50, fit(doc.subtitle, contentWidth, 10, false), { size: 10, color: [0.9, 0.97, 0.94] });
    }
    return PAGE_H - bandH - 26;
  };
  const newPage = () => {
    page = new Page();
    pages.push(page);
    y = header(page, pages.length === 1);
    if (pages.length === 1) {
      for (const m of doc.meta ?? []) {
        page.text(MARGIN, y, fit(m, contentWidth, 8.5, false), { size: 8.5, color: MUTED });
        y -= 12;
      }
      y -= 6;
    }
  };
  const need = (h) => {
    if (y - h < bottom) newPage();
  };

  newPage();
  for (const block of doc.blocks ?? []) {
    if (block.type === 'heading') {
      need(30);
      y -= 6;
      page.text(MARGIN, y, fit(block.text, contentWidth, 12, true), { size: 12, bold: true, color: BRAND });
      y -= 18;
    } else if (block.type === 'paragraph') {
      for (const l of wrap(block.text, contentWidth, 9, false)) {
        need(13);
        page.text(MARGIN, y, encode(l), { size: 9 });
        y -= 12;
      }
      y -= 4;
    } else if (block.type === 'kv') {
      const labelW = 230;
      for (const [k, v] of block.rows) {
        need(15);
        page.text(MARGIN, y, fit(k, labelW - 8, 9.5, false), { size: 9.5, color: MUTED });
        page.text(MARGIN + labelW, y, fit(v, contentWidth - labelW, 9.5, true), { size: 9.5, bold: true });
        page.line(MARGIN, y - 4, MARGIN + contentWidth, y - 4);
        y -= 15;
      }
      y -= 6;
    } else if (block.type === 'table') {
      const totalWeight = block.columns.reduce((n, c) => n + (c.weight ?? 1), 0);
      const widths = block.columns.map((c) => ((c.weight ?? 1) / totalWeight) * contentWidth);
      const rowH = 14;
      const drawHeader = () => {
        page.rect(MARGIN, y - 4, contentWidth, rowH + 2, [0.953, 0.929, 0.878]);
        let x = MARGIN;
        block.columns.forEach((c, i) => {
          const codes = fit(c.header, widths[i] - 6, 8, true);
          const tx = c.align === 'right' ? x + widths[i] - 3 - widthOf(codes, 8, true) : x + 3;
          page.text(tx, y, codes, { size: 8, bold: true });
          x += widths[i];
        });
        y -= rowH + 2;
      };
      need(rowH * 3);
      drawHeader();
      if (!block.rows.length) {
        page.text(MARGIN + 3, y, encode(block.empty ?? 'Nothing to show.'), { size: 8.5, color: MUTED });
        y -= rowH;
      }
      block.rows.forEach((r, ri) => {
        if (y - rowH < bottom) {
          newPage();
          drawHeader();
        }
        if (ri % 2 === 1) page.rect(MARGIN, y - 4, contentWidth, rowH, [0.985, 0.978, 0.962]);
        let x = MARGIN;
        block.columns.forEach((c, i) => {
          const codes = fit(r[i], widths[i] - 6, 8, false);
          const tx = c.align === 'right' ? x + widths[i] - 3 - widthOf(codes, 8, false) : x + 3;
          page.text(tx, y, codes, { size: 8 });
          x += widths[i];
        });
        y -= rowH;
      });
      if (block.totals) {
        page.line(MARGIN, y + 9, MARGIN + contentWidth, y + 9, INK, 0.8);
        let x = MARGIN;
        block.columns.forEach((c, i) => {
          const codes = fit(block.totals[i] ?? '', widths[i] - 6, 8, true);
          const tx = c.align === 'right' ? x + widths[i] - 3 - widthOf(codes, 8, true) : x + 3;
          page.text(tx, y - 2, codes, { size: 8, bold: true });
          x += widths[i];
        });
        y -= rowH;
      }
      y -= 10;
    }
  }

  // Footers (page numbers are known now).
  const confidential = doc.confidential ?? 'Confidential: AfriCart internal report. Do not share outside AfriCart.';
  pages.forEach((p, i) => {
    p.line(MARGIN, MARGIN + 14, PAGE_W - MARGIN, MARGIN + 14);
    p.text(MARGIN, MARGIN + 3, fit(confidential, contentWidth - 120, 7.5, false), { size: 7.5, color: MUTED });
    const label = encode(`Page ${i + 1} of ${pages.length}`);
    p.text(PAGE_W - MARGIN - widthOf(label, 7.5, false), MARGIN + 3, label, { size: 7.5, color: MUTED });
  });

  // Assemble the file: catalog, pages tree, two fonts, then each page and its content stream.
  const objects = [];
  const add = (body) => {
    objects.push(body);
    return objects.length;
  };
  add('<< /Type /Catalog /Pages 2 0 R >>');
  add(null); // pages tree, filled in below
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const info = add(
    `<< /Title ${pdfString(encode(`AfriCart - ${doc.title}`))} /Producer (AfriCart) /CreationDate (D:${new Date()
      .toISOString()
      .replace(/[-:T]/g, '')
      .slice(0, 14)}Z) >>`,
  );
  const kids = [];
  for (const p of pages) {
    const stream = Buffer.from(p.ops.join('\n'), 'latin1');
    const contentId = add({ stream });
    kids.push(
      add(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>`,
      ),
    );
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;

  const chunks = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  const offsets = [];
  let length = chunks[0].length;
  objects.forEach((body, i) => {
    offsets.push(length);
    const head = Buffer.from(`${i + 1} 0 obj\n`, 'latin1');
    let mid;
    if (body && body.stream) {
      mid = Buffer.concat([
        Buffer.from(`<< /Length ${body.stream.length} >>\nstream\n`, 'latin1'),
        body.stream,
        Buffer.from('\nendstream', 'latin1'),
      ]);
    } else mid = Buffer.from(body, 'latin1');
    const tail = Buffer.from('\nendobj\n', 'latin1');
    chunks.push(head, mid, tail);
    length += head.length + mid.length + tail.length;
  });
  const xref = [
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`,
    ...offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`),
  ].join('');
  chunks.push(
    Buffer.from(
      `${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${info} 0 R >>\nstartxref\n${length}\n%%EOF\n`,
      'latin1',
    ),
  );
  return Buffer.concat(chunks);
}

/** KSh with thousands separators (for reports). */
const ksh = (cents) => {
  const n = Number(cents);
  const digits = n % 100 === 0 ? 0 : 2;
  return `KSh ${(n / 100).toLocaleString('en-KE', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
};

module.exports = { renderPdf, ksh };
