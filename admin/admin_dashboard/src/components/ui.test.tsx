import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { ActionDialog } from './Modal';
import { ThemeSwitch } from './ThemeSwitch';
import { ErrorBox, StatusBadge, toneOf } from './ui';

describe('status badges', () => {
  it('never rely on colour alone: icon and words with every tone', () => {
    render(
      <>
        <StatusBadge status="DELIVERED" />
        <StatusBadge status="PENDING_APPROVAL" />
        <StatusBadge status="SUSPENDED" />
      </>,
    );
    expect(screen.getByText(/Delivered/).textContent).toContain('✓');
    expect(screen.getByText(/Pending approval/).textContent).toContain('!');
    expect(screen.getByText(/Suspended/).textContent).toContain('✕');
    expect([toneOf('PAID'), toneOf('FAILED'), toneOf('SOMETHING_NEW')]).toEqual(['good', 'bad', 'neutral']);
  });
});

describe('error box', () => {
  it('says plainly when permission is missing, and gives the support reference', () => {
    render(<ErrorBox error={new ApiError('Missing permission', 403, 'FORBIDDEN', undefined, 'req-42')} onRetry={() => {}} />);
    expect(screen.getByRole('alert')).toHaveTextContent('You do not have permission for this.');
    expect(screen.getByRole('alert')).toHaveTextContent('req-42');
    // Retrying cannot fix a missing permission.
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });
});

describe('action dialog (audited admin actions)', () => {
  it('will not submit without a reason of at least 5 characters', async () => {
    const user = userEvent.setup();
    const confirm = vi.fn().mockResolvedValue(undefined);
    const close = vi.fn();
    render(<ActionDialog title="Suspend vendor" confirmText="Suspend" danger onConfirm={confirm} onClose={close} />);
    const button = screen.getByRole('button', { name: 'Suspend' });
    expect(button).toBeDisabled();
    await user.type(screen.getByRole('textbox'), 'Fake');
    expect(button).toBeDisabled();
    await user.type(screen.getByRole('textbox'), ' products reported');
    expect(button).toBeEnabled();
    await user.click(button);
    expect(confirm).toHaveBeenCalledWith('Fake products reported');
    expect(close).toHaveBeenCalled();
  });

  it('shows the API’s message next to the reason and stays open', async () => {
    const user = userEvent.setup();
    const confirm = vi.fn().mockRejectedValue(new ApiError('Invalid', 422, 'VALIDATION_ERROR', [{ field: 'reason', message: 'Too vague' }]));
    const close = vi.fn();
    render(<ActionDialog title="Reject" confirmText="Reject" onConfirm={confirm} onClose={close} />);
    await user.type(screen.getByRole('textbox'), 'Because');
    await user.click(screen.getByRole('button', { name: 'Reject' }));
    expect(await screen.findByText('Too vague')).toBeInTheDocument();
    expect(close).not.toHaveBeenCalled();
  });
});

describe('Light / Dark / System', () => {
  it('applies the choice to the page and remembers it; System follows the computer again', async () => {
    const user = userEvent.setup();
    window.localStorage.clear();
    render(<ThemeSwitch />);
    expect(screen.getByRole('radio', { name: /System/ })).toHaveAttribute('aria-checked', 'true');

    await user.click(screen.getByRole('radio', { name: /Dark/ }));
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(window.localStorage.getItem('africart.admin.theme')).toBe('dark');
    expect(screen.getByRole('radio', { name: /Dark/ })).toHaveAttribute('aria-checked', 'true');

    await user.click(screen.getByRole('radio', { name: /Light/ }));
    expect(document.documentElement.dataset.theme).toBe('light');

    await user.click(screen.getByRole('radio', { name: /System/ }));
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(window.localStorage.getItem('africart.admin.theme')).toBeNull();
  });
});

