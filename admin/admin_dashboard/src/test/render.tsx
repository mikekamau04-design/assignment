import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { AuthProvider, type AdminUser } from '../auth/AuthContext';
import { ok } from './fakeApi';

export const adminUser = (permissions: string[], roles = ['ADMIN']): AdminUser => ({
  id: '01a00000-0000-7000-8000-000000000001',
  fullName: 'Achieng Otieno',
  email: 'achieng@africart.test',
  roles,
  permissions,
});

/** Fake routes that restore a signed-in session for `user` on page load. */
export const signedIn = (user: AdminUser) => ({
  'POST /auth/refresh': () => ok({ tokens: { accessToken: 'access-1' } }),
  'GET /auth/me': () => ok(user),
});

/** Renders with the same providers as main.tsx (no live connection). */
export function renderApp(ui: ReactNode, { route = '/' } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[route]}>
        <AuthProvider>{ui}</AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
