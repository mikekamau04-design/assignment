'use strict';

/**
 * npm run art:app
 *
 * Draws the pictures bundled in the mobile apps (mobile/packages/africart_core/assets/art):
 *   categories/{slug}.png   category art (customer app home, Categories tab, shop filters)
 *   spots/{name}.png        pictures for empty screens (cart, orders, support, ...)
 * The files are committed; re-run only after changing scripts/lib/art.js.
 */

const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');
const art = require('./lib/art');

const OUT = path.resolve(__dirname, '../../mobile/packages/africart_core/assets/art');

const SPOTS = {
  cart: ['cart', '#e8f5f0'],
  orders: ['box', '#fff3e0'],
  support: ['support', '#e0f7fa'],
  shops: ['shop', '#f3ede0'],
  search: ['basket', '#e8f5e9'],
  addresses: ['bed', '#e3f2fd'],
};

async function write(file, svg) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await sharp(Buffer.from(svg)).png({ compressionLevel: 9, palette: true }).toFile(file);
}

async function main() {
  for (const [slug, look] of Object.entries(art.CATEGORY_ART)) {
    await write(path.join(OUT, 'categories', `${slug}.png`), art.categorySvg(look.drawing, look.tint, 192));
  }
  for (const [name, [drawing, tint]] of Object.entries(SPOTS)) {
    await write(path.join(OUT, 'spots', `${name}.png`), art.spotSvg(drawing, tint, 480));
  }
  console.log(
    `✔ Wrote ${Object.keys(art.CATEGORY_ART).length} category pictures and ${Object.keys(SPOTS).length} spot pictures to ${OUT}`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
