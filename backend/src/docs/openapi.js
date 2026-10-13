'use strict';

/**
 * OpenAPI 3.1 document for the AfriCart API (Section 42), generated from the
 * code itself:
 *   - endpoints and methods  the real Express routes (every one, nothing listed by hand)
 *   - authentication         authenticate / requireApp / requirePermission annotations
 *   - parameters and bodies  the Zod schemas the route validates with
 *   - responses              real examples recorded while the test suite runs
 *                            (docs/api-examples.json, `npm run docs:examples`)
 *   - errors                 the error codes each middleware can return, plus every
 *                            code the tests actually saw, from the error catalogue
 *
 * `npm run docs:openapi` writes docs/openapi.json; a test fails if it is out of date.
 * collectRoutes() must run in a fresh module registry (a new process or
 * jest.isolateModules), because it records mount paths while the routes load.
 */

const fs = require('node:fs');
const path = require('node:path');
const { z } = require('zod');
const ErrorCodes = require('../utils/errorCodes');
const pkg = require('../../package.json');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const SPEC_FILE = path.join(ROOT, 'docs', 'openapi.json');
const EXAMPLES_FILE = path.join(ROOT, 'docs', 'api-examples.json');

// Development-only helpers and the documentation pages themselves are not part of the API.
const EXCLUDED = [/^\/api\/v1\/dev(\/|$)/, /^\/api\/docs(\/|$)/];

// ---- Routes ----------------------------------------------------------------------------

const joinPath = (a, b) => {
  const p = `${a}/${b}`.replace(/\/+/g, '/');
  return p.length > 1 ? p.replace(/\/$/, '') : p;
};
const toOpenApiPath = (p) => p.replace(/:(\w+)/g, '{$1}');

/** Every route of the app: method, OpenAPI path and the full middleware chain. */
function collectRoutes() {
  const Router = require('router');
  const originalUse = Router.prototype.use;
  let recorded = 0;
  Router.prototype.use = function use(...args) {
    const before = this.stack.length;
    const result = originalUse.apply(this, args);
    const mount = typeof args[0] === 'string' ? args[0] : '/';
    for (let i = before; i < this.stack.length; i += 1) this.stack[i].mountPath = mount;
    recorded += this.stack.length - before;
    return result;
  };
  let app;
  try {
    app = require('../app').createApp();
  } finally {
    Router.prototype.use = originalUse;
  }
  if (!recorded) throw new Error('collectRoutes() must run in a fresh module registry');

  const out = [];
  (function walk(router, prefix, inherited) {
    const chain = [...inherited];
    for (const layer of router.stack) {
      if (layer.route) {
        const full = joinPath(prefix, layer.route.path);
        const applies = chain.filter((m) => full === m.scope || full.startsWith(`${m.scope}/`) || m.scope === '/');
        for (const method of new Set(layer.route.stack.map((l) => l.method))) {
          const handlers = layer.route.stack.filter((l) => l.method === method).map((l) => l.handle);
          out.push({ method, path: toOpenApiPath(full), stack: [...applies.map((m) => m.fn), ...handlers] });
        }
      } else if (Array.isArray(layer.handle.stack)) {
        walk(layer.handle, joinPath(prefix, layer.mountPath || '/'), chain);
      } else {
        chain.push({ scope: joinPath(prefix, layer.mountPath || '/'), fn: layer.handle });
      }
    }
  })(app.router, '', []);
  return out.filter((r) => !EXCLUDED.some((re) => re.test(r.path)));
}

// ---- Schemas ---------------------------------------------------------------------------

/** Zod -> JSON Schema (what the client sends), without validator noise. */
function jsonSchema(schema) {
  const s = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any', target: 'draft-2020-12' });
  delete s.$schema;
  return clean(s);
}

function clean(node) {
  if (Array.isArray(node)) return node.map(clean);
  if (!node || typeof node !== 'object') return node;
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    if ((k === 'maximum' && v === Number.MAX_SAFE_INTEGER) || (k === 'minimum' && v === Number.MIN_SAFE_INTEGER))
      continue;
    if (k === 'pattern' && node.format) continue; // e.g. date-time, uuid: the format says it
    out[k] = clean(v);
  }
  return out;
}

const objectProps = (schema) => {
  const s = jsonSchema(schema);
  return { properties: s.properties || {}, required: new Set(s.required || []), schema: s };
};

// ---- Operations ------------------------------------------------------------------------

