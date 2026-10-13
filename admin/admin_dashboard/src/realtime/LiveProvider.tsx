/**
 * The dashboard's live connection (Socket.IO). It authenticates with the same
 * in-memory access token as API calls, refreshes it when it expires, and turns
 * server events into fresh data: lists and the dashboard update themselves
 * instead of waiting for their next poll.
 */

import { useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { io, type Socket } from 'socket.io-client';
import { getAccessToken, refreshSession } from '../api/client';
import { useAuth } from '../auth/AuthContext';

export interface LiveNotification {
  id: string;
  type: string;
  title: string;
  body: string;
  data: Record<string, unknown>;
  createdAt: string;
}

interface LiveState {
  socket: Socket | null;
  connected: boolean;
  toasts: LiveNotification[];
  dismiss: (id: string) => void;
}

const LiveContext = createContext<LiveState>({ socket: null, connected: false, toasts: [], dismiss: () => {} });

const REALTIME_URL = import.meta.env.VITE_REALTIME_URL || undefined;

export function LiveProvider({ children }: { children: ReactNode }) {
  const { status } = useAuth();
  const qc = useQueryClient();
  const [socket, setSocket] = useState<Socket | null>(null);
  const [connected, setConnected] = useState(false);
  const [toasts, setToasts] = useState<LiveNotification[]>([]);
  const pending = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (status !== 'signed-in') return undefined;
    const s = io(REALTIME_URL, {
      path: '/socket.io',
      transports: ['websocket'],
      // Called on every (re)connect, so a refreshed token is always used.
      auth: (cb) => cb({ token: getAccessToken() }),
      reconnectionDelayMax: 15_000,
    });
    // Many changes in a burst cause one refresh of the affected lists.
    const refreshSoon = () => {
      window.clearTimeout(pending.current);
      pending.current = window.setTimeout(() => {
        for (const key of ['orders', 'order', 'deliveries', 'delivery', 'dashboard', 'payments', 'refunds', 'withdrawals']) {
          void qc.invalidateQueries({ queryKey: [key] });
        }
      }, 800);
    };
    s.on('connect', () => setConnected(true));
    s.on('disconnect', () => setConnected(false));
    s.on('connect_error', async (err) => {
      if (err.message === 'TOKEN_EXPIRED' && (await refreshSession()) === 'ok') s.connect();
    });
    s.on('notification:new', (n: LiveNotification) => {
      void qc.invalidateQueries({ queryKey: ['notifications'] });
      setToasts((t) => [n, ...t].slice(0, 3));
      window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== n.id)), 8000);
      refreshSoon();
    });
    s.on('ops:order', refreshSoon);
    s.on('session:ended', () => s.disconnect());
    setSocket(s);
    return () => {
      window.clearTimeout(pending.current);
      s.disconnect();
      setSocket(null);
      setConnected(false);
    };
  }, [status, qc]);

  return (
    <LiveContext.Provider value={{ socket, connected, toasts, dismiss: (id) => setToasts((t) => t.filter((x) => x.id !== id)) }}>
      {children}
    </LiveContext.Provider>
  );
}

export const useLive = () => useContext(LiveContext);

/**
 * Watches one order while the component is shown. Calls `onEvent` for each live
 * event about it (status changes, rider position).
 */
export function useOrderLive(orderId: string | undefined, onEvent: (event: string, payload: Record<string, unknown>) => void) {
  const { socket, connected } = useLive();
  const handler = useRef(onEvent);
  handler.current = onEvent;
  useEffect(() => {
    if (!socket || !connected || !orderId) return undefined;
    socket.emit('subscribe', { orderId });
    const status = (p: Record<string, unknown>) => p.orderId === orderId && handler.current('order:status', p);
    const location = (p: Record<string, unknown>) => p.orderId === orderId && handler.current('rider:location', p);
    socket.on('order:status', status);
    socket.on('rider:location', location);
    return () => {
      socket.emit('unsubscribe', { orderId });
      socket.off('order:status', status);
      socket.off('rider:location', location);
    };
  }, [socket, connected, orderId]);
}
