import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { api } from '../api/client';
import { dateTime } from '../lib/format';
import { useLive, type LiveNotification } from '../realtime/LiveProvider';

interface Inbox {
  items: (LiveNotification & { readAt: string | null })[];
  unread: number;
}

/** Where a notification leads in the dashboard, from the ids it carries. */
function linkFor(n: LiveNotification): string | null {
  const d = n.data ?? {};
  if (d.orderId) return `/orders/${d.orderId}`;
  if (d.deliveryId) return `/deliveries/${d.deliveryId}`;
  if (d.withdrawalId) return '/finance?tab=withdrawals&status=REQUESTED';
  if (d.refundId) return '/finance?tab=refunds';
  if (d.reviewId || n.type === 'REVIEW_FLAGGED') return '/ratings?status=FLAGGED';
  if (n.type === 'VENDOR_REGISTERED' || n.type === 'VENDOR_RESUBMITTED') return '/vendors?status=PENDING_APPROVAL';
  if (n.type === 'RIDER_REGISTERED' || n.type === 'RIDER_RESUBMITTED') return '/riders?status=PENDING_VERIFICATION';
  if (n.type === 'SHOP_LOCATION_CHANGE_REQUESTED') return '/vendors/relocations';
  return null;
}

export function NotificationBell() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { connected } = useLive();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const q = useQuery({ queryKey: ['notifications'], queryFn: () => api.get<Inbox>('/notifications', { limit: 15 }), refetchInterval: connected ? false : 60_000 });

  useEffect(() => {
    const close = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  const go = async (n: Inbox['items'][number]) => {
    if (!n.readAt) await api.post('/notifications/read', { ids: [n.id] });
    void qc.invalidateQueries({ queryKey: ['notifications'] });
    setOpen(false);
    const to = linkFor(n);
    if (to) navigate(to);
  };
  const unread = q.data?.unread ?? 0;

  return (
    <div className="bell" ref={box}>
      <button className="icon-btn bell__btn" aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span aria-hidden="true">🔔</span>
        {unread > 0 && <span className="bell__count">{unread > 99 ? '99+' : unread}</span>}
      </button>
      <span className={`live-dot ${connected ? 'live-dot--on' : ''}`} title={connected ? 'Live updates on' : 'Live updates reconnecting…'} />
      {open && (
        <div className="bell__panel" role="dialog" aria-label="Notifications">
          <div className="bell__head">
            <strong>Notifications</strong>
            {unread > 0 && (
              <button className="link" onClick={() => api.post('/notifications/read-all').then(() => qc.invalidateQueries({ queryKey: ['notifications'] }))}>
                Mark all read
              </button>
            )}
          </div>
          {!q.data?.items.length ? (
            <p className="muted small bell__empty">Nothing yet.</p>
          ) : (
            <ul className="bell__list">
              {q.data.items.map((n) => (
                <li key={n.id}>
                  <button className={n.readAt ? 'bell__item' : 'bell__item bell__item--unread'} onClick={() => void go(n)}>
                    <span className="bell__title">{n.title}</span>
                    <span className="bell__body">{n.body}</span>
                    <span className="muted small">{dateTime(n.createdAt)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

/** Brief pop-ups for notifications that arrive while the dashboard is open. */
export function LiveToasts() {
  const { toasts, dismiss } = useLive();
  const navigate = useNavigate();
  if (!toasts.length) return null;
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((n) => (
        <div key={n.id} className="toast">
          <button
            className="toast__main"
            onClick={() => {
              dismiss(n.id);
              const to = linkFor(n);
              if (to) navigate(to);
            }}
          >
            <strong>{n.title}</strong>
            <span>{n.body}</span>
          </button>
          <button className="icon-btn icon-btn--small" aria-label="Dismiss" onClick={() => dismiss(n.id)}>
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}
