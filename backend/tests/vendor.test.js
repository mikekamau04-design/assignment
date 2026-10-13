'use strict';

/**
 * Phase 5: vendor registration with documents, secure uploads, admin approval,
 * suspension, shop management, relocation requests and accessible themes.
 */

const fs = require('node:fs');
const path = require('node:path');
const request = require('supertest');
const sharp = require('sharp');
const db = require('../src/config/database');
const config = require('../src/config');
const settings = require('../src/services/settings.service');
const users = require('../src/models/user.model');
const emailOutbox = require('../src/providers/email').outbox;
const { createApp } = require('../src/app');
const { hashPassword } = require('../src/utils/password');
const { contrastRatio, normalizeHex, adjustForContrast } = require('../src/utils/color');
const { uniq, kenyanPhone, PLACES } = require('./helpers/fixtures');
const { PASSWORD, bearer, registerCustomer } = require('./helpers/api');

const app = createApp();
afterAll(() => db.close());

// ---- test files ---------------------------------------------------------------
let PNG;
let JPEG_WITH_EXIF;
const PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n',
);
const EVIL_PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj << /Type /Catalog /OpenAction << /S /JavaScript /JS (app.alert(1)) >> >> endobj\n%%EOF\n',
);

beforeAll(async () => {
  PNG = await sharp({ create: { width: 64, height: 40, channels: 3, background: '#0F7B5F' } })
    .png()
    .toBuffer();
  JPEG_WITH_EXIF = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#F5A623' } })
    .jpeg()
    .withExif({ IFD0: { Copyright: 'home-location-secret', Artist: 'Vendor phone' } })
    .toBuffer();
});

function nationalId() {
  return String(10_000_000 + Math.floor(Math.random() * 89_999_999));
}

function vendorFields(overrides = {}) {
  return {
    fullName: 'Njeri Wambui',
    email: `vendor-${uniq()}@example.com`,
    phone: kenyanPhone(),
    password: PASSWORD,
    nationalId: nationalId(),
    shopName: `Njeri Fresh ${uniq()}`,
    shopDescription: 'Fresh fruit and vegetables',
    categoryId: '2',
    lat: String(PLACES.westlands.lat),
    lng: String(PLACES.westlands.lng),
    addressText: 'Westlands Market, stall 12',
    acceptTerms: 'true',
    ...overrides,
  };
}

async function registerVendor(fieldOverrides = {}, files = {}) {
  const fields = vendorFields(fieldOverrides);
  const req = request(app).post('/api/v1/auth/register/vendor');
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) req.field(k, v);
  const attach = {
    nationalIdFront: [PNG, 'id-front.png'],
    nationalIdBack: [PNG, 'id-back.png'],
    ...files,
  };
  for (const [name, spec] of Object.entries(attach)) if (spec) req.attach(name, spec[0], spec[1]);
  const res = await req;
  return { res, fields };
}

async function adminToken(permissionsRole = 'ADMIN') {
  const email = `admin-${uniq()}@africart.test`;
  const admin = await users.create(db, {
    fullName: 'Grace Admin',
    email,
    phone: kenyanPhone(),
    passwordHash: await hashPassword(PASSWORD),
    emailVerified: true,
  });
  await users.addRole(db, admin.id, permissionsRole);
  const res = await request(app)
    .post('/api/v1/auth/login')
    .send({ identifier: email, password: PASSWORD, app: 'ADMIN' });
  return { token: res.body.data.tokens.accessToken, id: admin.id };
}

function privateFileCount() {
  const dir = path.join(config.storage.localRoot, 'private');
  if (!fs.existsSync(dir)) return 0;
  return fs.readdirSync(dir, { recursive: true }).filter((f) => /\.(webp|pdf)$/.test(String(f))).length;
}

