import { useState, type FormEvent } from 'react';
import { ApiError, request } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { BrandMark } from '../components/BrandMark';
import { ThemeSwitch } from '../components/ThemeSwitch';
import { Button } from '../components/ui';

type Mode = 'sign-in' | 'request-code' | 'set-password';

export function LoginPage() {
  const { signIn } = useAuth();
  const [mode, setMode] = useState<Mode>('sign-in');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const message = (err: unknown) =>
    err instanceof ApiError && err.errorCode === 'APP_ACCESS_DENIED'
      ? 'This account is not an AfriCart administrator.'
      : err instanceof ApiError && Object.values(err.fieldErrors)[0]
        ? Object.values(err.fieldErrors)[0]
        : err instanceof Error
          ? err.message
          : 'Something went wrong.';

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === 'sign-in') {
        await signIn(identifier.trim(), password);
      } else if (mode === 'request-code') {
        await request('POST', '/auth/password/forgot', {
          body: { email: identifier.trim() },
        });
        setInfo('If that email has an account, a 6-digit code is on its way. It is valid for a few minutes.');
        setMode('set-password');
      } else {
        await request('POST', '/auth/password/reset', {
          body: {
            email: identifier.trim(),
            code: code.trim(),
            newPassword: password,
          },
        });
        setInfo('Password saved. Sign in with your new password.');
        setPassword('');
        setCode('');
        setMode('sign-in');
      }
    } catch (err) {
      setError(message(err));
      if (mode === 'sign-in') setPassword('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login">
      <section className="login__hero" aria-label="About AfriCart Admin">
        <div className="brand">
          <BrandMark />
          <span className="brand__name">AfriCart</span>
          <span className="brand__tag">Admin</span>
        </div>
        <div>
          <h2>Kenya’s marketplace, run with care.</h2>
          <p>Shops, riders and customers across the country: approvals, orders, payments and security, in one place.</p>
        </div>
        <ul className="login__facts">
          <li>47 counties</li>
          <li>Shops within 50 km</li>
          <li>M-Pesa payments</li>
          <li>Every action audited</li>
        </ul>
      </section>
      <div className="login__side">
        <div className="login__theme">
          <ThemeSwitch />
        </div>
        <form className="login__card" onSubmit={submit}>
          <h1>{mode === 'sign-in' ? 'Sign in' : 'Set your password'}</h1>
          {info && <div className="alert alert--good">{info}</div>}
          <div className="field">
            <label htmlFor="identifier">{mode === 'sign-in' ? 'Email or phone' : 'Email'}</label>
            <input
              id="identifier"
              type={mode === 'sign-in' ? 'text' : 'email'}
              autoComplete="username"
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              required
              autoFocus
            />
          </div>
          {mode === 'set-password' && (
            <div className="field">
              <label htmlFor="code">6-digit code from the email</label>
              <input
                id="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="\d{6}"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                required
              />
            </div>
          )}
          {mode !== 'request-code' && (
            <div className="field">
              <label htmlFor="password">{mode === 'sign-in' ? 'Password' : 'New password'}</label>
              <input
                id="password"
                type="password"
                autoComplete={mode === 'sign-in' ? 'current-password' : 'new-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={mode === 'sign-in' ? undefined : 8}
              />
              {mode === 'set-password' && <small className="muted">At least 8 characters, with letters and numbers.</small>}
            </div>
          )}
          {error && (
            <div className="alert alert--bad" role="alert">
              {error}
            </div>
          )}
          <Button variant="primary" type="submit" busy={busy} className="btn--block">
            {mode === 'sign-in' ? 'Sign in' : mode === 'request-code' ? 'Email me a code' : 'Save password'}
          </Button>
          <p className="small center">
            {mode === 'sign-in' ? (
              <button type="button" className="link" onClick={() => (setMode('request-code'), setError(null), setInfo(null))}>
                Forgot, or setting your password for the first time?
              </button>
            ) : (
              <button type="button" className="link" onClick={() => (setMode('sign-in'), setError(null))}>
                ← Back to sign in
              </button>
            )}
          </p>
          <p className="muted small">For AfriCart staff only. Every action is recorded in the audit log.</p>
        </form>
      </div>
    </div>
  );
}
