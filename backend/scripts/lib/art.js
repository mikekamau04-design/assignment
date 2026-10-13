'use strict';

/**
 * AfriCart's own illustrations, drawn as SVG and rendered with sharp: demo
 * product pictures, shop banners and logos, advert banners and the customer
 * app's category art. Original artwork (no stock photos), so it can be used
 * anywhere without licensing questions.
 *
 * Every drawing lives in a 200 x 200 box centred on (100, 100).
 */

const PALETTE = {
  forest: '#0f7b5f',
  forestDark: '#0b5f49',
  sun: '#f5a623',
  clay: '#c4553a',
  sky: '#1f7a8c',
  cream: '#fffdf8',
  sand: '#f3ede0',
  ink: '#16211d',
};

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// ---- Drawings -----------------------------------------------------------------------------------
const leaf = (x, y, rot, fill = '#2e7d32') =>
  `<g transform="translate(${x} ${y}) rotate(${rot})"><path d="M0 0 C 18 -30 18 -70 0 -95 C -18 -70 -18 -30 0 0Z" fill="${fill}"/><path d="M0 -5 V -88" stroke="#a5d6a7" stroke-width="3" fill="none"/><path d="M0 -30 l10 -10 M0 -50 l-10 -10 M0 -65 l9 -9" stroke="#a5d6a7" stroke-width="2"/></g>`;

