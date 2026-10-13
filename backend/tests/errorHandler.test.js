'use strict';

const { z } = require('zod');
const AppError = require('../src/utils/AppError');
const { normalizeError } = require('../src/middleware/errorHandler');

describe('AppError', () => {
  it('uses the catalogue status and default message', () => {
    const err = new AppError('FORBIDDEN');
    expect(err.statusCode).toBe(403);
    expect(err.errorCode).toBe('FORBIDDEN');
    expect(err.message).toMatch(/permission/);
  });

  it('falls back to INTERNAL_ERROR for an unknown code', () => {
    const err = new AppError('NOT_A_REAL_CODE');
    expect(err.statusCode).toBe(500);
    expect(err.errorCode).toBe('INTERNAL_ERROR');
  });
});

describe('normalizeError', () => {
  it('hides PostgreSQL unique-violation details behind CONFLICT', () => {
    const pgError = Object.assign(new Error('duplicate key value violates unique constraint "shops_name_key"'), {
      code: '23505',
      constraint: 'shops_name_key',
    });
    const result = normalizeError(pgError);

    expect(result.statusCode).toBe(409);
    expect(result.errorCode).toBe('CONFLICT');
    expect(result.message).not.toContain('shops_name_key');
  });

  it('maps Zod errors to VALIDATION_ERROR with field details', () => {
    const parsed = z.object({ email: z.email() }).safeParse({ email: 'nope' });
    const result = normalizeError(parsed.error);

    expect(result.statusCode).toBe(422);
    expect(result.details).toEqual([expect.objectContaining({ field: 'email' })]);
  });

  it('never exposes the message of an unexpected error', () => {
    const result = normalizeError(new Error('Cannot read properties of undefined (reading "secret")'));

    expect(result.statusCode).toBe(500);
    expect(result.errorCode).toBe('INTERNAL_ERROR');
    expect(result.message).not.toMatch(/secret/);
  });
});
