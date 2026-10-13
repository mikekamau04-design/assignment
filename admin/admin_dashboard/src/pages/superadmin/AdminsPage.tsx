import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import { DataTable } from '../../components/DataTable';
import { ActionDialog } from '../../components/Modal';
import { Button, Field, PageHeader, StatusBadge } from '../../components/ui';
import { dateTime, label } from '../../lib/format';

interface StaffAccount {
  id: string;
  fullName: string;
  email: string;
  phone: string;
  status: string;
  roles: string[];
  emailVerified: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  activeSessions: number;
}

interface Role {
  code: string;
  name: string;
  isStaff: boolean;
}

type Dialog = { kind: 'invite' } | { kind: 'roles'; a: StaffAccount } | { kind: 'deactivate' | 'reactivate'; a: StaffAccount } | null;

function RolePicker({ roles, value, onChange, canGrantSuper }: { roles: Role[]; value: string[]; onChange: (v: string[]) => void; canGrantSuper: boolean }) {
  return (
    <fieldset className="county-picker">
      <legend>Roles</legend>
      {roles
        .filter((r) => r.isStaff && (canGrantSuper || r.code !== 'SUPER_ADMIN'))
        .map((r) => (
          <label key={r.code} className="checkbox">
            <input
              type="checkbox"
              checked={value.includes(r.code)}
              onChange={(e) => onChange(e.target.checked ? [...value, r.code] : value.filter((x) => x !== r.code))}
            />{' '}
            {r.name}
          </label>
        ))}
    </fieldset>
  );
}

export function AdminsPage() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [form, setForm] = useState({ fullName: '', email: '', phone: '', roles: ['ADMIN'] as string[] });
  const [notice, setNotice] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['sa-admins'], queryFn: () => api.get<StaffAccount[]>('/super-admin/admins') });
  const roles = useQuery({ queryKey: ['sa-roles'], queryFn: () => api.get<Role[]>('/super-admin/roles') });
  const refresh = () => qc.invalidateQueries({ queryKey: ['sa-admins'] });
  const isSuper = Boolean(user?.roles.includes('SUPER_ADMIN'));

  return (
    <>
      <PageHeader
        title="Admin management"
        subtitle="Staff accounts for this dashboard. New admins set their own password from an emailed code; nobody else ever knows it."
        actions={
          <Button variant="primary" onClick={() => (setForm({ fullName: '', email: '', phone: '', roles: ['ADMIN'] }), setDialog({ kind: 'invite' }))}>
            Invite admin
          </Button>
        }
      />
      {notice && <div className="alert alert--good">{notice}</div>}
      <DataTable
        rows={q.data}
        loading={q.isFetching}
        error={q.error}
        onRetry={() => q.refetch()}
        rowKey={(a) => a.id}
        columns={[
          {
            key: 'name',
            header: 'Name',
            render: (a) => (
              <>
                <strong>{a.fullName}</strong>
                {a.id === user?.id && <span className="muted small"> (you)</span>}
                <br />
                <span className="muted small">{a.email}</span>
              </>
            ),
          },
          { key: 'roles', header: 'Roles', render: (a) => a.roles.map(label).join(', ') },
          {
            key: 'status',
            header: 'Status',
            render: (a) => (
              <>
                <StatusBadge status={a.status} /> {!a.emailVerified && <StatusBadge status="PENDING" text="Password not set" />}
              </>
            ),
          },
          { key: 'sessions', header: 'Signed in on', align: 'right', render: (a) => `${a.activeSessions} device${a.activeSessions === 1 ? '' : 's'}` },
          { key: 'last', header: 'Last sign-in', render: (a) => dateTime(a.lastLoginAt) },
          {
            key: 'act',
            header: '',
            align: 'right',
            render: (a) =>
              a.id === user?.id ? null : (
                <span className="row-actions">
                  {!a.emailVerified && (
                    <Button
                      variant="ghost"
                      onClick={() => api.post(`/super-admin/admins/${a.id}/resend-invite`).then(() => setNotice(`A new code was emailed to ${a.email}.`))}
                    >
                      Resend code
                    </Button>
                  )}
                  <Button variant="ghost" onClick={() => (setForm({ ...form, roles: a.roles }), setDialog({ kind: 'roles', a }))}>
                    Roles
                  </Button>
                  {a.status === 'ACTIVE' ? (
                    <Button variant="ghost" onClick={() => setDialog({ kind: 'deactivate', a })}>
                      Deactivate
                    </Button>
                  ) : (
                    <Button variant="ghost" onClick={() => setDialog({ kind: 'reactivate', a })}>
                      Reactivate
                    </Button>
                  )}
                </span>
              ),
          },
        ]}
      />

      {dialog?.kind === 'invite' && (
        <ActionDialog
          title="Invite an admin"
          confirmText="Send invitation"
          reason="none"
          description="They receive a 6-digit code by email and choose their own password on the sign-in page (“Forgot or setting your password?”)."
          extra={
            <>
              <Field label="Full name">
                {(id) => <input id={id} value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} />}
              </Field>
              <Field label="Work email">
                {(id) => <input id={id} type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />}
              </Field>
              <Field label="Phone">
                {(id) => <input id={id} value={form.phone} placeholder="07xx xxx xxx" onChange={(e) => setForm({ ...form, phone: e.target.value })} />}
              </Field>
              <RolePicker roles={roles.data ?? []} value={form.roles} onChange={(r) => setForm({ ...form, roles: r })} canGrantSuper={isSuper} />
            </>
          }
          onConfirm={() =>
            api.post<StaffAccount>('/super-admin/admins', form).then(({ data }) => {
              setNotice(`Invitation sent to ${data.email}.`);
              return refresh();
            })
          }
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'roles' && (
        <ActionDialog
          title={`Roles for ${dialog.a.fullName}`}
          confirmText="Save roles"
          reason="optional"
          reasonLabel="Reason (saved in the audit log)"
          extra={<RolePicker roles={roles.data ?? []} value={form.roles} onChange={(r) => setForm({ ...form, roles: r })} canGrantSuper={isSuper} />}
          onConfirm={(reason) => api.patch(`/super-admin/admins/${dialog.a.id}`, { roles: form.roles, ...(reason ? { reason } : {}) }).then(refresh)}
          onClose={() => setDialog(null)}
        />
      )}
      {(dialog?.kind === 'deactivate' || dialog?.kind === 'reactivate') && (
        <ActionDialog
          title={`${dialog.kind === 'deactivate' ? 'Deactivate' : 'Reactivate'} ${dialog.a.fullName}`}
          danger={dialog.kind === 'deactivate'}
          confirmText={dialog.kind === 'deactivate' ? 'Deactivate' : 'Reactivate'}
          description={
            dialog.kind === 'deactivate'
              ? 'They are signed out on every device immediately and cannot sign in. Their audit history is kept.'
              : 'They can sign in again with their password.'
          }
          onConfirm={(reason) => api.post(`/super-admin/admins/${dialog.a.id}/${dialog.kind}`, { reason }).then(refresh)}
          onClose={() => setDialog(null)}
        />
      )}
    </>
  );
}
