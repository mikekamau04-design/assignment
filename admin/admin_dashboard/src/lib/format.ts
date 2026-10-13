/** Formatting shared by every page. Money arrives from the API as integer cents. */

const kes = new Intl.NumberFormat('en-KE', { style: 'currency', currency: 'KES', currencyDisplay: 'code', maximumFractionDigits: 2 });
const kesWhole = new Intl.NumberFormat('en-KE', { style: 'currency', currency: 'KES', currencyDisplay: 'code', maximumFractionDigits: 0 });
const num = new Intl.NumberFormat('en-KE');

export const money = (cents: number | null | undefined) =>
  cents === null || cents === undefined ? '—' : (cents % 100 === 0 ? kesWhole : kes).format(cents / 100);

/** Short form for chart axes: KES 12.5K, KES 1.2M. */
export function moneyShort(cents: number) {
  const v = cents / 100;
  if (Math.abs(v) >= 1_000_000) return `KES ${(v / 1_000_000).toFixed(1)}M`;
  if (Math.abs(v) >= 1_000) return `KES ${(v / 1_000).toFixed(1)}K`;
  return `KES ${num.format(v)}`;
}

/** Kenyan shillings as "KSh 1,234" (finance screens). */
export const ksh = (cents: number | null | undefined) =>
  cents === null || cents === undefined
    ? '—'
    : `${cents < 0 ? '−' : ''}KSh ${(Math.abs(cents) / 100).toLocaleString('en-KE', { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

/** Basis points as a percentage: 870 -> "8.7%". */
export const pct = (bps: number | null | undefined) =>
  bps === null || bps === undefined ? '—' : `${(bps / 100).toLocaleString('en-KE', { maximumFractionDigits: 2 })}%`;

export const count = (n: number | null | undefined) => (n === null || n === undefined ? '—' : num.format(n));

const dateTimeFmt = new Intl.DateTimeFormat('en-KE', {
  timeZone: 'Africa/Nairobi',
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});
const dateFmt = new Intl.DateTimeFormat('en-KE', { timeZone: 'Africa/Nairobi', day: '2-digit', month: 'short', year: 'numeric' });

export const dateTime = (iso: string | null | undefined) => (iso ? dateTimeFmt.format(new Date(iso)) : '—');
export const date = (iso: string | null | undefined) => (iso ? dateFmt.format(new Date(iso)) : '—');

/** 'PAYMENT_CONFIRMED' -> 'Payment confirmed' */
export function label(code: string | null | undefined) {
  if (!code) return '—';
  const s = code.replace(/[_.-]+/g, ' ').toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export const percentFromBps = (bps: number | null | undefined) =>
  bps === null || bps === undefined ? '—' : `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 2)}%`;

/** A value for an <input type="datetime-local"> in Nairobi time, and back. */
export function toLocalInput(iso: string | null | undefined) {
  if (!iso) return '';
  const d = new Date(new Date(iso).getTime() + 3 * 3_600_000); // EAT is UTC+3 all year
  return d.toISOString().slice(0, 16);
}
export function fromLocalInput(value: string) {
  return value ? new Date(`${value}:00+03:00`).toISOString() : '';
}