function metaOf(stack) {
  const meta = {
    errors: new Set(),
    schemas: {},
    apps: [],
    permissions: [],
    anyOfPermissions: [],
    roles: [],
    limits: [],
  };
  for (const fn of stack) {
    const m = fn.openapi;
    if (!m) continue;
    for (const e of m.errors || []) meta.errors.add(e);
    if (m.schemas) Object.assign(meta.schemas, m.schemas);
    if (m.auth && meta.auth !== 'required') meta.auth = m.auth;
    for (const k of ['apps', 'permissions', 'anyOfPermissions', 'roles']) if (m[k]) meta[k].push(...m[k]);
    if (m.rateLimit) meta.limits.push(m.rateLimit);
    if (m.multipart) meta.multipart = m.multipart;
    if (m.idempotencyKey) meta.idempotencyKey = true;
    if (m.verifiedEmail) meta.verifiedEmail = true;
    if (m.verifiedPhone) meta.verifiedPhone = true;
  }
  return meta;
}

function tagOf(p) {
  const [, , , first, second] = p.split('/');
  if (first === 'admin' && second === 'security') return 'Admin · Security Center';
  if (first === 'admin') return 'Admin';
  if (first === 'super-admin') return 'Super Admin';
  return first ? first[0].toUpperCase() + first.slice(1) : 'API';
}

const cap = (t) => t[0].toUpperCase() + t.slice(1);
const words = (seg) => seg.replace(/[-_]/g, ' ');
const singular = (seg) =>
  words(seg)
    .replace(/ies$/, 'y')
    .replace(/([^s])s$/, '$1');
const isParam = (seg) => /^\{/.test(seg || '');

/** A readable name from the path: "POST /riders/{id}/suspend" -> "Suspend rider". */
function pathSummary(method, p) {
  const segs = p
    .replace(/^\/api\/v1\/?/, '')
    .split('/')
    .filter((x) => x && x !== 'me');
  const last = segs.at(-1) || 'api';
  const prev = segs.at(-2);
  if (isParam(last)) {
    const res = prev ? singular(prev) : 'item';
    return (
      { get: `Get ${res}`, patch: `Update ${res}`, put: `Replace ${res}`, delete: `Delete ${res}` }[method] || cap(res)
    );
  }
  const owner = isParam(prev) ? ` ${singular(segs.at(-3) || '')}`.trimEnd() : '';
  if (method === 'get') return /s$/.test(last) && !owner ? `List ${words(last)}` : `${cap(words(last))}${owner}`;
  if (method === 'post' && /s$/.test(last) && !owner) return `Create ${singular(last)}`;
  return `${cap(words(last))}${owner}`;
}

/** The controller's name ("vendorAccept" -> "Vendor accept") when it says enough, else from the path. */
function summaryOf(stack, method, p) {
  const name = stack.at(-1)?.name;
  // "adminGet", "vendorDelete": the role prefix plus one verb says too little.
  const meaningful = name && /[a-z][A-Z]/.test(name) && !/^(admin|vendor|rider|customer)[A-Z][a-z]+$/.test(name);
  if (meaningful) {
    return cap(name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase());
  }
  return pathSummary(method, p);
}

const minutes = (ms) => (ms % 60_000 === 0 ? `${ms / 60_000} min` : `${ms / 1000} s`);

function describeAccess(meta) {
  const lines = [];
  if (meta.auth === 'required') {
    lines.push(
      `**Sign-in:** required (Bearer access token${meta.apps.length ? ` issued to the ${meta.apps.join(' or ')} app` : ''}).`,
    );
  } else if (meta.auth === 'optional') {
    lines.push('**Sign-in:** optional; a signed-in caller may get a more personal answer.');
  } else {
    lines.push('**Sign-in:** not required.');
  }
  if (meta.permissions.length)
    lines.push(`**Admin permission:** ${meta.permissions.map((x) => `\`${x}\``).join(' and ')}.`);
  if (meta.anyOfPermissions.length) {
    lines.push(`**Admin permission:** one of ${meta.anyOfPermissions.map((x) => `\`${x}\``).join(', ')}.`);
  }
  if (meta.roles.length) lines.push(`**Role:** ${meta.roles.join(' or ')}.`);
  if (meta.verifiedEmail) lines.push('**Verified email** required.');
  if (meta.verifiedPhone) lines.push('**Verified phone** required.');
  if (meta.idempotencyKey) {
    lines.push('**Idempotent:** send a unique `Idempotency-Key`; retrying with the same key returns the first result.');
  }
  for (const l of meta.limits.filter((x) => x.name !== 'api')) {
    lines.push(`**Rate limit:** ${l.limit} requests per ${minutes(l.windowMs)} per network (\`${l.name}\`).`);
  }
  return lines.join('\n\n');
}