const DRAWINGS = {
  greens: () =>
    `<g transform="translate(100 178) scale(1.6) translate(-100 -165)">${leaf(100, 165, -32, '#1b5e20')}${leaf(100, 165, -12, '#2e7d32')}${leaf(100, 165, 10)}${leaf(100, 165, 32, '#388e3c')}<rect x="90" y="152" width="20" height="14" rx="4" fill="#c4553a"/></g>`,
  tomato: () =>
    [
      [100, 82, 40], // the one at the back first
      [72, 118, 38],
      [128, 120, 36],
    ]
      .map(
        ([x, y, r]) =>
          `<circle cx="${x}" cy="${y}" r="${r}" fill="#e53935"/><ellipse cx="${x - r / 3}" cy="${y - r / 3}" rx="${r / 4}" ry="${r / 6}" fill="#ff8a80" opacity=".8"/><path d="M${x} ${y - r + 2} l-12 -6 l8 10 l-14 4 l14 2 l-4 10 l8 -10 l8 10 l-4 -10 l14 -2 l-14 -4 l8 -10Z" fill="#2e7d32"/>`,
      )
      .join(''),
  flour: () =>
    `<path d="M50 40 Q100 28 150 40 L160 170 Q100 182 40 170Z" fill="#fff8e1" stroke="#e0c98a" stroke-width="4"/><rect x="62" y="80" width="76" height="56" rx="8" fill="#0f7b5f"/><text x="100" y="114" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-weight="800" font-size="22" fill="#fff">UNGA</text><path d="M100 50 v24 M92 58 l8 6 l8 -6" stroke="#f5a623" stroke-width="5" fill="none" stroke-linecap="round"/>`,
  milk: () =>
    `<path d="M62 60 L100 36 L138 60 V168 Q100 178 62 168Z" fill="#ffffff" stroke="#90caf9" stroke-width="4"/><rect x="62" y="100" width="76" height="34" fill="#1e88e5"/><text x="100" y="124" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-weight="800" font-size="20" fill="#fff">MILK</text><circle cx="100" cy="76" r="9" fill="#90caf9"/>`,
  charger: () =>
    `<rect x="58" y="62" width="84" height="84" rx="16" fill="#fafafa" stroke="#bdbdbd" stroke-width="4"/><rect x="78" y="34" width="10" height="30" rx="3" fill="#9e9e9e"/><rect x="112" y="34" width="10" height="30" rx="3" fill="#9e9e9e"/><path d="M104 88 l-14 22 h12 l-6 20 l18 -26 h-12 l6 -16Z" fill="#f5a623"/><path d="M100 146 C 100 176 150 170 160 186" stroke="#424242" stroke-width="7" fill="none" stroke-linecap="round"/>`,
  cable: () =>
    `<circle cx="100" cy="100" r="46" fill="none" stroke="#37474f" stroke-width="9"/><circle cx="100" cy="100" r="30" fill="none" stroke="#546e7a" stroke-width="9"/><path d="M146 100 C 160 130 150 150 160 168" stroke="#37474f" stroke-width="9" fill="none"/><rect x="148" y="160" width="26" height="22" rx="6" fill="#cfd8dc" stroke="#78909c" stroke-width="3"/><rect x="154" y="176" width="14" height="12" rx="4" fill="#90a4ae"/>`,
  earphones: () =>
    `<path d="M62 70 C 62 140 100 150 100 186 M138 70 C 138 140 100 150 100 186" stroke="#212121" stroke-width="6" fill="none"/><circle cx="62" cy="62" r="20" fill="#212121"/><circle cx="138" cy="62" r="20" fill="#212121"/><circle cx="62" cy="62" r="9" fill="#757575"/><circle cx="138" cy="62" r="9" fill="#757575"/><rect x="92" y="150" width="16" height="22" rx="5" fill="#424242"/>`,
  meat: () =>
    `<g transform="translate(100 120) scale(1.2) translate(-100 -120)"><ellipse cx="100" cy="132" rx="84" ry="32" fill="#eceff1"/><ellipse cx="100" cy="128" rx="70" ry="24" fill="#ffffff"/>${[
      [70, 116],
      [100, 108],
      [130, 118],
      [86, 132],
      [118, 134],
    ]
      .map(
        ([x, y]) =>
          `<path d="M${x - 16} ${y} q6 -16 22 -12 q14 6 8 18 q-10 10 -26 4Z" fill="#8d4925"/><path d="M${x - 8} ${y - 4} l10 6" stroke="#5d2e14" stroke-width="3"/>`,
      )
      .join('')}<path d="M150 70 l20 -30" stroke="#795548" stroke-width="6" stroke-linecap="round"/></g>`,
  kachumbari: () =>
    `<path d="M30 96 H170 Q166 166 100 168 Q34 166 30 96Z" fill="#f5a623"/><ellipse cx="100" cy="96" rx="70" ry="16" fill="#fff3e0"/>${[
      [70, 92, '#e53935'],
      [92, 98, '#43a047'],
      [112, 90, '#e53935'],
      [132, 96, '#ffffff'],
      [82, 88, '#ffffff'],
      [122, 100, '#43a047'],
      [102, 94, '#e53935'],
    ]
      .map(([x, y, c]) => `<rect x="${x}" y="${y}" width="12" height="8" rx="2" fill="${c}" stroke="#00000022"/>`)
      .join('')}`,
  ugali: () =>
    `<ellipse cx="100" cy="140" rx="84" ry="28" fill="#eceff1"/><path d="M42 136 Q46 70 100 66 Q154 70 158 136Z" fill="#fffde7" stroke="#f0e6b8" stroke-width="3"/><path d="M70 100 q10 -10 22 -4" stroke="#f0e6b8" stroke-width="4" fill="none"/>`,
  pills: () =>
    `<rect x="44" y="52" width="112" height="96" rx="14" fill="#e3f2fd" stroke="#90caf9" stroke-width="4"/>${[0, 1, 2]
      .flatMap((r) =>
        [0, 1, 2, 3].map(
          (c) =>
            `<circle cx="${64 + c * 24}" cy="${76 + r * 24}" r="8" fill="#ffffff" stroke="#64b5f6" stroke-width="3"/>`,
        ),
      )
      .join(
        '',
      )}<rect x="140" y="30" width="34" height="34" rx="8" fill="#43a047"/><path d="M157 37 v20 M147 47 h20" stroke="#fff" stroke-width="6"/>`,
  vitamin: () =>
    `<rect x="62" y="56" width="76" height="116" rx="16" fill="#ff9800"/><rect x="70" y="32" width="60" height="28" rx="6" fill="#ffffff" stroke="#e0e0e0" stroke-width="3"/><rect x="70" y="88" width="60" height="52" rx="8" fill="#fff3e0"/><text x="100" y="128" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-weight="900" font-size="40" fill="#e65100">C</text>`,
  hammer: () =>
    `<rect x="92" y="70" width="18" height="112" rx="6" fill="#a1662f" transform="rotate(-30 100 100)"/><path d="M40 52 h84 q8 0 8 8 v18 q0 8 -8 8 h-84 q-14 -6 -14 -17 q0 -11 14 -17Z" fill="#607d8b" transform="rotate(-30 100 100)"/><path d="M132 56 q20 -6 30 8 q-14 0 -22 12Z" fill="#546e7a" transform="rotate(-30 100 100)"/>`,
  paint: () =>
    `<path d="M48 64 H152 V164 Q100 178 48 164Z" fill="#eceff1" stroke="#b0bec5" stroke-width="4"/><ellipse cx="100" cy="64" rx="52" ry="12" fill="#cfd8dc"/><path d="M48 64 q-4 -40 52 -46 q56 6 52 46" fill="none" stroke="#78909c" stroke-width="4"/><rect x="58" y="96" width="84" height="48" rx="8" fill="#0f7b5f"/><path d="M58 112 q20 12 42 0 t42 0 v32 h-84Z" fill="#26a69a"/><path d="M100 52 q8 10 0 18" stroke="#ffffff" stroke-width="5" fill="none"/>`,
  shirt: () =>
    `<path d="M70 36 L40 52 L22 92 L50 104 L58 86 V176 H142 V86 L150 104 L178 92 L160 52 L130 36 Q100 56 70 36Z" fill="#c4553a"/><g clip-path="url(#kitenge)"><g opacity=".9">${[
      0, 1, 2, 3, 4,
    ]
      .map((r) =>
        [0, 1, 2, 3, 4]
          .map(
            (c) =>
              `<circle cx="${62 + c * 20}" cy="${70 + r * 24}" r="6" fill="${(r + c) % 2 ? '#f5a623' : '#ffffff'}"/>`,
          )
          .join(''),
      )
      .join('')}</g></g><path d="M70 36 Q100 56 130 36" stroke="#8e3a25" stroke-width="5" fill="none"/>`,
  sandals: () =>
    `${[
      [70, -8],
      [130, 8],
    ]
      .map(
        ([x, rot]) =>
          `<g transform="rotate(${rot} ${x} 110)"><ellipse cx="${x}" cy="110" rx="26" ry="62" fill="#8d6e63"/><ellipse cx="${x}" cy="110" rx="20" ry="54" fill="#a1887f"/><path d="M${x - 22} 90 Q${x} 70 ${x + 22} 90" stroke="#4e342e" stroke-width="10" fill="none"/><path d="M${x - 20} 120 h40" stroke="#4e342e" stroke-width="9"/></g>`,
      )
      .join('')}`,
  rice: () =>
    `<path d="M44 52 Q100 36 156 52 L164 172 Q100 186 36 172Z" fill="#efebe9" stroke="#bcaaa4" stroke-width="4"/><path d="M58 40 q42 -16 84 0" stroke="#8d6e63" stroke-width="6" fill="none"/><rect x="60" y="86" width="80" height="54" rx="10" fill="#c4553a"/><text x="100" y="118" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-weight="800" font-size="17" fill="#fff">PISHORI</text>${[
      0, 1, 2, 3, 4,
    ]
      .map(
        (i) =>
          `<ellipse cx="${70 + i * 15}" cy="156" rx="5" ry="3" fill="#fffde7" transform="rotate(${i * 20} ${70 + i * 15} 156)"/>`,
      )
      .join('')}`,
  oil: () =>
    `<path d="M76 40 h48 v18 q24 14 24 40 v66 q0 12 -12 12 h-72 q-12 0 -12 -12 v-66 q0 -26 24 -40Z" fill="#fdd835" stroke="#f9a825" stroke-width="4"/><rect x="82" y="26" width="36" height="18" rx="5" fill="#2e7d32"/><rect x="60" y="100" width="80" height="44" rx="8" fill="#ffffff" opacity=".9"/><path d="M100 108 q12 14 0 28 q-12 -14 0 -28Z" fill="#f9a825"/>`,
  avocado: () =>
    `<path d="M100 26 C 140 26 158 120 150 150 C 142 178 58 178 50 150 C 42 120 60 26 100 26Z" fill="#33691e"/><path d="M100 40 C 132 40 146 120 140 146 C 134 168 66 168 60 146 C 54 120 68 40 100 40Z" fill="#c5e1a5"/><circle cx="100" cy="128" r="26" fill="#8d5524"/><ellipse cx="92" cy="120" rx="8" ry="6" fill="#b07a45"/>`,
  spice: () =>
    `<rect x="56" y="66" width="88" height="104" rx="14" fill="#fff8e1" stroke="#ffcc80" stroke-width="4"/><rect x="62" y="42" width="76" height="28" rx="8" fill="#c4553a"/><path d="M58 118 h84 v38 q0 14 -14 14 h-56 q-14 0 -14 -14Z" fill="#d84315"/><rect x="70" y="84" width="60" height="28" rx="6" fill="#ffffff"/><text x="100" y="104" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-weight="800" font-size="15" fill="#bf360c">PILAU</text>`,
  // Category art
  basket: () =>
    `<path d="M30 92 H170 L152 170 H48Z" fill="#c68b4e"/><path d="M42 112 h116 M48 136 h104 M54 158 h92" stroke="#8d5a2b" stroke-width="5"/><path d="M60 92 Q100 20 140 92" stroke="#8d5a2b" stroke-width="8" fill="none"/><circle cx="76" cy="84" r="20" fill="#e53935"/>${leaf(112, 92, 20, '#2e7d32').replace('<g', '<g opacity=".95"')}<circle cx="132" cy="86" r="16" fill="#fdd835"/>`,
  bowl: () =>
    `<path d="M26 96 H174 Q168 170 100 172 Q32 170 26 96Z" fill="#0f7b5f"/><ellipse cx="100" cy="96" rx="74" ry="16" fill="#fff3e0"/><path d="M60 92 q14 -22 30 -6 q16 -24 34 -2 q14 -18 26 2" fill="#f5a623"/><path d="M80 60 q-8 -14 0 -26 M104 56 q-8 -14 0 -26 M128 60 q-8 -14 0 -26" stroke="#90a4ae" stroke-width="5" fill="none" stroke-linecap="round"/>`,
  plate: () =>
    `<circle cx="100" cy="108" r="66" fill="#ffffff" stroke="#cfd8dc" stroke-width="6"/><circle cx="100" cy="108" r="44" fill="#f5a623"/><circle cx="88" cy="98" r="12" fill="#c4553a"/><circle cx="114" cy="118" r="10" fill="#43a047"/><path d="M22 52 v40 q0 10 8 10 v66 M14 52 v30 M30 52 v30" stroke="#78909c" stroke-width="6" fill="none" stroke-linecap="round"/><path d="M178 52 q-16 20 -6 52 v64" stroke="#78909c" stroke-width="7" fill="none" stroke-linecap="round"/>`,
  bed: () =>
    `<rect x="24" y="110" width="152" height="40" rx="8" fill="#1f7a8c"/><rect x="24" y="70" width="18" height="100" rx="5" fill="#6d4c41"/><rect x="158" y="96" width="18" height="74" rx="5" fill="#6d4c41"/><rect x="46" y="90" width="44" height="24" rx="10" fill="#ffffff"/><path d="M90 104 h86 v8 h-86Z" fill="#f5a623"/><path d="M146 54 l6 12 l13 2 l-10 9 l3 13 l-12 -7 l-12 7 l3 -13 l-10 -9 l13 -2Z" fill="#fdd835"/>`,
  phone: () =>
    `<rect x="60" y="24" width="80" height="152" rx="16" fill="#263238"/><rect x="68" y="40" width="64" height="116" rx="6" fill="#4fc3f7"/><circle cx="100" cy="166" r="5" fill="#90a4ae"/><rect x="76" y="54" width="48" height="10" rx="5" fill="#ffffff" opacity=".8"/><rect x="76" y="72" width="32" height="32" rx="6" fill="#f5a623"/><rect x="112" y="72" width="12" height="32" rx="4" fill="#ffffff" opacity=".7"/><rect x="76" y="112" width="48" height="8" rx="4" fill="#ffffff" opacity=".7"/>`,
  lipstick: () =>
    `<rect x="62" y="104" width="34" height="70" rx="6" fill="#455a64"/><rect x="66" y="84" width="26" height="24" rx="4" fill="#b0bec5"/><path d="M68 84 V56 L90 40 V84Z" fill="#d81b60"/><circle cx="136" cy="128" r="34" fill="#f8bbd0"/><circle cx="136" cy="128" r="24" fill="#f48fb1"/><path d="M118 60 l4 10 l10 2 l-8 6 l2 10 l-8 -6 l-8 6 l2 -10 l-8 -6 l10 -2Z" fill="#f5a623"/>`,
  sofa: () =>
    `<rect x="36" y="64" width="128" height="56" rx="20" fill="#c4553a"/><rect x="20" y="96" width="36" height="66" rx="14" fill="#a8432c"/><rect x="144" y="96" width="36" height="66" rx="14" fill="#a8432c"/><rect x="50" y="112" width="100" height="40" rx="10" fill="#d9734f"/><rect x="30" y="160" width="12" height="18" rx="3" fill="#5d4037"/><rect x="158" y="160" width="12" height="18" rx="3" fill="#5d4037"/><rect x="70" y="76" width="26" height="22" rx="8" fill="#f5a623"/>`,
  bucket: () =>
    `<path d="M50 70 H150 L138 172 H62Z" fill="#1f7a8c"/><ellipse cx="100" cy="70" rx="50" ry="12" fill="#4fb3c4"/><path d="M50 70 Q100 0 150 70" stroke="#455a64" stroke-width="6" fill="none"/><path d="M60 110 h80" stroke="#ffffff" stroke-width="6" opacity=".6"/><circle cx="150" cy="44" r="12" fill="#e1f5fe" stroke="#81d4fa" stroke-width="3"/><circle cx="168" cy="66" r="8" fill="#e1f5fe" stroke="#81d4fa" stroke-width="3"/>`,
  shop: () =>
    `<rect x="36" y="78" width="128" height="94" fill="#fffdf8" stroke="#b0a58f" stroke-width="4"/><path d="M28 50 H172 L178 82 H22Z" fill="#0f7b5f"/>${[
      0, 1, 2, 3, 4, 5,
    ]
      .map((i) => `<path d="M${22 + i * 26} 82 q13 18 26 0" fill="${i % 2 ? '#0f7b5f' : '#ffffff'}"/>`)
      .join(
        '',
      )}<rect x="52" y="104" width="44" height="40" rx="4" fill="#4fc3f7"/><rect x="112" y="104" width="36" height="68" rx="4" fill="#c4553a"/><circle cx="140" cy="140" r="3" fill="#fdd835"/>`,
  car: () =>
    `<path d="M30 124 l14 -38 q6 -14 22 -14 h68 q16 0 22 14 l14 38 v30 h-140Z" fill="#c4553a"/><path d="M52 86 h96 l10 28 h-116Z" fill="#b3e5fc"/><path d="M100 86 v28" stroke="#c4553a" stroke-width="6"/><circle cx="62" cy="156" r="18" fill="#263238"/><circle cx="138" cy="156" r="18" fill="#263238"/><circle cx="62" cy="156" r="7" fill="#90a4ae"/><circle cx="138" cy="156" r="7" fill="#90a4ae"/><rect x="34" y="124" width="18" height="10" rx="3" fill="#fdd835"/><rect x="148" y="124" width="18" height="10" rx="3" fill="#fdd835"/>`,
  box: () =>
    `<path d="M100 32 L170 64 V140 L100 172 L30 140 V64Z" fill="#d7a86e"/><path d="M100 32 L170 64 L100 96 L30 64Z" fill="#e8c497"/><path d="M100 96 V172" stroke="#b8864b" stroke-width="4"/><path d="M64 48 L136 80 V104" stroke="#f5a623" stroke-width="10" fill="none"/>`,
  support: () =>
    `<circle cx="100" cy="88" r="44" fill="#f2c9a0"/><path d="M56 86 q0 -54 44 -54 q44 0 44 54" stroke="#16211d" stroke-width="10" fill="none"/><rect x="44" y="78" width="20" height="36" rx="8" fill="#0f7b5f"/><rect x="136" y="78" width="20" height="36" rx="8" fill="#0f7b5f"/><path d="M146 114 q0 24 -30 26" stroke="#0f7b5f" stroke-width="5" fill="none"/><circle cx="112" cy="140" r="7" fill="#16211d"/><circle cx="86" cy="86" r="5" fill="#16211d"/><circle cx="114" cy="86" r="5" fill="#16211d"/><path d="M88 104 q12 10 24 0" stroke="#16211d" stroke-width="4" fill="none"/><path d="M40 176 q0 -32 60 -34 q60 2 60 34Z" fill="#1f7a8c"/>`,
  cart: () =>
    `<path d="M20 44 h26 l22 92 h88 l18 -66 H58" stroke="#16211d" stroke-width="9" fill="none" stroke-linejoin="round" stroke-linecap="round"/><path d="M60 70 h112 l-16 58 H74Z" fill="#0f7b5f" opacity=".9"/><circle cx="80" cy="162" r="13" fill="#16211d"/><circle cx="146" cy="162" r="13" fill="#16211d"/><circle cx="104" cy="56" r="14" fill="#e53935"/><circle cx="132" cy="50" r="12" fill="#fdd835"/>`,
};

