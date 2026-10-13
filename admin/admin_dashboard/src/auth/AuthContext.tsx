import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, onSessionEnd, refreshSession, request, setAccessToken } from '../api/client';

export interface AdminUser {
  id: string;
  fullName: string;
  email: string;
  roles: string[];
  permissions: string[];
}

interface AuthState {
  user: AdminUser | null;
  status: 'loading' | 'signed-in' | 'signed-out';
  signIn: (identifier: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  can: (permission: string) => boolean;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AdminUser | null>(null);
  const [status, setStatus] = useState<AuthState['status']>('loading');

  const loadMe = useCallback(async () => {
    const me = await api.get<AdminUser>('/auth/me');
    setUser(me);
    setStatus('signed-in');
  }, []);

  // On page load: a still-valid cookie restores the session without asking for the password.
  useEffect(() => {
    onSessionEnd(() => {
      setAccessToken(null);
      setUser(null);
      setStatus('signed-out');
    });
    (async () => {
      // A server hiccup is retried a few times before showing the sign-in page.
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const result = await refreshSession();
        if (result === 'ok') {
          try {
            await loadMe();
            return;
          } catch {
            break;
          }
        }
        if (result === 'rejected') break;
        await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      }
      setStatus('signed-out');
    })();
  }, [loadMe]);

  const signIn = useCallback(
    async (identifier: string, password: string) => {
      const { data } = await request<{ tokens: { accessToken: string } }>('POST', '/auth/login', {
        body: { identifier, password, app: 'ADMIN' },
      });
      setAccessToken(data.tokens.accessToken);
      await loadMe();
    },
    [loadMe],
  );

  const signOut = useCallback(async () => {
    try {
      await api.post('/auth/logout');
    } finally {
      setAccessToken(null);
      setUser(null);
      setStatus('signed-out');
    }
  }, []);

  const value = useMemo<AuthState>(
    () => ({
      user,
      status,
      signIn,
      signOut,
      can: (permission) => Boolean(user?.permissions.includes(permission)),
    }),
    [user, status, signIn, signOut],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}
