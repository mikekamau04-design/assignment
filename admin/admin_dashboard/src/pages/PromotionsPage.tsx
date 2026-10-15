import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, ApiError } from '../api/client';
import { DataTable } from '../components/DataTable';
import { Modal } from '../components/Modal';
import { Button, Card, ErrorBox, Field, PageHeader, SearchInput, StatusBadge, Tabs } from '../components/ui';
import { count, dateTime, money } from '../lib/format';
import { useListParams } from '../lib/useListParams';

/** A promo code (UPDATE-7). AfriCart codes are paid by AfriCart; shop codes by the shop. */
interface Promo {
  id: string;
  code: string;
  fundedBy: 'AFRICART' | 'SHOP';
  shop: { id: string; name: string | null } | null;
  summary: string;
  startsAt: string;
  endsAt: string | null;
  maxUses: number | null;
  maxUsesPerCustomer: number;
  firstOrderOnly: boolean;
  isActive: boolean;
  description: string | null;
  uses: number;
  discountGivenCents: number;
  createdAt: string;
}

type Who = 'all' | 'AFRICART' | 'SHOP';

export function PromotionsPage() {
  const { values, set, page, query } = useListParams(['who', 'q'] as const);
  const who = (values.who || 'all') as Who;
  const [creating, setCreating] = useState(false);
  const qc = useQueryClient();
  const { who: _who, ...rest } = query;
  const params = { ...rest, ...(who === 'all' ? {} : { fundedBy: who }) };
  const q = useQuery({
    queryKey: ['promotions', params],
    queryFn: ({ signal }) => api.list<Promo>('/admin/promotions', params, signal),
    placeholderData: keepPreviousData,
  });
  const toggle = useMutation({
    mutationFn: (p: Promo) => api.patch<Promo>(`/admin/promotions/${p.id}`, { isActive: !p.isActive }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['promotions'] }),
  });

  return (
    <>
      <PageHeader
        title="Promotions"
        subtitle="Promo codes customers type at checkout. AfriCart pays for its own codes; a shop pays for the codes it makes (its payout is lower, and AfriCart's commission is on the lower price)."
        actions={
          <Button variant="primary" onClick={() => setCreating(true)}>
            New AfriCart code
          </Button>
        }
      />
      <Card>
        <div className="filters">
          <Tabs<Who>
            tabs={[
              ['all', 'All codes'],
              ['AFRICART', 'AfriCart pays'],
              ['SHOP', 'Shops pay'],
            ]}
            value={who}
            onChange={(t) => set('who', t === 'all' ? '' : t)}
          />
          <SearchInput value={values.q} onChange={(v) => set('q', v)} placeholder="Code or shop" />
        </div>
        {toggle.error ? <ErrorBox error={toggle.error} /> : null}
        <DataTable<Promo>
          rows={q.data?.data}
          rowKey={(p) => p.id}
          loading={q.isLoading}
          error={q.error}
          onRetry={() => void q.refetch()}
          meta={q.data?.meta}
          onPage={(n) => set('page', n)}
          empty="No promo codes yet."
          columns={[
            { key: 'code', header: 'Code', render: (p) => <span className="mono">{p.code}</span> },
            { key: 'who', header: 'Paid by', render: (p) => (p.fundedBy === 'AFRICART' ? 'AfriCart' : (p.shop?.name ?? 'Shop')) },
            { key: 'what', header: 'Discount', render: (p) => p.summary },
            {
              key: 'uses',
              header: 'Used',
              align: 'right',
              render: (p) => `${count(p.uses)}${p.maxUses ? ` / ${count(p.maxUses)}` : ''}`,
            },
            { key: 'given', header: 'Discount given', align: 'right', render: (p) => money(p.discountGivenCents) },
            { key: 'ends', header: 'Ends', render: (p) => (p.endsAt ? dateTime(p.endsAt) : '—') },
            {
              key: 'status',
              header: 'Status',
              render: (p) => <StatusBadge status={p.isActive ? 'ACTIVE' : 'INACTIVE'} text={p.isActive ? 'On' : 'Stopped'} />,
            },
            {
              key: 'act',
              header: '',
              align: 'right',
              render: (p) => (
                <Button onClick={() => toggle.mutate(p)} busy={toggle.isPending && toggle.variables?.id === p.id}>
                  {p.isActive ? 'Stop' : 'Restart'}
                </Button>
              ),
            },
          ]}
        />
        {page > 1 ? null : <p className="muted small">Uses count orders that are still going or delivered; a cancelled order gives its use back.</p>}
      </Card>
      {creating && <NewCode onClose={() => setCreating(false)} />}
    </>
  );
}

