import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { DataTable } from '../components/DataTable';
import { ActionDialog } from '../components/Modal';
import { Button, Card, ErrorBox, Field, KeyValues, Loading, PageHeader, SearchInput, Select, StatusBadge } from '../components/ui';
import { count, dateTime, label, money } from '../lib/format';
import { useListParams } from '../lib/useListParams';

interface UserRow {
  id: string;
  fullName: string;
  email: string;
  phone: string;
  roles: string[];
  status: string;
  emailVerified: boolean;
  activeSuspensions: string[];
  lastLoginAt: string | null;
  createdAt: string;
}

interface UserDetail extends UserRow {
  phoneVerified: boolean;
  lockedUntil: string | null;
  activeSessions: number;
  customer: { county: string | null; orders: number; delivered: number; spentCents: number; lastOrderAt: string | null } | null;
  vendor: { status: string; shopId: string; shopName: string } | null;
  rider: { status: string; availability: string } | null;
  suspensions: {
    id: string;
    scope: string;
    reason: string;
    status: string;
    startsAt: string;
    expiresAt: string | null;
    suspendedBy: string;
    liftedAt: string | null;
    liftedBy: string | null;
    liftReason: string | null;
  }[];
}

const FILTERS = ['q', 'role', 'status'] as const;

export function UsersPage() {
  const navigate = useNavigate();
  const { values, set, query } = useListParams(FILTERS);
  const q = useQuery({
    queryKey: ['users', query],
    queryFn: ({ signal }) => api.list<UserRow>('/admin/users', query, signal),
    placeholderData: keepPreviousData,
  });

  return (
    <>
      <PageHeader title="Users" subtitle="Everyone with an AfriCart account. Vendors and riders also have their own sections." />
      <div className="filters">
        <SearchInput value={values.q} onChange={(v) => set('q', v)} placeholder="Name, email or phone" />
        <Select value={values.role} onChange={(v) => set('role', v)} placeholder="All roles" options={['CUSTOMER', 'VENDOR', 'RIDER', 'ADMIN', 'SUPER_ADMIN']} ariaLabel="Role" />
        <Select value={values.status} onChange={(v) => set('status', v)} placeholder="Any status" options={['ACTIVE', 'SUSPENDED', 'LOCKED', 'DEACTIVATED']} ariaLabel="Status" />
      </div>
      <DataTable
        rows={q.data?.data}
        meta={q.data?.meta}
        loading={q.isFetching}
        error={q.error}
        onRetry={() => q.refetch()}
        onPage={(p) => set('page', p)}
        rowKey={(u) => u.id}
        onRowClick={(u) => navigate(`/users/${u.id}`)}
        columns={[
          { key: 'name', header: 'Name', render: (u) => <strong>{u.fullName}</strong> },
          { key: 'email', header: 'Email', render: (u) => u.email },
          { key: 'phone', header: 'Phone', render: (u) => u.phone },
          { key: 'roles', header: 'Roles', render: (u) => u.roles.map(label).join(', ') },
          {
            key: 'status',
            header: 'Status',
            render: (u) => (
              <>
                <StatusBadge status={u.status} />{' '}
                {u.activeSuspensions.map((s) => (
                  <StatusBadge key={s} status="SUSPENDED" text={`${label(s)} suspended`} />
                ))}
              </>
            ),
          },
          { key: 'joined', header: 'Joined', render: (u) => dateTime(u.createdAt) },
        ]}
      />
    </>
  );
}

type Dialog = 'edit' | 'suspend' | 'reactivate' | 'signout' | null;

