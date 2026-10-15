'use strict';

/**
 * Central configuration.
 *
 * Every environment variable the API reads is declared and validated here, so a
 * misconfigured deployment fails at startup instead of at the first request.
 * Business rules (radius, commissions, fees, ad durations) are NOT configured
 * here: they live in the database `settings` table so the Super Admin can change
 * them at runtime (see docs/01-architecture.md, "Configuration layers").
 */

const fs = require('node:fs');
const path = require('node:path');
const dotenv = require('dotenv');
const { z } = require('zod');

const NODE_ENV = process.env.NODE_ENV || 'development';

// Production variables come from the hosting platform's secret store, never a file.
if (NODE_ENV !== 'production') {
  const envFile = NODE_ENV === 'test' ? '.env.test' : '.env';
  dotenv.config({ path: path.resolve(__dirname, '..', '..', envFile), quiet: true });
}

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  LOG_FILE: z.string().optional(),

  DATABASE_URL: z
    .string()
    .min(1, 'DATABASE_URL is required')
    .refine((v) => /^postgres(ql)?:\/\//.test(v), 'DATABASE_URL must start with postgres://'),
  DB_POOL_MAX: z.coerce.number().int().positive().default(20),
  DB_IDLE_TIMEOUT_MS: z.coerce.number().int().nonnegative().default(30_000),
  DB_CONNECTION_TIMEOUT_MS: z.coerce.number().int().positive().default(5_000),
  DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().positive().default(15_000),
  DB_SSL: z.stringbool().default(false),
  // CA certificate for the database's TLS (managed databases usually provide one): a PEM file path.
  DB_SSL_CA: z.string().default(''),
  // Optional separate database for the analytics warehouse (schema "dw"). Empty = the application database.
  WAREHOUSE_DATABASE_URL: z
    .string()
    .default('')
    .refine((v) => v === '' || /^postgres(ql)?:\/\//.test(v), 'WAREHOUSE_DATABASE_URL must start with postgres://'),
  WAREHOUSE_POOL_MAX: z.coerce.number().int().positive().default(5),
  WAREHOUSE_ETL_INTERVAL_MINUTES: z.coerce.number().int().min(5).max(1440).default(60),

  CORS_ORIGINS: z.string().default(''),
  // Number of reverse proxies in front of the API (load balancer, CDN). Used to read the real client IP.
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),

  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(300),

  // --- Authentication (Phase 3) ---
  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(30),
  // Keyed hash for one-time codes, so a leaked database does not reveal them.
  OTP_HMAC_SECRET: z.string().min(32, 'OTP_HMAC_SECRET must be at least 32 characters'),
  // AES-256-GCM key (64 hex characters) for National ID numbers at rest.
  DATA_ENCRYPTION_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/, 'DATA_ENCRYPTION_KEY must be 64 hex characters'),

  // --- Email / SMS providers ---
  // log = print messages to the API log (development); memory = captured by tests.
  EMAIL_PROVIDER: z.enum(['log', 'smtp', 'memory']).default('log'),
  EMAIL_HOST: z.string().optional(),
  EMAIL_PORT: z.coerce.number().int().positive().default(587),
  EMAIL_SECURE: z.stringbool().default(false),
  EMAIL_USER: z.string().optional(),
  EMAIL_PASSWORD: z.string().optional(),
  EMAIL_PASS: z.string().optional(),
  EMAIL_FROM: z.string().default('AfriCart <no-reply@africart.local>'),
  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  // Local driver only: folder for uploaded files (relative paths are relative to backend/).
  UPLOADS_DIR: z.string().default('uploads'),
  // Where public files (logos, product images, ads) are served from: the CDN in production.
  PUBLIC_MEDIA_BASE_URL: z.string().default('http://localhost:4000/media'),
  // s3 driver (AWS S3, Cloudflare R2, DigitalOcean Spaces, MinIO). Two buckets: the public one
  // is served by the CDN at PUBLIC_MEDIA_BASE_URL; the private one (ID documents) is never public.
  S3_ENDPOINT: z.string().default(''),
  S3_REGION: z.string().default('auto'),
  S3_ACCESS_KEY_ID: z.string().default(''),
  S3_SECRET_ACCESS_KEY: z.string().default(''),
  S3_PUBLIC_BUCKET: z.string().default(''),
  S3_PRIVATE_BUCKET: z.string().default(''),
  S3_FORCE_PATH_STYLE: z.stringbool().default(false),
  // Background jobs (dispatch, payouts, push, ETL) run in this process. They are safe on
  // several servers at once; set false to keep them to chosen instances.
  JOBS_ENABLED: z.stringbool().default(true),

  // --- Payments (Phase 10) ---
  // simulated = no money moves (development and tests); mpesa = Safaricom Daraja (sandbox or production).
  PAYMENT_PROVIDER: z.enum(['simulated', 'mpesa']).default('simulated'),
  // Real-time: with REDIS_URL, live events reach clients on every API server (Socket.IO Redis adapter).
  REDIS_URL: z.string().default(''),
  // Push notifications: "fcm" (Firebase Cloud Messaging), "memory" (tests), "log" (development), "none".
  PUSH_PROVIDER: z.enum(['fcm', 'memory', 'log', 'none']).default('log'),
  FIREBASE_SERVICE_ACCOUNT_PATH: z.string().default(''),
  // Sign in with Google (customer app): the app's OAuth client IDs (Android, iOS, web), comma-separated.
  // Client IDs are public, not secrets. Empty = Google sign-in switched off.
  GOOGLE_CLIENT_IDS: z.string().default(''),
  // Public HTTPS address of this API, used to build the callback URLs Safaricom calls.
  PUBLIC_API_BASE_URL: z.string().default('http://localhost:4000'),
  // Secret path segment in callback URLs, so forged callbacks cannot reach the handler.
  MPESA_CALLBACK_TOKEN: z.string().min(32, 'MPESA_CALLBACK_TOKEN must be at least 32 characters').optional(),
  // Optional comma-separated IP addresses allowed to call the M-Pesa callbacks.
  MPESA_CALLBACK_IPS: z.string().default(''),
  MPESA_ENV: z.enum(['sandbox', 'production']).default('sandbox'),
  MPESA_CONSUMER_KEY: z.string().optional(),
  MPESA_CONSUMER_SECRET: z.string().optional(),
  MPESA_SHORTCODE: z.string().optional(),
  MPESA_PASSKEY: z.string().optional(),
  MPESA_TRANSACTION_TYPE: z.enum(['CustomerPayBillOnline', 'CustomerBuyGoodsOnline']).default('CustomerPayBillOnline'),
  // Till number for Buy Goods (defaults to the shortcode for Paybill).
  MPESA_PARTY_B: z.string().optional(),
  MPESA_B2C_SHORTCODE: z.string().optional(),
  MPESA_B2C_INITIATOR_NAME: z.string().optional(),
  MPESA_B2C_SECURITY_CREDENTIAL: z.string().optional(),

  // --- Card payments: Visa and Mastercard (UPDATE-5) ---
  // none = cards switched off; simulated = no money moves (development and tests); flutterwave = real cards.
  CARD_PROVIDER: z.enum(['none', 'simulated', 'flutterwave']).default('simulated'),
  // Flutterwave secret key (FLWSECK-...). Server only: never in the apps or in git.
  FLUTTERWAVE_SECRET_KEY: z.string().optional(),
  // The "secret hash" set in the Flutterwave dashboard (Settings -> Webhooks); Flutterwave
  // sends it in the verif-hash header so forged webhooks are refused.
  FLUTTERWAVE_SECRET_HASH: z.string().min(32, 'FLUTTERWAVE_SECRET_HASH must be at least 32 characters').optional(),
  FLUTTERWAVE_BASE_URL: z.string().default('https://api.flutterwave.com/v3'),
  // Optional: where the "Back to AfriCart" button on the after-payment page goes (the customer web app).
  CUSTOMER_APP_URL: z.string().default(''),

  SMS_PROVIDER: z.enum(['log', 'africastalking', 'memory']).default('log'),

  // --- Masked calls between rider and customer (UPDATE-11) ---
  // none = calls off (chat only); simulated = development and tests; africastalking = real calls
  // through an Africa's Talking virtual number (uses AT_USERNAME / AT_API_KEY).
  VOICE_PROVIDER: z.enum(['none', 'simulated', 'africastalking']).default('simulated'),
  // The virtual number calls come from, e.g. +254711082000 (from the Africa's Talking Voice dashboard).
  AT_VOICE_NUMBER: z.string().optional(),
  // Secret path segment in the voice callback URL (set the same URL in the Voice dashboard).
  VOICE_CALLBACK_TOKEN: z.string().min(32, 'VOICE_CALLBACK_TOKEN must be at least 32 characters').optional(),
  AT_USERNAME: z.string().optional(),
  AT_API_KEY: z.string().optional(),
  AT_SENDER_ID: z.string().optional(),
});

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
  throw new Error(`Invalid environment configuration:\n${issues}`);
}