// -----------------------------------------------------------------------------
describe('vendor registration', () => {
  let admin;
  beforeAll(async () => {
    admin = await adminToken();
  });

  it('creates a pending vendor with encrypted ID, private documents, a wallet and an admin alert', async () => {
    const before = privateFileCount();
    const { res, fields } = await registerVendor({}, { businessPermit: [PDF, 'permit.pdf'] });

    expect(res.status).toBe(201);
    expect(res.body.data.user.roles).toEqual(['VENDOR']);
    expect(res.body.data.vendor).toMatchObject({
      status: 'PENDING_APPROVAL',
      nationalIdLast4: fields.nationalId.slice(-4),
      shop: { name: fields.shopName, isOpen: false, acceptingOrders: false, locationLocked: false },
    });
    expect(res.body.data.vendor.documents.map((d) => d.type).sort()).toEqual([
      'BUSINESS_PERMIT',
      'NATIONAL_ID_BACK',
      'NATIONAL_ID_FRONT',
    ]);
    expect(privateFileCount()).toBe(before + 3);

    const vendorId = res.body.data.user.id;
    const { rows } = await db.query(
      `SELECT v.national_id_encrypted, v.national_id_hash,
              (SELECT count(*) FROM wallets WHERE owner_type = 'VENDOR' AND owner_id = v.user_id) AS wallets
         FROM vendors v WHERE v.user_id = $1`,
      [vendorId],
    );
    expect(rows[0].national_id_encrypted.toString('latin1')).not.toContain(fields.nationalId);
    expect(rows[0].national_id_hash).not.toContain(fields.nationalId);
    expect(rows[0].wallets).toBe(1);

    const alert = await db.query(`SELECT title FROM notifications WHERE user_id = $1 AND type = 'VENDOR_REGISTERED'`, [
      admin.id,
    ]);
    expect(alert.rows.length).toBeGreaterThan(0);
  });

  it('keeps pending shops invisible to customers', async () => {
    const { res } = await registerVendor();
    const customer = await registerCustomer(app);
    const nearby = await request(app)
      .get('/api/v1/vendors/nearby')
      .set(bearer(customer.token))
      .query({ lat: PLACES.westlands.lat, lng: PLACES.westlands.lng, limit: 50 });
    expect(nearby.body.data.map((s) => s.id)).not.toContain(res.body.data.vendor.shop.id);
  });

  it('re-encodes the logo to WebP and strips hidden photo metadata', async () => {
    const { res } = await registerVendor({}, { logo: [JPEG_WITH_EXIF, 'logo.jpg'] });
    const logoUrl = res.body.data.vendor.shop.logoUrl;
    expect(logoUrl).toMatch(/\/media\/shop-logos\/.+\.webp$/);

    const served = await request(app)
      .get(new URL(logoUrl).pathname)
      .buffer(true)
      .parse((r, cb) => {
        const chunks = [];
        r.on('data', (c) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(served.status).toBe(200);
    expect(served.headers['content-type']).toBe('image/webp');
    const meta = await sharp(served.body).metadata();
    expect(meta.exif).toBeUndefined();
    expect(served.body.toString('latin1')).not.toContain('home-location-secret');
  });

  it('never serves private documents from /media', async () => {
    const { rows } = await db.query('SELECT storage_key FROM vendor_documents LIMIT 1');
    const res = await request(app).get(`/media/${rows[0].storage_key}`);
    expect(res.status).toBe(404);
  });

  it('requires both sides of the National ID', async () => {
    const { res } = await registerVendor({}, { nationalIdBack: null });
    expect(res.status).toBe(422);
    expect(res.body.errorCode).toBe('FILE_REQUIRED');
  });

  it('rejects a file whose contents are not really an image, whatever its name', async () => {
    const { res } = await registerVendor(
      {},
      { nationalIdFront: [Buffer.from('MZ fake program pretending to be a photo'), 'id.jpg'] },
    );
    expect(res.status).toBe(415);
    expect(res.body.errorCode).toBe('UNSUPPORTED_FILE_TYPE');
  });

  it('rejects a PDF carrying a script and records a security event', async () => {
    const { res, fields } = await registerVendor({}, { businessPermit: [EVIL_PDF, 'permit.pdf'] });
    expect(res.status).toBe(415);
    const { rows } = await db.query(
      `SELECT severity, metadata FROM security_events WHERE type = 'SUSPICIOUS_UPLOAD' ORDER BY id DESC LIMIT 1`,
    );
    expect(rows[0].severity).toBe('MEDIUM');
    expect(rows[0].metadata.markers).toEqual(expect.arrayContaining(['/JavaScript', '/OpenAction']));
    expect(await users.findByEmail(db, fields.email)).toBeNull();
  });

  it('rejects files over 5 MB', async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(6 * 1024 * 1024)]);
    const { res } = await registerVendor({}, { nationalIdFront: [big, 'huge.png'] });
    expect(res.status).toBe(413);
    expect(res.body.errorCode).toBe('FILE_TOO_LARGE');
  });

  it('enforces unique shop names regardless of letter case and spacing', async () => {
    const name = `Duka La Mama ${uniq()}`;
    expect((await registerVendor({ shopName: name })).res.status).toBe(201);

    const dup = await registerVendor({ shopName: `  ${name.toUpperCase().replace(/ /g, '   ')} ` });
    expect(dup.res.status).toBe(409);
    expect(dup.res.body.errorCode).toBe('SHOP_NAME_TAKEN');

    const check = await request(app).get('/api/v1/vendors/shop-name-availability').query({ name: name.toLowerCase() });
    expect(check.body.data.available).toBe(false);
    const free = await request(app)
      .get('/api/v1/vendors/shop-name-availability')
      .query({ name: `Brand New ${uniq()}` });
    expect(free.body.data.available).toBe(true);
  });

  it('allows one registration per National ID', async () => {
    const id = nationalId();
    expect((await registerVendor({ nationalId: id })).res.status).toBe(201);
    const dup = await registerVendor({ nationalId: id });
    expect(dup.res.status).toBe(409);
    expect(dup.res.body.errorCode).toBe('NATIONAL_ID_TAKEN');
  });

  it('refuses shops outside Kenya and leaves no uploaded files behind', async () => {
    const before = privateFileCount();
    const { res } = await registerVendor({ lat: '0.3476', lng: '32.5825' });
    expect(res.body.errorCode).toBe('OUTSIDE_SERVICE_AREA');
    expect(privateFileCount()).toBe(before);
  });

  it('validates KRA PIN format and multipart numbers', async () => {
    const bad = await registerVendor({ kraPin: '12345' });
    expect(bad.res.status).toBe(422);
    expect(bad.res.body.details.map((d) => d.field)).toContain('kraPin');

    const good = await registerVendor({ kraPin: 'a123456789z' });
    expect(good.res.status).toBe(201);
    expect(good.res.body.data.vendor.kraPin).toBe('A123456789Z');
  });
});

