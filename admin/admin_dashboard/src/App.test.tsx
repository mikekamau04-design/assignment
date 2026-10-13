import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import App from './App';
import { fail, fakeApi, ok } from './test/fakeApi';
import { adminUser, renderApp, signedIn } from './test/render';

describe('signing in', () => {
  it('shows the sign-in page when there is no session, and signs in to the ADMIN app', async () => {
    const user = userEvent.setup();
    const me = adminUser(['status.view']);
    const fake = fakeApi({
      'POST /auth/refresh': () => fail(401, 'REFRESH_TOKEN_INVALID'),
      'POST /auth/login': () => ok({ tokens: { accessToken: 'access-1' } }),
      'GET /auth/me': () => ok(me),
      'GET /health/ready': () => ok({ status: 'ok', checks: {} }),
      'GET /health': () => ok({ status: 'ok' }),
    });
    renderApp(<App />);
    await user.type(await screen.findByLabelText(/email or phone/i), 'achieng@africart.test');
    await user.type(screen.getByLabelText(/password/i), 'Safari2026pass');
    await user.click(screen.getByRole('button', { name: /sign in/i }));
    expect(await screen.findByText('Achieng Otieno')).toBeInTheDocument();
    expect(fake.callsTo('POST', '/auth/login')[0].body).toMatchObject({ app: 'ADMIN', identifier: 'achieng@africart.test' });
  });
});

describe('permissions in the dashboard', () => {
  it('shows only the sections the admin’s role allows', async () => {
    fakeApi({ ...signedIn(adminUser(['orders.view', 'security.view'])), 'GET /orders': () => ok([]) });
    renderApp(<App />, { route: '/status' });
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(within(nav).getByText('Orders')).toBeInTheDocument();
    expect(within(nav).getByText('Security Center')).toBeInTheDocument();
    expect(within(nav).queryByText('Payments & finance')).toBeNull();
    expect(within(nav).queryByText('Admin management')).toBeNull();
  });

  it('explains a page the role does not include instead of failing', async () => {
    fakeApi(signedIn(adminUser(['orders.view'])));
    renderApp(<App />, { route: '/security' });
    expect(await screen.findByText(/does not include this section \(security\.view\)/)).toBeInTheDocument();
  });
});