const CLIP_DEFS = `<defs><clipPath id="kitenge"><path d="M58 52 V176 H142 V52Z"/></clipPath></defs>`;

/** One drawing, placed at (x, y) with `size` pixels for its 200-unit box. */
function place(name, x, y, size) {
  const draw = DRAWINGS[name];
  if (!draw) throw new Error(`No drawing called ${name}`);
  return `<g transform="translate(${x} ${y}) scale(${size / 200})">${draw()}</g>`;
}

/** The woven "kikoi" stripe band used across AfriCart (dashboard theme, banners). */
function kikoi(x, y, width, height, colors = [PALETTE.forest, PALETTE.sun, PALETTE.clay, PALETTE.sky, PALETTE.cream]) {
  const stripe = height / 10;
  const pattern = [0, 1, 4, 2, 4, 3, 4, 1, 4, 0];
  return pattern
    .map(
      (c, i) => `<rect x="${x}" y="${y + i * stripe}" width="${width}" height="${stripe + 0.5}" fill="${colors[c]}"/>`,
    )
    .join('');
}

// ---- Compositions --------------------------------------------------------------------------------

/** A square product picture: soft studio background, shadow, the drawing. */
function productSvg(drawing, tint = '#e8f5f0', size = 800) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 800 800">${CLIP_DEFS}
<defs><radialGradient id="bg" cx="50%" cy="38%" r="75%"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="${tint}"/></radialGradient></defs>
<rect width="800" height="800" fill="url(#bg)"/>
<ellipse cx="400" cy="660" rx="230" ry="34" fill="#16211d" opacity=".10"/>
${place(drawing, 130, 110, 540)}
${kikoi(0, 770, 800, 30)}
</svg>`;
}

/** The customer app's category art: a soft circle with the drawing (transparent corners). */
function categorySvg(drawing, tint, size = 192) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 200 200">${CLIP_DEFS}
<circle cx="100" cy="100" r="96" fill="${tint}"/>
<path d="M4 100 a96 96 0 0 0 192 0" fill="#000" opacity=".04"/>
${place(drawing, 30, 30, 140)}
</svg>`;
}

