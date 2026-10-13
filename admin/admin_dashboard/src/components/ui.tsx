import { useEffect, useId, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { ApiError } from '../api/client';
import { label } from '../lib/format';

// ---------------------------------------------------------------------------------------
// Buttons, badges, cards
// ---------------------------------------------------------------------------------------

type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost';

export function Button({
  variant = 'secondary',
  busy,
  children,
  className = '',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; busy?: boolean }) {
  return (
    <button className={`btn btn--${variant} ${className}`} disabled={busy || rest.disabled} {...rest}>
      {busy ? 'Working…' : children}
    </button>
  );
}

const GOOD = new Set([
  'ACTIVE', 'DELIVERED', 'SUCCESSFUL', 'PAID', 'COMPLETED', 'VISIBLE', 'LIVE', 'APPROVED', 'ONLINE', 'PICKED_UP',
  'READY_FOR_PICKUP', 'OPEN_NOW',
]);
const WARN = new Set([
  'PENDING', 'PENDING_APPROVAL', 'PENDING_VERIFICATION', 'PENDING_PAYMENT', 'PENDING_ASSIGNMENT', 'REQUESTED',
  'INITIATED', 'SCHEDULED', 'FLAGGED', 'PROCESSING', 'OFFERED', 'DRAFT', 'PARTIALLY_REFUNDED', 'ON_DELIVERY',
  'OUT_OF_STOCK', 'LOCKED',
]);
const BAD = new Set([
  'SUSPENDED', 'REJECTED', 'FAILED', 'CANCELLED', 'HIDDEN', 'EXPIRED', 'DISPUTED', 'REFUNDED', 'ARCHIVED',
  'DEACTIVATED', 'INACTIVE',
]);
const TONE_ICON = { good: '✓', warn: '!', bad: '✕', neutral: '•' } as const;

export function toneOf(status: string): keyof typeof TONE_ICON {
  if (GOOD.has(status)) return 'good';
  if (BAD.has(status)) return 'bad';
  if (WARN.has(status)) return 'warn';
  return 'neutral';
}

/** Status pill: colour + icon + words, never colour alone. */
export function StatusBadge({ status, text }: { status: string | null | undefined; text?: string }) {
  if (!status) return <span className="muted">—</span>;
  const tone = toneOf(status);
  return (
    <span className={`badge badge--${tone}`}>
      <span aria-hidden="true">{TONE_ICON[tone]}</span> {text ?? label(status)}
    </span>
  );
}

export function Card({ title, actions, children, className = '' }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`panel ${className}`}>
      {(title || actions) && (
        <header className="panel__header">
          {title && <h2>{title}</h2>}
          {actions && <div className="panel__actions">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  useEffect(() => {
    document.title = `${title} · AfriCart Admin`;
  }, [title]);
  return (
    <div className="page-header">
      <div>
        <h1>{title}</h1>
        {subtitle && <p className="muted">{subtitle}</p>}
      </div>
      {actions && <div className="page-header__actions">{actions}</div>}
    </div>
  );
}

/** Definition list for detail pages. */
export function KeyValues({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="kv">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v ?? '—'}</dd>
        </div>
      ))}
    </dl>
  );
}

// ---------------------------------------------------------------------------------------
// States
// ---------------------------------------------------------------------------------------

export function Loading({ text = 'Loading…' }: { text?: string }) {
  return (
    <div className="state" role="status">
      <span className="spinner" aria-hidden="true" /> {text}
    </div>
  );
}

export function ErrorBox({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  if (!error) return null;
  const e = error instanceof ApiError ? error : null;
  const message = e ? e.message : error instanceof Error ? error.message : 'Something went wrong.';
  const forbidden = e?.status === 403;
  return (
    <div className="alert alert--bad" role="alert">
      <strong>{forbidden ? 'You do not have permission for this.' : 'Something went wrong.'}</strong>
      <span> {message}</span>
      {e?.requestId && <span className="muted"> (Reference: {e.requestId})</span>}
      {onRetry && !forbidden && (
        <Button variant="ghost" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}

export function Empty({ children = 'Nothing here yet.' }: { children?: ReactNode }) {
  return <div className="state muted">{children}</div>;
}

// ---------------------------------------------------------------------------------------
// Form fields
// ---------------------------------------------------------------------------------------

export function Field({ label: text, hint, error, children }: { label: string; hint?: ReactNode; error?: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className={`field ${error ? 'field--error' : ''}`}>
      <label htmlFor={id}>{text}</label>
      {children(id)}
      {hint && !error && <small className="muted">{hint}</small>}
      {error && <small className="field__error">{error}</small>}
    </div>
  );
}

export function Select({
  value,
  onChange,
  options,
  placeholder,
  ariaLabel,
}: {
  value: string;
  onChange: (v: string) => void;
  options: (string | [string, string])[];
  placeholder?: string;
  ariaLabel?: string;
}) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={ariaLabel}>
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {options.map((o) => {
        const [v, t] = Array.isArray(o) ? o : [o, label(o)];
        return (
          <option key={v} value={v}>
            {t}
          </option>
        );
      })}
    </select>
  );
}

/** A search box that waits until typing pauses before searching. */
export function SearchInput({ value, onChange, placeholder = 'Search…' }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  const timer = useRef<number | undefined>(undefined);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current && ref.current.value !== value) ref.current.value = value;
  }, [value]);
  return (
    <input
      ref={ref}
      type="search"
      defaultValue={value}
      placeholder={placeholder}
      aria-label={placeholder}
      onChange={(e) => {
        window.clearTimeout(timer.current);
        const v = e.target.value;
        timer.current = window.setTimeout(() => onChange(v.trim().length >= 2 || v === '' ? v.trim() : value), 350);
      }}
    />
  );
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: [T, string][]; value: T; onChange: (t: T) => void }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map(([k, text]) => (
        <button key={k} role="tab" aria-selected={k === value} className={k === value ? 'tab tab--active' : 'tab'} onClick={() => onChange(k)}>
          {text}
        </button>
      ))}
    </div>
  );
}
