import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { ActionDialog } from '../components/Modal';
import { Button, Card, ErrorBox, Field, Loading, PageHeader, StatusBadge } from '../components/ui';
import { count, percentFromBps } from '../lib/format';

interface Sub {
  id: number;
  name: string;
  slug: string;
  isActive: boolean;
  sortOrder: number;
  productCount: number;
}
interface Category {
  id: number;
  name: string;
  slug: string;
  description: string | null;
  sortOrder: number;
  isActive: boolean;
  commissionBps: number | null;
  productCount: number;
  shopCount: number;
  subcategories: Sub[];
}

type Editing =
  | { kind: 'category'; c?: Category }
  | { kind: 'sub'; parent: Category; s?: Sub }
  | { kind: 'delete-category'; c: Category }
  | { kind: 'delete-sub'; s: Sub }
  | null;

export function CategoriesPage() {
  const { can } = useAuth();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<Editing>(null);
  const [form, setForm] = useState({ name: '', description: '', sortOrder: '0', isActive: true, commission: '' });
  const q = useQuery({ queryKey: ['categories'], queryFn: () => api.get<Category[]>('/admin/categories') });
  const refresh = () => qc.invalidateQueries({ queryKey: ['categories'] });
  const canCommission = can('commissions.edit');

  const open = (e: Editing) => {
    if (e?.kind === 'category') {
      const c = e.c;
      setForm({
        name: c?.name ?? '',
        description: c?.description ?? '',
        sortOrder: String(c?.sortOrder ?? 0),
        isActive: c?.isActive ?? true,
        commission: c?.commissionBps === null || c?.commissionBps === undefined ? '' : String(c.commissionBps / 100),
      });
    }
    if (e?.kind === 'sub') setForm({ name: e.s?.name ?? '', description: '', sortOrder: String(e.s?.sortOrder ?? 0), isActive: e.s?.isActive ?? true, commission: '' });
    setEditing(e);
  };

  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;

  async function saveCategory(reason: string) {
    if (editing?.kind !== 'category') return;
    const c = editing.c;
    const body: Record<string, unknown> = {
      name: form.name,
      description: form.description || null,
      sortOrder: Number(form.sortOrder) || 0,
    };
    if (c) {
      body.isActive = form.isActive;
      if (reason) body.reason = reason;
    }
    if (canCommission) {
      const bps = form.commission === '' ? null : Math.round(Number(form.commission) * 100);
      if (!c || bps !== c.commissionBps) body.commissionBps = bps;
    }
    if (c) await api.patch(`/admin/categories/${c.id}`, body);
    else await api.post('/admin/categories', body);
    await refresh();
  }

  async function saveSub() {
    if (editing?.kind !== 'sub') return;
    const body = { name: form.name, sortOrder: Number(form.sortOrder) || 0 };
    if (editing.s) await api.patch(`/admin/subcategories/${editing.s.id}`, { ...body, isActive: form.isActive });
    else await api.post(`/admin/categories/${editing.parent.id}/subcategories`, body);
    await refresh();
  }

  const fields = (withDescription: boolean, withCommission: boolean, withActive: boolean) => (
    <>
      <Field label="Name">{(id) => <input id={id} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoFocus />}</Field>
      {withDescription && <Field label="Description">{(id) => <textarea id={id} rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />}</Field>}
      <Field label="Display order" hint="Lower numbers appear first.">{(id) => <input id={id} type="number" min={0} value={form.sortOrder} onChange={(e) => setForm({ ...form, sortOrder: e.target.value })} />}</Field>
      {withActive && (
        <label className="checkbox">
          <input type="checkbox" checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} /> Shown to customers and vendors
        </label>
      )}
      {withCommission && canCommission && (
        <Field label="Commission override (%)" hint="Leave empty to use the platform default. Applies to new orders only; past orders keep their rate.">
          {(id) => <input id={id} type="number" min={0} max={100} step={0.01} value={form.commission} onChange={(e) => setForm({ ...form, commission: e.target.value })} />}
        </Field>
      )}
    </>
  );

  return (
    <>
      <PageHeader
        title="Categories"
        subtitle="Categories and subcategories vendors list products under. Categories in use can be hidden but not deleted."
        actions={<Button variant="primary" onClick={() => open({ kind: 'category' })}>New category</Button>}
      />
      {q.data!.map((c) => (
        <Card
          key={c.id}
          title={
            <>
              {c.name} {!c.isActive && <StatusBadge status="INACTIVE" text="Hidden" />}{' '}
              {c.commissionBps !== null && <span className="badge badge--neutral">Commission {percentFromBps(c.commissionBps)}</span>}
            </>
          }
          actions={
            <>
              <span className="muted small">{count(c.shopCount)} shops · {count(c.productCount)} products</span>
              <Button variant="ghost" onClick={() => open({ kind: 'category', c })}>Edit</Button>
              <Button variant="ghost" onClick={() => open({ kind: 'sub', parent: c })}>Add subcategory</Button>
              {c.productCount === 0 && c.shopCount === 0 && <Button variant="ghost" onClick={() => setEditing({ kind: 'delete-category', c })}>Delete</Button>}
            </>
          }
        >
          {c.description && <p className="muted">{c.description}</p>}
          <ul className="chips">
            {c.subcategories.map((s) => (
              <li key={s.id} className={s.isActive ? 'chip' : 'chip chip--off'}>
                <button className="link" onClick={() => open({ kind: 'sub', parent: c, s })}>
                  {s.name}
                </button>{' '}
                <span className="muted small">({count(s.productCount)})</span>
                {s.productCount === 0 && (
                  <button className="icon-btn icon-btn--small" aria-label={`Delete ${s.name}`} onClick={() => setEditing({ kind: 'delete-sub', s })}>
                    ✕
                  </button>
                )}
              </li>
            ))}
          </ul>
        </Card>
      ))}

      {editing?.kind === 'category' && (
        <ActionDialog
          title={editing.c ? `Edit ${editing.c.name}` : 'New category'}
          confirmText="Save"
          reason={editing.c ? 'optional' : 'none'}
          reasonLabel="Reason for the change"
          extra={fields(true, true, Boolean(editing.c))}
          onConfirm={saveCategory}
          onClose={() => setEditing(null)}
        />
      )}
      {editing?.kind === 'sub' && (
        <ActionDialog
          title={editing.s ? `Edit ${editing.s.name}` : `New subcategory in ${editing.parent.name}`}
          confirmText="Save"
          reason="none"
          extra={fields(false, false, Boolean(editing.s))}
          onConfirm={saveSub}
          onClose={() => setEditing(null)}
        />
      )}
      {editing?.kind === 'delete-category' && (
        <ActionDialog title={`Delete ${editing.c.name}?`} danger confirmText="Delete" reason="none" description="It has no shops or products. This cannot be undone." onConfirm={() => api.del(`/admin/categories/${editing.c.id}`).then(refresh)} onClose={() => setEditing(null)} />
      )}
      {editing?.kind === 'delete-sub' && (
        <ActionDialog title={`Delete ${editing.s.name}?`} danger confirmText="Delete" reason="none" description="It has no products. This cannot be undone." onConfirm={() => api.del(`/admin/subcategories/${editing.s.id}`).then(refresh)} onClose={() => setEditing(null)} />
      )}
    </>
  );
}