/**
 * A shop's banner (wide). The app lays the shop's name, logo and details over it,
 * so the things the shop sells are a faint pattern, not pictures to read.
 */
function bannerSvg(drawings, color = PALETTE.forest) {
  const tiles = [];
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 9; col += 1) {
      const d = drawings[(row + col) % drawings.length];
      tiles.push(place(d, col * 140 + (row % 2) * 70 - 30, row * 125 + 20, 100));
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="400" viewBox="0 0 1200 400">${CLIP_DEFS}
<defs><linearGradient id="g" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="${color}"/><stop offset="1" stop-color="${PALETTE.ink}"/></linearGradient></defs>
<rect width="1200" height="400" fill="url(#g)"/>
<g opacity=".13">${tiles.join('')}</g>
${kikoi(0, 370, 1200, 30)}
</svg>`;
}

/** A shop logo: the shop's initials on a coloured disc with a stripe. */
function logoSvg(name, color = PALETTE.forest) {
  const initials = name
    .split(/\s+/)
    .filter((w) => /^[A-Za-z]/.test(w))
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
<defs><clipPath id="c"><circle cx="128" cy="128" r="128"/></clipPath></defs>
<g clip-path="url(#c)"><rect width="256" height="256" fill="${color}"/>${kikoi(0, 206, 256, 50)}</g>
<text x="128" y="152" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-weight="800" font-size="92" fill="#ffffff">${esc(initials)}</text>
</svg>`;
}

