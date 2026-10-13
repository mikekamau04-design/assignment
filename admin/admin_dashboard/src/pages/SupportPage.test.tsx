import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import App from '../App';
import { fakeApi, ok } from '../test/fakeApi';
import { adminUser, renderApp, signedIn } from '../test/render';

const CONV = {
  id: 'c1',
  app: 'VENDOR',
  topic: 'PAYMENT',
  subject: 'Payout not received',
  status: 'OPEN',
  lastMessage: { from: 'USER', body: 'My M-Pesa payout from Friday has not arrived.' },
  lastMessageAt: '2026-10-10T08:00:00Z',
  unread: 1,
  createdAt: '2026-10-10T08:00:00Z',
  resolvedAt: null,
  user: { id: 'u1', fullName: 'Achieng Otieno', email: 'achieng@example.com', phone: '+254712345678' },
  assignedTo: null,
};
const MESSAGES: { id: string; from: string; agentName: string | null; body: string; createdAt: string }[] = [{ id: 'm1', from: 'USER', agentName: null, body: 'My M-Pesa payout from Friday has not arrived.', createdAt: '2026-10-10T08:00:00Z' }];

describe('Support inbox', () => {
  it('lists conversations, answers one and marks it resolved', async () => {
    const user = userEvent.setup();
    let messages = [...MESSAGES];
    let status = 'OPEN';
    const fake = fakeApi({
      ...signedIn(adminUser(['support.manage'])),
      'GET /admin/support/conversations': () => ok([{ ...CONV, status }], { meta: { page: 1, limit: 50, total: 1, waiting: 1 } }),
      'GET /admin/support/conversations/c1': () => ok({ ...CONV, status, unread: 0, messages }),
      'POST /admin/support/conversations/c1/messages': (c) => {
        const body = (c.body as { body: string }).body;
        messages = [...messages, { id: 'm2', from: 'SUPPORT', agentName: 'Grace', body, createdAt: '2026-10-10T08:05:00Z' }];
        return ok(messages[1], {}, 201);
      },
      'POST /admin/support/conversations/c1/status': (c) => {
        status = (c.body as { status: string }).status;
        return ok({ ...CONV, status, messages });
      },
    });
    renderApp(<App />, { route: '/support' });

    // The first test to load the support page: allow it time on a busy machine.
    expect(await screen.findByText('1 waiting for an answer.', undefined, { timeout: 15_000 })).toBeInTheDocument();
    const list = screen.getByRole('complementary', { name: 'Conversations' });
    expect(within(list).getByText('Seller', { selector: '.support__app' })).toBeInTheDocument();
    await user.click(within(list).getByText('Payout not received'));

    const thread = await screen.findByRole('region', { name: 'Conversation' });
    expect(await within(thread).findByText(/achieng@example.com/)).toBeInTheDocument();
    await user.type(within(thread).getByLabelText('Reply'), 'Sorry! It was sent this morning, code QJK8X2.');
    await user.click(within(thread).getByRole('button', { name: 'Send' }));
    expect(await within(thread).findByText('Sorry! It was sent this morning, code QJK8X2.')).toBeInTheDocument();
    expect(fake.callsTo('POST', '/admin/support/conversations/c1/messages')[0].body).toEqual({ body: 'Sorry! It was sent this morning, code QJK8X2.' });

    await user.click(within(thread).getByRole('button', { name: 'Mark resolved' }));
    expect(await within(thread).findByRole('button', { name: 'Reopen' })).toBeInTheDocument();
    expect(fake.callsTo('POST', '/admin/support/conversations/c1/status')[0].body).toEqual({ status: 'RESOLVED' });
  });

  it('is in the menu only for admins with support.manage', async () => {
    fakeApi({ ...signedIn(adminUser(['dashboard.view'])), 'GET /admin/dashboard': () => ok({}) });
    renderApp(<App />, { route: '/status' });
    await screen.findByRole('navigation');
    expect(screen.queryByRole('link', { name: /Support/ })).not.toBeInTheDocument();
  });
});
