import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { api } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import { ActionDialog } from '../../components/Modal';
import { Button, Card, ErrorBox, Field, Loading, PageHeader } from '../../components/ui';

interface Role {
  id: number;
  code: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  isStaff: boolean;
  editable: boolean;
  deletable: boolean;
  permissions: string[];
  holders: number;
}
interface Permission {
  code: string;
  area: string;
  description: string;
}

// Permissions that let a holder change who can do what, or move money rules: flagged in the editor.
const SENSITIVE = new Set(['admins.manage', 'roles.manage', 'settings.edit', 'commissions.edit', 'warehouse.manage', 'security.block_ip']);

type Editing = { role?: Role } | null;

export function RolesPage() {
  const { can } = useAuth();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<Editing>(null);
  const [deleting, setDeleting] = useState<Role | null>(null);
  const [form, setForm] = useState({ code: '', name: '', description: '', permissions: [] as string[] });
  const roles = useQuery({ queryKey: ['sa-roles'], queryFn: () => api.get<Role[]>('/super-admin/roles') });
  const perms = useQuery({ queryKey: ['sa-permissions'], queryFn: () => api.get<Permission[]>('/super-admin/permissions') });
  const areas = useMemo(() => {
    const m = new Map<string, Permission[]>();
    for (const p of perms.data ?? []) m.set(p.area, [...(m.get(p.area) ?? []), p]);
    return [...m.entries()];
  }, [perms.data]);
  const refresh = () => qc.invalidateQueries({ queryKey: ['sa-roles'] });

  if (roles.isLoading || perms.isLoading) return <Loading />;
  if (roles.error || perms.error) return <ErrorBox error={roles.error ?? perms.error} />;

  const open = (role?: Role) => {
    setForm({ code: role?.code ?? '', name: role?.name ?? '', description: role?.description ?? '', permissions: role?.permissions ?? [] });
    setEditing({ role });
  };
  const toggle = (code: string, on: boolean) =>
    setForm((f) => ({ ...f, permissions: on ? [...f.permissions, code] : f.permissions.filter((p) => p !== code) }));

  return (
    <>
      <PageHeader
        title="Roles & permissions"
        subtitle="The dashboard checks permissions, never role names. Changes apply to everyone with the role on their next click."
        actions={
          <Button variant="primary" onClick={() => open()}>
            New role
          </Button>
        }
      />
      <div className="grid-2">
        {roles.data!.map((r) => (
          <Card
            key={r.code}
            title={
              <>
                {r.name} <code className="muted small">{r.code}</code>
              </>
            }
            actions={
              <>
                <span className="muted small">
                  {r.holders} account{r.holders === 1 ? '' : 's'}
                </span>
                {r.editable && can('roles.manage') && (
                  <Button variant="ghost" onClick={() => open(r)}>
                    Edit
                  </Button>
                )}
                {r.deletable && (
                  <Button variant="ghost" onClick={() => setDeleting(r)}>
                    Delete
                  </Button>
                )}
              </>
            }
          >
            {r.description && <p className="muted">{r.description}</p>}
            {!r.isStaff ? (
              <p className="muted small">App role: what it may do is set by the app rules, not by dashboard permissions.</p>
            ) : r.code === 'SUPER_ADMIN' ? (
              <p className="small">Always holds every permission ({r.permissions.length}).</p>
            ) : (
              <ul className="chips">
                {r.permissions.map((p) => (
                  <li key={p} className={SENSITIVE.has(p) ? 'chip chip--warn' : 'chip'}>
                    {p}
                  </li>
                ))}
                {!r.permissions.length && <li className="muted small">No permissions.</li>}
              </ul>
            )}
          </Card>
        ))}
      </div>

      {editing && (
        <ActionDialog
          title={editing.role ? `Edit ${editing.role.name}` : 'New role'}
          confirmText="Save"
          reason={editing.role ? 'optional' : 'none'}
          reasonLabel="Reason (saved in the audit log)"
          extra={
            <>
              {!editing.role && (
                <Field label="Code" hint="Capital letters and underscores, e.g. FINANCE_ADMIN. Cannot be changed later.">
                  {(id) => <input id={id} value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} />}
                </Field>
              )}
              <Field label="Name">{(id) => <input id={id} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />}</Field>
              <Field label="Description">
                {(id) => <input id={id} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />}
              </Field>
              <div className="perm-grid">
                {areas.map(([area, list]) => (
                  <fieldset key={area}>
                    <legend>{area}</legend>
                    {list.map((p) => (
                      <label key={p.code} className="checkbox" title={p.code}>
                        <input type="checkbox" checked={form.permissions.includes(p.code)} onChange={(e) => toggle(p.code, e.target.checked)} />
                        <span>
                          {p.description}
                          {SENSITIVE.has(p.code) && <span className="badge badge--warn"> powerful</span>}
                        </span>
                      </label>
                    ))}
                  </fieldset>
                ))}
              </div>
              <p className="muted small">You can only grant permissions you hold yourself.</p>
            </>
          }
          onConfirm={(reason) => {
            const body = editing.role
              ? { name: form.name, description: form.description || null, permissions: form.permissions, ...(reason ? { reason } : {}) }
              : { code: form.code, name: form.name, ...(form.description ? { description: form.description } : {}), permissions: form.permissions };
            return (editing.role ? api.patch(`/super-admin/roles/${editing.role.code}`, body) : api.post('/super-admin/roles', body)).then(refresh);
          }}
          onClose={() => setEditing(null)}
        />
      )}
      {deleting && (
        <ActionDialog
          title={`Delete ${deleting.name}?`}
          danger
          confirmText="Delete role"
          reason="none"
          description="Nobody has this role. This cannot be undone."
          onConfirm={() => api.del(`/super-admin/roles/${deleting.code}`).then(refresh)}
          onClose={() => setDeleting(null)}
        />
      )}
    </>
  );
}