/** An advert banner (2:1) with a headline, a line of detail and a drawing. */
function advertSvg({ title, line, drawing, color = PALETTE.forest, accent = PALETTE.sun, cta = 'Shop now' }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="600" viewBox="0 0 1200 600">${CLIP_DEFS}
<defs><linearGradient id="g" x1="0" x2="1"><stop offset="0" stop-color="${color}"/><stop offset="1" stop-color="${PALETTE.ink}"/></linearGradient></defs>
<rect width="1200" height="600" fill="url(#g)"/>
<circle cx="900" cy="300" r="250" fill="#ffffff" opacity=".1"/>
<circle cx="900" cy="300" r="190" fill="#ffffff" opacity=".95"/>
${place(drawing, 760, 160, 280)}
<g opacity=".25">${kikoi(0, 0, 1200, 40)}</g>
<text x="70" y="230" font-family="Segoe UI, Arial, sans-serif" font-weight="800" font-size="70" fill="#ffffff">${esc(title)}</text>
<text x="72" y="300" font-family="Segoe UI, Arial, sans-serif" font-size="34" fill="#ffffff" opacity=".9">${esc(line)}</text>
<rect x="70" y="350" width="${cta.length * 21 + 70}" height="76" rx="38" fill="${accent}"/>
<text x="${70 + (cta.length * 21 + 70) / 2}" y="400" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-weight="800" font-size="32" fill="${PALETTE.ink}">${esc(cta)}</text>
${kikoi(0, 560, 1200, 40)}
</svg>`;
}

/** An empty-state picture for the apps (transparent background). */
function spotSvg(drawing, tint = '#e8f5f0', size = 320) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 200 200">${CLIP_DEFS}
<circle cx="100" cy="104" r="88" fill="${tint}"/>
<ellipse cx="100" cy="176" rx="60" ry="8" fill="#16211d" opacity=".08"/>
${place(drawing, 28, 26, 144)}
</svg>`;
}