export function UserDetailPage() {
  const { id = '' } = useParams();
  const { can } = useAuth();
  const qc = useQueryClient();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [scope, setScope] = useState<'CUSTOMER' | 'ACCOUNT'>('CUSTOMER');
  const [fullName, setFullName] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const q = useQuery({ queryKey: ['user', id], queryFn: () => api.get<UserDetail>(`/admin/users/${id}`) });

  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const u = q.data;
  const staff = u.roles.includes('ADMIN') || u.roles.includes('SUPER_ADMIN');
  const refresh = () => qc.invalidateQueries({ queryKey: ['user', id] }).then(() => qc.invalidateQueries({ queryKey: ['users'] }));
  const customerSuspended = u.activeSuspensions.includes('CUSTOMER');

  return (
    <>
      <PageHeader
        title={u.fullName}
        subtitle={<Link to="/users">← All users</Link>}
        actions={
          !staff && (
            <>
              {can('users.edit') && (
                <Button onClick={() => (setFullName(u.fullName), setDialog('edit'))}>Edit name</Button>
              )}
              {can('users.suspend') && (
                <>
                  <Button onClick={() => setDialog('signout')}>Sign out everywhere</Button>
                  {u.status === 'SUSPENDED' || customerSuspended ? (
                    <Button variant="primary" onClick={() => (setScope(u.status === 'SUSPENDED' ? 'ACCOUNT' : 'CUSTOMER'), setDialog('reactivate'))}>
                      Reactivate
                    </Button>
                  ) : (
                    <Button variant="danger" onClick={() => (setScope(u.roles.includes('CUSTOMER') ? 'CUSTOMER' : 'ACCOUNT'), setDialog('suspend'))}>
                      Suspend
                    </Button>
                  )}
                </>
              )}
            </>
          )
        }
      />
      {staff && <div className="alert alert--info">Admin accounts are managed by the Super Admin.</div>}

      <div className="grid-2">
        <Card title="Account">
          <KeyValues
            rows={[
              ['Email', <>{u.email} {u.emailVerified ? <StatusBadge status="ACTIVE" text="Verified" /> : <StatusBadge status="PENDING" text="Not verified" />}</>],
              ['Phone', <>{u.phone} {u.phoneVerified ? <StatusBadge status="ACTIVE" text="Verified" /> : <StatusBadge status="PENDING" text="Not verified" />}</>],
              ['Roles', u.roles.map(label).join(', ')],
              ['Status', <StatusBadge status={u.status} />],
              ['Restrictions', u.activeSuspensions.length ? u.activeSuspensions.map((s) => `${label(s)} suspended`).join(', ') : 'None'],
              ['Locked until', u.lockedUntil ? dateTime(u.lockedUntil) : '—'],
              ['Signed-in devices', count(u.activeSessions)],
              ['Last sign-in', dateTime(u.lastLoginAt)],
              ['Joined', dateTime(u.createdAt)],
            ]}
          />
        </Card>
        <div className="stack">
          {u.customer && (
            <Card title="As a customer">
              <KeyValues
                rows={[
                  ['County', u.customer.county ?? '—'],
                  ['Orders', `${count(u.customer.orders)} (${count(u.customer.delivered)} delivered)`],
                  ['Total paid', money(u.customer.spentCents)],
                  ['Last order', dateTime(u.customer.lastOrderAt)],
                ]}
              />
              <Link to={`/orders?q=${encodeURIComponent(u.fullName)}`}>See their orders →</Link>
            </Card>
          )}
          {u.vendor && (
            <Card title="As a vendor">
              <KeyValues rows={[['Shop', u.vendor.shopName], ['Vendor status', <StatusBadge status={u.vendor.status} />]]} />
              <Link to={`/vendors/${u.id}`}>Open vendor →</Link>
            </Card>
          )}
          {u.rider && (
            <Card title="As a rider">
              <KeyValues rows={[['Rider status', <StatusBadge status={u.rider.status} />], ['Availability', <StatusBadge status={u.rider.availability} />]]} />
              <Link to={`/riders/${u.id}`}>Open rider →</Link>
            </Card>
          )}
        </div>
      </div>

      <Card title="Suspension history">
        <DataTable
          rows={u.suspensions}
          rowKey={(s) => s.id}
          empty="Never suspended."
          columns={[
            { key: 'scope', header: 'Scope', render: (s) => label(s.scope) },
            { key: 'status', header: 'Status', render: (s) => <StatusBadge status={s.status} /> },
            { key: 'reason', header: 'Reason', render: (s) => s.reason },
            { key: 'by', header: 'By', render: (s) => s.suspendedBy },
            { key: 'from', header: 'From', render: (s) => dateTime(s.startsAt) },
            { key: 'until', header: 'Until', render: (s) => (s.expiresAt ? dateTime(s.expiresAt) : 'Until lifted') },
            { key: 'lifted', header: 'Lifted', render: (s) => (s.liftedAt ? `${dateTime(s.liftedAt)} by ${s.liftedBy}: ${s.liftReason}` : '—') },
          ]}
        />
      </Card>

      {dialog === 'edit' && (
        <ActionDialog
          title="Correct the name"
          description="Only the name can be changed here. Email and phone belong to the user and are changed from their own account, with verification."
          confirmText="Save"
          extra={
            <Field label="Full name">{(fid) => <input id={fid} value={fullName} onChange={(e) => setFullName(e.target.value)} />}</Field>
          }
          onConfirm={(reason) => api.patch(`/admin/users/${id}`, { fullName, reason }).then(refresh)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'suspend' && (
        <ActionDialog
          title={`Suspend ${u.fullName}`}
          danger
          confirmText="Suspend"
          extra={
            <>
              <Field label="What to restrict">
                {(fid) => (
                  <select id={fid} value={scope} onChange={(e) => setScope(e.target.value as 'CUSTOMER' | 'ACCOUNT')}>
                    {u.roles.includes('CUSTOMER') && <option value="CUSTOMER">Shopping only: can sign in, cannot order, pay or rate</option>}
                    <option value="ACCOUNT">Whole account: signed out everywhere, cannot sign in</option>
                  </select>
                )}
              </Field>
              {scope === 'CUSTOMER' && (
                <Field label="Until (optional)" hint="Leave empty to suspend until lifted.">
                  {(fid) => <input id={fid} type="date" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} />}
                </Field>
              )}
              {u.vendor || u.rider ? (
                <p className="muted small">To suspend their shop or rider work, use the Vendors or Riders section.</p>
              ) : null}
            </>
          }
          onConfirm={(reason) =>
            api
              .post(`/admin/users/${id}/suspend`, {
                scope,
                reason,
                ...(scope === 'CUSTOMER' && expiresAt ? { expiresAt: new Date(`${expiresAt}T23:59:00+03:00`).toISOString() } : {}),
              })
              .then(refresh)
          }
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'reactivate' && (
        <ActionDialog
          title={`Reactivate ${u.fullName}`}
          confirmText="Reactivate"
          description={scope === 'ACCOUNT' ? 'They will be able to sign in again.' : 'They will be able to order again.'}
          onConfirm={(reason) => api.post(`/admin/users/${id}/reactivate`, { scope, reason }).then(refresh)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'signout' && (
        <ActionDialog
          title="Sign out on every device"
          description="Use this when a phone is lost or stolen. They can sign in again with their password."
          confirmText="Sign out everywhere"
          onConfirm={(reason) => api.post(`/admin/users/${id}/sign-out`, { reason }).then(refresh)}
          onClose={() => setDialog(null)}
        />
      )}
    </>
  );
}