function NewCode({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState({ code: '', kind: 'PERCENT', value: '', cap: '', min: '', maxUses: '', endsAt: '', firstOrderOnly: false, description: '' });
  const set = (k: keyof typeof form, v: string | boolean) => setForm((f) => ({ ...f, [k]: v }));
  const shillings = (v: string) => (v.trim() ? Number(v) * 100 : undefined);
  const save = useMutation({
    mutationFn: () =>
      api.post<Promo>('/admin/promotions', {
        code: form.code.trim(),
        ...(form.kind === 'PERCENT' ? { percent: Number(form.value), maxDiscountCents: shillings(form.cap) } : { amountCents: shillings(form.value) }),
        minOrderCents: shillings(form.min),
        maxUses: form.maxUses.trim() ? Number(form.maxUses) : undefined,
        endsAt: form.endsAt ? new Date(`${form.endsAt}T23:59:00+03:00`).toISOString() : undefined,
        firstOrderOnly: form.firstOrderOnly,
        description: form.description.trim() || undefined,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['promotions'] });
      onClose();
    },
  });
  const fe = save.error instanceof ApiError ? save.error.fieldErrors : {};
  return (
    <Modal
      title="New AfriCart promo code"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" busy={save.isPending} onClick={() => save.mutate()}>
            Create code
          </Button>
        </>
      }
    >
      <p className="muted">AfriCart pays this discount from its revenue. Vendors are paid as if there were no code.</p>
      {save.error && !Object.keys(fe).length ? <ErrorBox error={save.error} /> : null}
      <Field label="Code" hint="Letters, numbers and dashes, e.g. WELCOME100" error={fe.code}>
        {(id) => <input id={id} value={form.code} onChange={(e) => set('code', e.target.value.toUpperCase())} />}
      </Field>
      <Field label="Discount" error={fe.percent ?? fe.amountCents}>
        {(id) => (
          <div className="inline-field">
            <select aria-label="Kind of discount" value={form.kind} onChange={(e) => set('kind', e.target.value)}>
              <option value="PERCENT">% off</option>
              <option value="FIXED">KES off</option>
            </select>
            <input id={id} type="number" min={1} value={form.value} onChange={(e) => set('value', e.target.value)} />
          </div>
        )}
      </Field>
      {form.kind === 'PERCENT' && (
        <Field label="Most it can take off (KES, optional)" error={fe.maxDiscountCents}>
          {(id) => <input id={id} type="number" min={1} value={form.cap} onChange={(e) => set('cap', e.target.value)} />}
        </Field>
      )}
      <Field label="Customer spends at least (KES, optional)" error={fe.minOrderCents}>
        {(id) => <input id={id} type="number" min={1} value={form.min} onChange={(e) => set('min', e.target.value)} />}
      </Field>
      <Field label="Uses in total (optional)" hint="Each customer can use it once." error={fe.maxUses}>
        {(id) => <input id={id} type="number" min={1} value={form.maxUses} onChange={(e) => set('maxUses', e.target.value)} />}
      </Field>
      <Field label="Last day (optional)" error={fe.endsAt}>
        {(id) => <input id={id} type="date" value={form.endsAt} onChange={(e) => set('endsAt', e.target.value)} />}
      </Field>
      <label className="check">
        <input type="checkbox" checked={form.firstOrderOnly} onChange={(e) => set('firstOrderOnly', e.target.checked)} /> First order only
      </label>
      <Field label="Note for admins (optional)" error={fe.description}>
        {(id) => <input id={id} value={form.description} onChange={(e) => set('description', e.target.value)} />}
      </Field>
    </Modal>
  );
}