const env = parsed.data;

const corsOrigins = env.CORS_ORIGINS.split(',')
  .map((o) => o.trim())
  .filter(Boolean);

if (env.NODE_ENV === 'production') {
  if (corsOrigins.includes('*')) {
    throw new Error('CORS_ORIGINS must list explicit origins in production, not "*"');
  }
  if (!env.DB_SSL) {
    throw new Error('DB_SSL must be true in production');
  }
  if (env.PAYMENT_PROVIDER !== 'mpesa' || env.MPESA_ENV !== 'production') {
    throw new Error('Production must use PAYMENT_PROVIDER=mpesa with MPESA_ENV=production');
  }
  if (env.VOICE_PROVIDER === 'simulated') {
    throw new Error('Production must use VOICE_PROVIDER=africastalking (or none for chat only), not simulated');
  }
  if (env.CARD_PROVIDER === 'simulated') {
    throw new Error('Production must use CARD_PROVIDER=flutterwave (or none to switch cards off), not simulated');
  }
  if (env.CARD_PROVIDER === 'flutterwave' && /^FLWSECK_TEST/.test(env.FLUTTERWAVE_SECRET_KEY || '')) {
    throw new Error('Production must use a live Flutterwave secret key, not a test key (FLWSECK_TEST-...)');
  }
  if (env.STORAGE_DRIVER === 'local') {
    throw new Error('Production must use object storage (STORAGE_DRIVER=s3), not the local disk');
  }
  if (env.EMAIL_PROVIDER !== 'smtp' || env.SMS_PROVIDER !== 'africastalking') {
    throw new Error('Production must use EMAIL_PROVIDER=smtp and SMS_PROVIDER=africastalking');
  }
}
if (env.STORAGE_DRIVER === 's3') {
  const missing = ['S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'S3_PUBLIC_BUCKET', 'S3_PRIVATE_BUCKET'].filter(
    (k) => !env[k],
  );
  if (missing.length) throw new Error(`STORAGE_DRIVER=s3 needs: ${missing.join(', ')}`);
  if (env.S3_PUBLIC_BUCKET === env.S3_PRIVATE_BUCKET) {
    throw new Error('S3_PUBLIC_BUCKET and S3_PRIVATE_BUCKET must be different buckets (ID documents are never public)');
  }
}
if (env.NODE_ENV === 'production' && !/^https:\/\//.test(env.PUBLIC_MEDIA_BASE_URL)) {
  throw new Error('PUBLIC_MEDIA_BASE_URL must be the https:// address of the public media bucket or CDN in production');
}
if (env.DB_SSL_CA && !fs.existsSync(env.DB_SSL_CA)) {
  throw new Error(`DB_SSL_CA file not found: ${env.DB_SSL_CA}`);
}
if (env.EMAIL_PROVIDER === 'smtp' && !env.EMAIL_HOST) {
  throw new Error('EMAIL_HOST is required when EMAIL_PROVIDER=smtp');
}
if (env.SMS_PROVIDER === 'africastalking' && (!env.AT_USERNAME || !env.AT_API_KEY)) {
  throw new Error('AT_USERNAME and AT_API_KEY are required when SMS_PROVIDER=africastalking');
}
if (env.PAYMENT_PROVIDER === 'mpesa') {
  const missing = [
    'MPESA_CONSUMER_KEY',
    'MPESA_CONSUMER_SECRET',
    'MPESA_SHORTCODE',
    'MPESA_PASSKEY',
    'MPESA_CALLBACK_TOKEN',
  ].filter((k) => !env[k]);
  if (missing.length) throw new Error(`PAYMENT_PROVIDER=mpesa needs: ${missing.join(', ')}`);
  if (!/^https:\/\//.test(env.PUBLIC_API_BASE_URL)) {
    throw new Error(
      'PUBLIC_API_BASE_URL must be a public https:// address for M-Pesa callbacks (e.g. an ngrok URL in development)',
    );
  }
}
if (env.CARD_PROVIDER === 'flutterwave') {
  const missing = ['FLUTTERWAVE_SECRET_KEY', 'FLUTTERWAVE_SECRET_HASH'].filter((k) => !env[k]);
  if (missing.length) throw new Error(`CARD_PROVIDER=flutterwave needs: ${missing.join(', ')}`);
  if (!/^https:\/\//.test(env.PUBLIC_API_BASE_URL)) {
    throw new Error(
      'PUBLIC_API_BASE_URL must be a public https:// address for the card payment return page and webhook',
    );
  }
}
if (env.VOICE_PROVIDER === 'africastalking') {
  const missing = ['AT_USERNAME', 'AT_API_KEY', 'AT_VOICE_NUMBER', 'VOICE_CALLBACK_TOKEN'].filter((k) => !env[k]);
  if (missing.length) throw new Error(`VOICE_PROVIDER=africastalking needs: ${missing.join(', ')}`);
  if (!/^https:\/\//.test(env.PUBLIC_API_BASE_URL)) {
    throw new Error('PUBLIC_API_BASE_URL must be a public https:// address for the voice callback');
  }
}
if (env.JWT_ACCESS_SECRET === env.OTP_HMAC_SECRET) {
  throw new Error('JWT_ACCESS_SECRET and OTP_HMAC_SECRET must be different');
}

