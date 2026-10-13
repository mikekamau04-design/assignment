'use strict';

/**
 * Runs before each test file. Loads backend/.env.test if present, then fills in
 * safe defaults so unit tests run on a fresh clone. Tests that need a real
 * database (from Phase 2) use the separate africart_test database, never the
 * development one.
 */
const path = require('node:path');
const dotenv = require('dotenv');

process.env.NODE_ENV = 'test';
dotenv.config({ path: path.resolve(__dirname, '..', '.env.test'), quiet: true });

process.env.LOG_LEVEL ??= 'silent';
process.env.DATABASE_URL ??= 'postgres://africart_test:africart_test@localhost:5432/africart_test';
process.env.CORS_ORIGINS ??= 'http://localhost:5173';
// Test-only secrets (never used outside automated tests).
process.env.JWT_ACCESS_SECRET ??= 'test-access-secret-0123456789abcdefghijklmnopqrstuvwxyz';
process.env.OTP_HMAC_SECRET ??= 'test-otp-secret-0123456789abcdefghijklmnopqrstuvwxyz';
process.env.DATA_ENCRYPTION_KEY ??= '0'.repeat(64);
process.env.EMAIL_PROVIDER ??= 'memory';
process.env.SMS_PROVIDER ??= 'memory';
process.env.PAYMENT_PROVIDER ??= 'simulated';
process.env.PUSH_PROVIDER ??= 'memory';
process.env.REDIS_URL = '';
// Lets a test act as a client at any address (X-Forwarded-For), e.g. for Security Center tests.
process.env.TRUST_PROXY ??= '1';
process.env.MPESA_CALLBACK_TOKEN ??= 'test-callback-token-0123456789abcdefghijklmnop';
// Sign in with Google: tests sign their own tokens for this client ID (tests/google.test.js).
process.env.GOOGLE_CLIENT_IDS ??= 'africart-test.apps.googleusercontent.com';
// Uploaded test files go to a throwaway folder, never backend/uploads.
process.env.UPLOADS_DIR ??= require('node:path').join(require('node:os').tmpdir(), 'africart-test-uploads');