// Which drawing suits each demo product, by name.
const PRODUCT_ART = [
  [/sukuma|spinach|greens/i, 'greens', '#e8f5e9'],
  [/tomato/i, 'tomato', '#ffebee'],
  [/unga|flour|maize/i, 'flour', '#fff8e1'],
  [/milk/i, 'milk', '#e3f2fd'],
  [/charger/i, 'charger', '#fff8e1'],
  [/cable|usb/i, 'cable', '#eceff1'],
  [/earphone|headphone/i, 'earphones', '#ede7f6'],
  [/nyama|goat|beef|meat/i, 'meat', '#fbe9e7'],
  [/kachumbari|salad/i, 'kachumbari', '#fff3e0'],
  [/ugali/i, 'ugali', '#fffde7'],
  [/paracetamol|tablet|tabs|pill/i, 'pills', '#e3f2fd'],
  [/vitamin/i, 'vitamin', '#fff3e0'],
  [/hammer/i, 'hammer', '#eceff1'],
  [/paint/i, 'paint', '#e0f2f1'],
  [/shirt|kitenge|dress/i, 'shirt', '#fbe9e7'],
  [/sandal|shoe/i, 'sandals', '#efebe9'],
  [/rice|pishori/i, 'rice', '#efebe9'],
  [/oil/i, 'oil', '#fffde7'],
  [/avocado/i, 'avocado', '#f1f8e9'],
  [/masala|spice|pilau/i, 'spice', '#fff8e1'],
];