// -----------------------------------------------------------------------------
describe('vendor approval lifecycle', () => {
  let admin;
  let vendor;
  let customer;

  beforeAll(async () => {
    admin = await adminToken();
    const { res } = await registerVendor({ shopName: `Lifecycle Grocers ${uniq()}` });
    vendor = {
      id: res.body.data.user.id,
      token: res.body.data.tokens.accessToken,
      email: res.body.data.user.email,
      shop: res.body.data.vendor.shop,
    };
    customer = await registerCustomer(app);
  });

  const asAdmin = (method, url) => request(app)[method](`/api/v1/admin${url}`).set(bearer(admin.token));
  const asVendor = (method, url) => request(app)[method](`/api/v1/vendors${url}`).set(bearer(vendor.token));
  const visibleToCustomer = async () => {
    const res = await request(app)
      .get('/api/v1/vendors/nearby')
      .set(bearer(customer.token))
      .query({ lat: PLACES.westlands.lat, lng: PLACES.westlands.lng, q: vendor.shop.name });
    const card = res.body.data.find((s) => s.id === vendor.shop.id);
    // Listed shops show whether they are open; unapproved or suspended shops are not listed at all.
    return card ? (card.openNow ? 'OPEN' : 'LISTED_CLOSED') : 'HIDDEN';
  };

  it('pins every shop on the admin map with its state, for admins only', async () => {
    const map = await asAdmin('get', '/vendors/map');
    expect(map.status).toBe(200);
    const pin = map.body.data.find((s) => s.id === vendor.shop.id);
    expect(pin).toMatchObject({
      name: vendor.shop.name,
      vendorId: expect.any(String),
      state: 'PENDING',
      location: { lat: expect.closeTo(PLACES.westlands.lat, 5), lng: expect.closeTo(PLACES.westlands.lng, 5) },
    });
    const otherCounty = await asAdmin('get', '/vendors/map').query({ countyId: 1 });
    expect(otherCounty.body.data.map((s) => s.id)).not.toContain(vendor.shop.id); // Westlands is Nairobi (47)
    const asCustomer = await request(app).get('/api/v1/admin/vendors/map').set(bearer(customer.token));
    expect(asCustomer.status).toBe(403);
  });

  it('lets a pending vendor sign in and prepare the shop, but not open it', async () => {
    const me = await asVendor('get', '/me');
    expect(me.body.data.status).toBe('PENDING_APPROVAL');

    const open = await asVendor('post', '/me/shop/status').send({ isOpen: true });
    expect(open.status).toBe(403);
    expect(open.body.errorCode).toBe('VENDOR_NOT_ACTIVE');

    const hours = await asVendor('put', '/me/shop/hours').send({
      hours: [0, 1, 2, 3, 4, 5, 6].map((d) => ({ dayOfWeek: d, opens: '00:00', closes: '23:59' })),
    });
    expect(hours.status).toBe(200);
    expect(hours.body.data.shop.operatingHours).toHaveLength(7);

    const badHours = await asVendor('put', '/me/shop/hours').send({
      hours: [
        { dayOfWeek: 1, opens: '25:00', closes: '18:00' },
        { dayOfWeek: 1, opens: '08:00', closes: '18:00' },
      ],
    });
    expect(badHours.status).toBe(422);
  });

  it('keeps admin endpoints away from non-admins', async () => {
    const res = await request(app).get('/api/v1/admin/vendors').set(bearer(customer.token));
    expect(res.status).toBe(403);
  });

  it('lists pending applications and shows the full application with an audited ID view', async () => {
    const list = await asAdmin('get', '/vendors').query({ status: 'PENDING_APPROVAL', q: vendor.shop.name });
    expect(list.body.data).toEqual([expect.objectContaining({ id: vendor.id, status: 'PENDING_APPROVAL' })]);
    expect(list.body.meta.total).toBe(1);

    const detail = await asAdmin('get', `/vendors/${vendor.id}`);
    expect(detail.body.data.owner.nationalId).toMatch(/^\d{8}$/);
    expect(detail.headers['cache-control']).toBe('no-store');

    const doc = detail.body.data.documents[0];
    const file = await asAdmin('get', `/vendors/${vendor.id}/documents/${doc.id}/file`);
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toBe('image/webp');
    expect(file.headers['x-content-type-options']).toBe('nosniff');

    const { rows } = await db.query(
      `SELECT action, actor_name FROM audit_logs WHERE target_id IN ($1, $2) ORDER BY id`,
      [vendor.id, doc.id],
    );
    expect(rows.map((r) => r.action)).toEqual(['VENDOR_ID_VIEWED', 'VENDOR_DOCUMENT_VIEWED']);
    expect(rows[0].actor_name).toBe('Grace Admin');
  });

  it('approves the vendor: shop can open, becomes visible, location is locked, vendor is told', async () => {
    const res = await asAdmin('post', `/vendors/${vendor.id}/approve`).send({ note: 'Documents verified' });
    expect(res.status).toBe(200);

    const again = await asAdmin('post', `/vendors/${vendor.id}/approve`).send({});
    expect(again.body.errorCode).toBe('INVALID_STATE');

    const me = (await asVendor('get', '/me')).body.data;
    expect(me).toMatchObject({ status: 'ACTIVE', shop: { locationLocked: true } });
    expect(me.documents.every((d) => d.reviewStatus === 'APPROVED')).toBe(true);
    expect(emailOutbox.some((m) => m.to === vendor.email && /approved/.test(m.subject))).toBe(true);

    expect(await visibleToCustomer()).toBe('LISTED_CLOSED'); // approved, shown as unavailable until opened
    expect((await asVendor('post', '/me/shop/status').send({ isOpen: true })).status).toBe(200);
    expect(await visibleToCustomer()).toBe('OPEN');

    const { rows } = await db.query(
      `SELECT actor_name, actor_role, reason, previous_value, new_value FROM audit_logs
        WHERE action = 'VENDOR_APPROVED' AND target_id = $1`,
      [vendor.id],
    );
    expect(rows[0]).toMatchObject({
      actor_name: 'Grace Admin',
      actor_role: 'ADMIN',
      reason: 'Documents verified',
      previous_value: { status: 'PENDING_APPROVAL' },
      new_value: { status: 'ACTIVE' },
    });
  });

  it('refuses direct location edits after approval, but accepts an approved relocation request', async () => {
    const direct = await asVendor('patch', '/me/shop').send({ lat: PLACES.nairobiCbd.lat, lng: PLACES.nairobiCbd.lng });
    expect(direct.status).toBe(409);
    expect(direct.body.errorCode).toBe('SHOP_LOCATION_LOCKED');

    const reqRes = await asVendor('post', '/me/shop/location-change-requests').send({
      lat: PLACES.nairobiCbd.lat,
      lng: PLACES.nairobiCbd.lng,
      addressText: 'Moi Avenue, Nairobi CBD',
      reason: 'Moved to a bigger shop in town',
    });
    expect(reqRes.status).toBe(201);
    const dup = await asVendor('post', '/me/shop/location-change-requests').send({
      lat: -1.3,
      lng: 36.8,
      addressText: 'Somewhere else',
      reason: 'Second request',
    });
    expect(dup.body.errorCode).toBe('INVALID_STATE');

    const pending = await asAdmin('get', '/shop-location-requests');
    const mine = pending.body.data.find((r) => r.shop.id === vendor.shop.id);
    expect(mine.moveKm).toBeGreaterThan(1);

    expect((await asAdmin('post', `/shop-location-requests/${mine.id}/decide`).send({ approve: true })).status).toBe(
      200,
    );
    const me = (await asVendor('get', '/me')).body.data;
    expect(me.shop.address).toBe('Moi Avenue, Nairobi CBD');
    expect(me.shop.location.lat).toBeCloseTo(PLACES.nairobiCbd.lat, 4);

    const { rows } = await db.query(
      `SELECT previous_value, new_value FROM audit_logs WHERE action = 'SHOP_LOCATION_CHANGE_APPROVED' AND target_id = $1`,
      [vendor.shop.id],
    );
    expect(rows[0].previous_value.address).toBe('Westlands Market, stall 12');
    expect(rows[0].new_value.address).toBe('Moi Avenue, Nairobi CBD');
  });

  it('suspends the vendor (shop hidden, cannot reopen) and reactivates it', async () => {
    const s = await asAdmin('post', `/vendors/${vendor.id}/suspend`).send({ reason: 'Selling counterfeit goods' });
    expect(s.status).toBe(200);
    expect(await visibleToCustomer()).toBe('HIDDEN');
    expect((await asVendor('post', '/me/shop/status').send({ isOpen: true })).body.errorCode).toBe('VENDOR_NOT_ACTIVE');

    const r = await asAdmin('post', `/vendors/${vendor.id}/reactivate`).send({ reason: 'Investigation cleared' });
    expect(r.status).toBe(200);
    const { rows } = await db.query(
      `SELECT status, lifted_by FROM suspensions WHERE user_id = $1 AND subject_type = 'VENDOR'`,
      [vendor.id],
    );
    expect(rows).toEqual([{ status: 'LIFTED', lifted_by: admin.id }]);
  });

  it('rejects an application with a reason, and resubmitting documents sends it back for review', async () => {
    const { res } = await registerVendor();
    const id = res.body.data.user.id;
    const token = res.body.data.tokens.accessToken;

    const noReason = await asAdmin('post', `/vendors/${id}/reject`).send({});
    expect(noReason.status).toBe(422);
    await asAdmin('post', `/vendors/${id}/reject`).send({ reason: 'ID photo is blurred' });

    const me = await request(app).get('/api/v1/vendors/me').set(bearer(token));
    expect(me.body.data).toMatchObject({ status: 'REJECTED', rejectionReason: 'ID photo is blurred' });

    const resubmit = await request(app)
      .post('/api/v1/vendors/me/documents')
      .set(bearer(token))
      .attach('nationalIdFront', PNG, 'clearer.png');
    expect(resubmit.body.data.status).toBe('PENDING_APPROVAL');
  });
});