const config = Object.freeze({
  env: env.NODE_ENV,
  isProduction: env.NODE_ENV === 'production',
  isDevelopment: env.NODE_ENV === 'development',
  isTest: env.NODE_ENV === 'test',
  port: env.PORT,
  apiPrefix: '/api/v1',
  logLevel: env.LOG_LEVEL,
  logFile: env.LOG_FILE,
  trustProxy: env.TRUST_PROXY,
  corsOrigins,
  db: Object.freeze({
    url: env.DATABASE_URL,
    poolMax: env.DB_POOL_MAX,
    idleTimeoutMs: env.DB_IDLE_TIMEOUT_MS,
    connectionTimeoutMs: env.DB_CONNECTION_TIMEOUT_MS,
    statementTimeoutMs: env.DB_STATEMENT_TIMEOUT_MS,
    ssl: env.DB_SSL,
    // TLS for every database connection (API, warehouse, migrations, seeds): the server's
    // certificate is always verified; DB_SSL_CA adds a provider's own CA.
    sslOptions: env.DB_SSL
      ? { rejectUnauthorized: true, ...(env.DB_SSL_CA ? { ca: fs.readFileSync(env.DB_SSL_CA, 'utf8') } : {}) }
      : false,
  }),
  jobsEnabled: env.JOBS_ENABLED,
  realtime: Object.freeze({ redisUrl: env.REDIS_URL || null }),
  push: Object.freeze({ provider: env.PUSH_PROVIDER, serviceAccountPath: env.FIREBASE_SERVICE_ACCOUNT_PATH || null }),
  google: Object.freeze({
    clientIds: Object.freeze(
      env.GOOGLE_CLIENT_IDS.split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  }),
  warehouse: Object.freeze({
    url: env.WAREHOUSE_DATABASE_URL || null,
    poolMax: env.WAREHOUSE_POOL_MAX,
    etlIntervalMinutes: env.WAREHOUSE_ETL_INTERVAL_MINUTES,
  }),
  rateLimit: Object.freeze({
    windowMs: env.RATE_LIMIT_WINDOW_MS,
    max: env.RATE_LIMIT_MAX,
  }),
  auth: Object.freeze({
    accessSecret: env.JWT_ACCESS_SECRET,
    accessTtlSeconds: env.JWT_ACCESS_TTL_SECONDS,
    refreshTtlDays: env.REFRESH_TOKEN_TTL_DAYS,
    otpSecret: env.OTP_HMAC_SECRET,
    issuer: 'africart-api',
  }),
  mediaBaseUrl: env.PUBLIC_MEDIA_BASE_URL,
  storage: Object.freeze({
    driver: env.STORAGE_DRIVER,
    localRoot: path.resolve(__dirname, '..', '..', env.UPLOADS_DIR),
    s3: Object.freeze({
      endpoint: env.S3_ENDPOINT || undefined,
      region: env.S3_REGION,
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
      publicBucket: env.S3_PUBLIC_BUCKET,
      privateBucket: env.S3_PRIVATE_BUCKET,
      forcePathStyle: env.S3_FORCE_PATH_STYLE,
    }),
  }),
  encryptionKey: Buffer.from(env.DATA_ENCRYPTION_KEY, 'hex'),
  email: Object.freeze({
    provider: env.EMAIL_PROVIDER,
    host: env.EMAIL_HOST,
    port: env.EMAIL_PORT,
    secure: env.EMAIL_SECURE,
    user: env.EMAIL_USER,
    // EMAIL_PASS is accepted too; Gmail shows app passwords in groups ("abcd efgh ..."): spaces are removed.
    password: (env.EMAIL_PASSWORD ?? env.EMAIL_PASS)?.replace(/\s+/g, ''),
    from: env.EMAIL_FROM,
  }),
  payments: Object.freeze({
    provider: env.PAYMENT_PROVIDER,
    publicApiBaseUrl: env.PUBLIC_API_BASE_URL.replace(/\/$/, ''),
    callbackToken: env.MPESA_CALLBACK_TOKEN,
    callbackIps: env.MPESA_CALLBACK_IPS.split(',')
      .map((ip) => ip.trim())
      .filter(Boolean),
    cards: Object.freeze({
      provider: env.CARD_PROVIDER,
      enabled: env.CARD_PROVIDER !== 'none',
      customerAppUrl: env.CUSTOMER_APP_URL.replace(/\/$/, ''),
      flutterwave: Object.freeze({
        baseUrl: env.FLUTTERWAVE_BASE_URL.replace(/\/$/, ''),
        secretKey: env.FLUTTERWAVE_SECRET_KEY,
        secretHash: env.FLUTTERWAVE_SECRET_HASH,
      }),
    }),
    mpesa: Object.freeze({
      env: env.MPESA_ENV,
      baseUrl: env.MPESA_ENV === 'production' ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke',
      consumerKey: env.MPESA_CONSUMER_KEY,
      consumerSecret: env.MPESA_CONSUMER_SECRET,
      shortcode: env.MPESA_SHORTCODE,
      passkey: env.MPESA_PASSKEY,
      transactionType: env.MPESA_TRANSACTION_TYPE,
      partyB: env.MPESA_PARTY_B || env.MPESA_SHORTCODE,
      b2cShortcode: env.MPESA_B2C_SHORTCODE,
      b2cInitiatorName: env.MPESA_B2C_INITIATOR_NAME,
      b2cSecurityCredential: env.MPESA_B2C_SECURITY_CREDENTIAL,
    }),
  }),
  voice: Object.freeze({
    provider: env.VOICE_PROVIDER,
    enabled: env.VOICE_PROVIDER !== 'none',
    username: env.AT_USERNAME,
    apiKey: env.AT_API_KEY,
    virtualNumber: env.AT_VOICE_NUMBER,
    callbackToken: env.VOICE_CALLBACK_TOKEN,
  }),
  sms: Object.freeze({
    provider: env.SMS_PROVIDER,
    username: env.AT_USERNAME,
    apiKey: env.AT_API_KEY,
    senderId: env.AT_SENDER_ID,
  }),
});

module.exports = config;
