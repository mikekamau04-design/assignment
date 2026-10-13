import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ApiError } from '../api/client';
import { Button, ErrorBox, Field } from './ui';

export function Modal({ title, onClose, children, footer }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId(); // unique, so stacked dialogs (e.g. a password check) keep their own names
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);
  return (
    <dialog ref={ref} className="modal" onCancel={(e) => (e.preventDefault(), onClose())} aria-labelledby={titleId}>
      <header className="modal__header">
        <h2 id={titleId}>{title}</h2>
        <button className="icon-btn" onClick={onClose} aria-label="Close">
          ✕
        </button>
      </header>
      <div className="modal__body">{children}</div>
      {footer && <footer className="modal__footer">{footer}</footer>}
    </dialog>
  );
}

/**
 * Confirms an admin action. Most actions require a reason, which goes into the
 * audit log (Section 27) - so the dialog will not submit without one.
 */
export function ActionDialog({
  title,
  description,
  confirmText,
  danger,
  reason = 'required',
  reasonLabel = 'Reason (saved in the audit log)',
  extra,
  onConfirm,
  onClose,
}: {
  title: string;
  description?: ReactNode;
  confirmText: string;
  danger?: boolean;
  reason?: 'required' | 'optional' | 'none';
  reasonLabel?: string;
  extra?: ReactNode;
  onConfirm: (reason: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const tooShort = reason === 'required' && text.trim().length < 5;

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await onConfirm(text.trim());
      onClose();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  const fieldError = error instanceof ApiError ? (error.fieldErrors.reason ?? error.fieldErrors.note) : undefined;
  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant={danger ? 'danger' : 'primary'} busy={busy} disabled={tooShort} onClick={submit}>
            {confirmText}
          </Button>
        </>
      }
    >
      {description && (typeof description === 'string' ? <p>{description}</p> : <div>{description}</div>)}
      {extra}
      {reason !== 'none' && (
        <Field label={reason === 'optional' ? `${reasonLabel} (optional)` : reasonLabel} error={fieldError} hint={reason === 'required' ? 'At least 5 characters.' : undefined}>
          {(id) => <textarea id={id} rows={3} value={text} maxLength={500} onChange={(e) => setText(e.target.value)} autoFocus />}
        </Field>
      )}
      {error && !fieldError ? <ErrorBox error={error} /> : null}
    </Modal>
  );
}