function parameters(p, meta) {
  const params = [];
  const pathNames = [...p.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
  const fromParams = meta.schemas.params ? objectProps(meta.schemas.params).properties : {};
  for (const name of pathNames) {
    params.push({ name, in: 'path', required: true, schema: fromParams[name] || { type: 'string' } });
  }
  if (meta.schemas.query) {
    const { properties, required } = objectProps(meta.schemas.query);
    for (const [name, schema] of Object.entries(properties)) {
      const { description, ...rest } = schema;
      params.push({
        name,
        in: 'query',
        required: required.has(name),
        ...(description ? { description } : {}),
        schema: rest,
      });
    }
  }
  if (meta.idempotencyKey) {
    params.push({
      name: 'Idempotency-Key',
      in: 'header',
      required: true,
      description:
        'A unique value per action (8-128 letters, digits, - or _), e.g. a UUID made when the button is tapped.',
      schema: { type: 'string', pattern: '^[A-Za-z0-9_-]{8,128}$' },
    });
  }
  return params;
}

function requestBody(meta) {
  if (meta.multipart) {
    const base = meta.schemas.body ? objectProps(meta.schemas.body) : { properties: {}, required: new Set() };
    const properties = { ...base.properties };
    for (const f of meta.multipart) {
      const file = { type: 'string', format: 'binary' };
      properties[f.name] = (f.maxCount || 1) > 1 ? { type: 'array', items: file, maxItems: f.maxCount } : file;
    }
    return {
      required: true,
      content: {
        'multipart/form-data': {
          schema: { type: 'object', properties, ...(base.required.size ? { required: [...base.required] } : {}) },
        },
      },
    };
  }
  if (!meta.schemas.body) return undefined;
  const schema = jsonSchema(meta.schemas.body);
  if (schema.type === 'object' && !Object.keys(schema.properties || {}).length) return undefined; // "send nothing"
  return { required: true, content: { 'application/json': { schema } } };
}

const errorExample = (code) => ({ success: false, message: ErrorCodes[code].message, errorCode: code });

function errorResponses(codes) {
  const byStatus = {};
  for (const code of [...codes].sort()) {
    if (!ErrorCodes[code]) continue;
    (byStatus[ErrorCodes[code].status] ||= []).push(code);
  }
  const out = {};
  for (const [status, list] of Object.entries(byStatus)) {
    out[status] = {
      description: list.map((c) => `\`${c}\``).join(', '),
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/Error' },
          examples: Object.fromEntries(list.map((c) => [c, { $ref: `#/components/examples/${c}` }])),
        },
      },
    };
  }
  return out;
}

function successResponse(recorded) {
  if (!recorded) {
    return {
      200: {
        description: 'Success',
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Success' } } },
      },
    };
  }
  if (recorded.status === 204) return { 204: { description: 'Done (no content)' } };
  if (recorded.contentType && !recorded.contentType.includes('json')) {
    return {
      [recorded.status]: {
        description: 'Success (file download)',
        content: { [recorded.contentType]: { schema: { type: 'string', format: 'binary' } } },
      },
    };
  }
  return {
    [recorded.status]: {
      description: recorded.status === 201 ? 'Created' : 'Success',
      content: { 'application/json': { schema: { $ref: '#/components/schemas/Success' }, example: recorded.example } },
    },
  };
}

function operation(route, examples) {
  const meta = metaOf(route.stack);
  const key = `${route.method.toUpperCase()} ${route.path}`;
  const recorded = examples[key];
  const codes = new Set([...meta.errors, 'INTERNAL_ERROR', 'RATE_LIMITED', ...(recorded?.errors || [])]);
  if (!route.path.startsWith('/api/v1/health')) codes.add('IP_BLOCKED');
  if (/\{\w+\}/.test(route.path)) codes.add('NOT_FOUND');
  if (meta.schemas.body && !meta.multipart) ['INVALID_JSON', 'PAYLOAD_TOO_LARGE'].forEach((c) => codes.add(c));

  const op = {
    tags: [tagOf(route.path)],
    summary: (() => {
      const text = summaryOf(route.stack, route.method, route.path);
      return meta.multipart && !text.includes(' ') ? `Upload ${text.toLowerCase()}` : text;
    })(),
    operationId: `${route.method}${route.path
      .replace(/\/api\/v1/, '')
      .replace(/[{}]/g, '')
      .replace(/[^A-Za-z0-9]+(.)?/g, (_, c) => (c ? c.toUpperCase() : ''))}`,
    description: describeAccess(meta),
    security:
      meta.auth === 'required' ? [{ bearerAuth: [] }] : meta.auth === 'optional' ? [{}, { bearerAuth: [] }] : [],
  };
  if (meta.apps.length) op['x-apps'] = [...new Set(meta.apps)];
  if (meta.permissions.length || meta.anyOfPermissions.length) {
    op['x-permissions'] = [...new Set([...meta.permissions, ...meta.anyOfPermissions])];
  }
  const params = parameters(route.path, meta);
  if (params.length) op.parameters = params;
  const body = requestBody(meta);
  if (body) op.requestBody = body;
  op.responses = { ...successResponse(recorded?.status ? recorded : null), ...errorResponses(codes) };
  return op;
}

