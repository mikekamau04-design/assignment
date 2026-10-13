import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, setReauthHandler } from '../api/client';
import { Modal } from './Modal';
import { Button, ErrorBox, Field } from './ui';

/**
 * Asks for the password again when the server needs a recent check (money
 * corrections, pricing changes). The request that needed it is retried after.
 */
export function ReauthHost() {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);

  useEffect(() => {
    setReauthHandler(
      () =>
        new Promise<boolean>((resolve) => {
          resolver.current = resolve;
          setPassword('');
          setError(null);
          setOpen(true);
        }),
    );
    return () => setReauthHandler(null);
  }, []);

  const finish = (ok: boolean) => {
    setOpen(false);
    resolver.current?.(ok);
    resolver.current = null;
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post('/auth/reauthenticate', { password });
      finish(true);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  if (!open) return null;
  return (
    <Modal
      title="Confirm it’s you"
      onClose={() => finish(false)}
      footer={
        <>
          <Button variant="ghost" onClick={() => finish(false)}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="reauth-form" busy={busy} disabled={!password}>
            Confirm
          </Button>
        </>
      }
    >
      <form id="reauth-form" onSubmit={submit}>
        <p>Changes to money need your password again. It stays confirmed for a few minutes.</p>
        <Field label="Your password">
          {(id) => <input id={id} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />}
        </Field>
        {error ? <ErrorBox error={error} /> : null}
      </form>
    </Modal>
  );
}