function artForProduct(name) {
  const hit = PRODUCT_ART.find(([re]) => re.test(name));
  return hit ? { drawing: hit[1], tint: hit[2] } : { drawing: 'box', tint: '#f3ede0' };
}

// Category art (customer app) and what a shop of each category shows on its banner.
const CATEGORY_ART = {
  food: { drawing: 'bowl', tint: '#fff3e0', banner: ['bowl', 'spice', 'meat'], color: '#c4553a' },
  groceries: { drawing: 'basket', tint: '#e8f5e9', banner: ['greens', 'tomato', 'flour'], color: '#0f7b5f' },
  restaurants: { drawing: 'plate', tint: '#fbe9e7', banner: ['meat', 'kachumbari', 'ugali'], color: '#a8432c' },
  hotels: { drawing: 'bed', tint: '#e0f7fa', banner: ['bed', 'plate'], color: '#1f7a8c' },
  electronics: { drawing: 'phone', tint: '#e3f2fd', banner: ['phone', 'charger', 'earphones'], color: '#1f4e8c' },
  fashion: { drawing: 'shirt', tint: '#fce4ec', banner: ['shirt', 'sandals'], color: '#8e3a5b' },
  'beauty-cosmetics': { drawing: 'lipstick', tint: '#fce4ec', banner: ['lipstick'], color: '#ad1457' },
  pharmacy: { drawing: 'pills', tint: '#e8f5e9', banner: ['pills', 'vitamin'], color: '#2e7d32' },
  hardware: { drawing: 'hammer', tint: '#eceff1', banner: ['hammer', 'paint'], color: '#455a64' },
  furniture: { drawing: 'sofa', tint: '#fbe9e7', banner: ['sofa'], color: '#6d4c41' },
  household: { drawing: 'bucket', tint: '#e0f7fa', banner: ['bucket', 'oil'], color: '#1f7a8c' },
  'general-stores': { drawing: 'shop', tint: '#f3ede0', banner: ['rice', 'oil', 'milk'], color: '#0b5f49' },
  automotive: { drawing: 'car', tint: '#ffebee', banner: ['car'], color: '#b71c1c' },
  other: { drawing: 'box', tint: '#f3ede0', banner: ['box'], color: '#5d6a63' },
};

module.exports = {
  PALETTE,
  DRAWINGS,
  CATEGORY_ART,
  artForProduct,
  productSvg,
  categorySvg,
  bannerSvg,
  logoSvg,
  advertSvg,
  spotSvg,
};