// ---- Document --------------------------------------------------------------------------

const INTRO = `The AfriCart API serves the customer, vendor and rider apps and the admin dashboard. Kenya only.

**Conventions**
- Every response is JSON in one envelope: \`{ "success": true, "message"?, "data", "meta"? }\`, or for errors \`{ "success": false, "message", "errorCode", "requestId", "details"? }\`. Apps switch on \`errorCode\`, never on the message.
- Money is always an integer number of **cents** (KES 45 = \`4500\`). M-Pesa moves whole shillings only.
- Times are ISO 8601 in UTC; Kenyan dates (e.g. operating hours) are Nairobi time.
- Lists take \`page\` and \`limit\` and return \`meta: { page, limit, total }\`.

**Authentication**
1. \`POST /api/v1/auth/login\` with \`{ identifier, password, app }\` (\`app\` is CUSTOMER, VENDOR, RIDER or ADMIN; an account may only sign in to apps it has a role for).
2. Send \`Authorization: Bearer <accessToken>\`. Access tokens last 15 minutes.
3. \`POST /api/v1/auth/refresh\` with the refresh token for a new pair (each refresh token works once; reusing an old one signs out every device). The dashboard keeps its refresh token in an httpOnly cookie instead.

Admin endpoints also need a permission (\`x-permissions\` on each operation); the Super Admin holds them all.

**Live updates** use Socket.IO at \`/socket.io\` with \`auth: { token }\` (see docs/01-architecture.md).

**Limits:** by default 300 requests a minute per network across the API, plus tighter limits on sign-in, registration and codes. A blocked address gets \`IP_BLOCKED\` everywhere except \`/health\`.`;

function buildSpec({ routes = collectRoutes(), examples = readExamples() } = {}) {
  const paths = {};
  const sorted = [...routes].sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
  for (const r of sorted) {
    (paths[r.path] ||= {})[r.method] = operation(r, examples);
  }
  const tags = [...new Set(sorted.map((r) => tagOf(r.path)))].sort().map((name) => ({ name }));
  return {
    openapi: '3.1.0',
    info: { title: 'AfriCart API', version: pkg.version, description: INTRO },
    servers: [{ url: 'http://localhost:4000', description: 'Local development' }],
    tags,
    paths,
    components: {
      examples: Object.fromEntries(
        Object.keys(ErrorCodes)
          .sort()
          .map((c) => [c, { summary: ErrorCodes[c].message, value: errorExample(c) }]),
      ),
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description: 'Access token from /auth/login or /auth/refresh (15 minutes).',
        },
      },
      schemas: {
        Success: {
          type: 'object',
          required: ['success', 'data'],
          properties: {
            success: { const: true },
            message: { type: 'string' },
            data: {},
            meta: {
              type: 'object',
              properties: { page: { type: 'integer' }, limit: { type: 'integer' }, total: { type: 'integer' } },
            },
          },
        },
        Error: {
          type: 'object',
          required: ['success', 'message', 'errorCode'],
          properties: {
            success: { const: false },
            message: { type: 'string', description: 'Safe to show to the user.' },
            errorCode: { type: 'string', enum: Object.keys(ErrorCodes) },
            requestId: { type: 'string', description: 'Quote this to support; it finds the request in the logs.' },
            details: {
              description: 'For VALIDATION_ERROR: which fields are wrong.',
              type: 'array',
              items: { type: 'object', properties: { field: { type: 'string' }, message: { type: 'string' } } },
            },
          },
        },
      },
    },
  };
}

function readExamples() {
  return fs.existsSync(EXAMPLES_FILE) ? JSON.parse(fs.readFileSync(EXAMPLES_FILE, 'utf8')) : {};
}

const serialise = (spec) => `${JSON.stringify(spec, null, 2)}\n`;

module.exports = { collectRoutes, buildSpec, serialise, SPEC_FILE, EXAMPLES_FILE };