// -----------------------------------------------------------------------------
describe('shop themes (readable colours only)', () => {
  let vendorToken;
  let shopSlug;
  let customer;

  beforeAll(async () => {
    const { res } = await registerVendor({ shopName: `Theme Test ${uniq()}` });
    vendorToken = res.body.data.tokens.accessToken;
    shopSlug = res.body.data.vendor.shop.slug;
    const admin = await adminToken();
    await request(app).post(`/api/v1/admin/vendors/${res.body.data.user.id}/approve`).set(bearer(admin.token)).send({});
    await request(app).post('/api/v1/vendors/me/shop/status').set(bearer(vendorToken)).send({ isOpen: true });
    customer = await registerCustomer(app);
  });

  it('computes WCAG contrast correctly', () => {
    expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 5);
    expect(contrastRatio('#777777', '#FFFFFF')).toBeCloseTo(4.48, 2);
    expect(normalizeHex('#abc')).toBe('#AABBCC');
    expect(normalizeHex('red')).toBeNull();
    expect(normalizeHex('javascript:alert(1)')).toBeNull();
    const fixed = adjustForContrast('#CCCCCC', '#FFFFFF', 4.5);
    expect(contrastRatio(fixed, '#FFFFFF')).toBeGreaterThanOrEqual(4.5);
  });

  it('previews a theme and suggests readable fixes for poor contrast', async () => {
    const res = await request(app)
      .post('/api/v1/vendors/me/theme/preview')
      .set(bearer(vendorToken))
      .send({ textColor: '#cccccc', backgroundColor: '#ffffff', buttonColor: '#FFE600' });
    expect(res.body.data.report.passes).toBe(false);
    const suggested = res.body.data.report.suggestions.textColor;
    expect(contrastRatio(suggested, '#FFFFFF')).toBeGreaterThanOrEqual(4.5);
    expect(res.body.data.report.buttonTextColor).toBe('#000000'); // black reads better on bright yellow
  });

  it('refuses to save unreadable colours, and saves readable ones', async () => {
    const bad = await request(app)
      .put('/api/v1/vendors/me/theme')
      .set(bearer(vendorToken))
      .send({ textColor: '#DDDDDD' });
    expect(bad.status).toBe(422);
    expect(bad.body.errorCode).toBe('THEME_CONTRAST_TOO_LOW');
    expect(bad.body.details.suggestions.textColor).toMatch(/^#[0-9A-F]{6}$/);

    const good = await request(app).put('/api/v1/vendors/me/theme').set(bearer(vendorToken)).send({
      primaryColor: '#123456',
      secondaryColor: '#ffffff',
      accentColor: '#B35900',
      buttonColor: '#123456',
      textColor: '#111111',
    });
    expect(good.status).toBe(200);
    expect(good.body.data).toMatchObject({
      source: 'CUSTOM',
      colors: { primaryColor: '#123456' },
      buttonTextColor: '#FFFFFF',
    });

    const page = await request(app)
      .get(`/api/v1/vendors/${shopSlug}`)
      .set(bearer(customer.token))
      .query({ lat: PLACES.westlands.lat, lng: PLACES.westlands.lng });
    expect(page.body.data.theme).toMatchObject({ primaryColor: '#123456', isPlatformDefault: false });
  });

  it('rejects anything that is not a plain colour (no CSS or script injection)', async () => {
    for (const value of ['red;background:url(https://evil.example)', '<script>', 'expression(alert(1))', '#12345G']) {
      const res = await request(app)
        .put('/api/v1/vendors/me/theme')
        .set(bearer(vendorToken))
        .send({ primaryColor: value });
      expect(res.status).toBe(422);
    }
    const extra = await request(app)
      .put('/api/v1/vendors/me/theme')
      .set(bearer(vendorToken))
      .send({ fontFamily: 'Comic Sans' });
    expect(extra.status).toBe(422);
  });

  it('follows the platform theme policy set by the Super Admin', async () => {
    const original = await settings.get('themes.policy');
    try {
      await db.query(`UPDATE settings SET value = $1 WHERE key = 'themes.policy'`, [
        { ...original, allowCustomColors: false },
      ]);
      settings.clearCache();
      const res = await request(app)
        .put('/api/v1/vendors/me/theme')
        .set(bearer(vendorToken))
        .send({ primaryColor: '#123456' });
      expect(res.body.errorCode).toBe('THEME_NOT_ALLOWED');

      const { rows } = await db.query(`SELECT id FROM theme_presets WHERE name = 'Ocean Blue'`);
      const preset = await request(app)
        .put('/api/v1/vendors/me/theme')
        .set(bearer(vendorToken))
        .send({ presetId: rows[0].id });
      expect(preset.status).toBe(200);
      expect(preset.body.data.colors.primaryColor).toBe('#0B5CAD');
    } finally {
      await db.query(`UPDATE settings SET value = $1 WHERE key = 'themes.policy'`, [original]);
      settings.clearCache();
    }
  });

  it('resets to the platform default', async () => {
    const res = await request(app).delete('/api/v1/vendors/me/theme').set(bearer(vendorToken));
    expect(res.body.data.source).toBe('PLATFORM_DEFAULT');
  });
});
