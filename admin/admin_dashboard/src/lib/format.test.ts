import { describe, expect, it } from 'vitest';
import { count, date, dateTime, fromLocalInput, label, money, moneyShort, percentFromBps, toLocalInput } from './format';

describe('formatting', () => {
  it('shows money from cents, with decimals only when there are some', () => {
    expect(money(450_000)).toMatch(/^KES\s4,500$/);
    expect(money(4_550)).toMatch(/^KES\s45\.50$/);
    expect(money(0)).toMatch(/^KES\s0$/);
    expect(money(null)).toBe('—');
    expect(moneyShort(1_250_000)).toBe('KES 12.5K');
    expect(moneyShort(320_000_000)).toBe('KES 3.2M');
  });

  it('turns codes into words and basis points into percent', () => {
    expect(label('PAYMENT_CONFIRMED')).toBe('Payment confirmed');
    expect(label('security.block_ip')).toBe('Security block ip');
    expect(label(undefined)).toBe('—');
    expect(percentFromBps(1000)).toBe('10%');
    expect(percentFromBps(1250)).toBe('12.50%');
    expect(count(1234567)).toBe('1,234,567');
  });

  it('shows dates in Nairobi time, whatever the computer’s time zone', () => {
    // 21:30 UTC is 00:30 the next day in Nairobi.
    expect(dateTime('2026-10-04T21:30:00Z')).toMatch(/05 Oct 2026.*00:30/);
    expect(date('2026-10-04T21:30:00Z')).toMatch(/05 Oct 2026/);
    expect(dateTime(null)).toBe('—');
  });

  it('round-trips date-time inputs through Nairobi time', () => {
    expect(toLocalInput('2026-10-04T21:30:00.000Z')).toBe('2026-10-05T00:30');
    expect(fromLocalInput('2026-10-05T00:30')).toBe('2026-10-04T21:30:00.000Z');
    expect(fromLocalInput('')).toBe('');
  });
});
