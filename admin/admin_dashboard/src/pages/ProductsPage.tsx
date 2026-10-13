import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { DataTable } from '../components/DataTable';
import { ActionDialog } from '../components/Modal';
import { Button, Field, PageHeader, SearchInput, Select, StatusBadge } from '../components/ui';
import { count, dateTime, money } from '../lib/format';
import { useListParams } from '../lib/useListParams';

interface Product {
  id: string;
  name: string;
  description: string | null;
  price: { amountCents: number };
  category: { id: number; name: string };
  subcategory: { id: number; name: string } | null;
  images: { url: string }[];
  status: string;
  stockQuantity: number;
  reservedQuantity: number;
  approved: boolean;
  moderationReason: string | null;
  createdAt: string;
  shop: { id: string; name: string; slug: string };
}

const FILTERS = ['q', 'status', 'shopId'] as const;
type ProductAction = 'approve' | 'reject' | 'suspend' | 'reinstate' | 'edit';

export function ProductsPage() {
  const { can } = useAuth();
  const qc = useQueryClient();
  const { values, set, query } = useListParams(FILTERS);
  const [acting, setActing] = useState<{ p: Product; action: ProductAction } | null>(null);
  const [edit, setEdit] = useState({ name: '', description: '' });
  const q = useQuery({
    queryKey: ['products', query],
    queryFn: ({ signal }) => api.list<Product>('/admin/products', { ...query, limit: 25 }, signal),
    placeholderData: keepPreviousData,
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['products'] });
  const moderate = can('products.moderate');

  function actionsFor(p: Product) {
    if (!moderate) return null;
    const btn = (action: ProductAction, text: string, variant: 'ghost' | 'primary' = 'ghost') => (
      <Button
        key={action}
        variant={variant}
        onClick={(e) => {
          e.stopPropagation();
          if (action === 'edit') setEdit({ name: p.name, description: p.description ?? '' });
          setActing({ p, action });
        }}
      >
        {text}
      </Button>
    );
    return (
      <span className="row-actions">
        {p.status === 'PENDING_APPROVAL' && [btn('reject', 'Reject'), btn('approve', 'Approve', 'primary')]}
        {['ACTIVE', 'OUT_OF_STOCK', 'INACTIVE'].includes(p.status) && btn('suspend', 'Suspend')}
        {p.status === 'SUSPENDED' && btn('reinstate', 'Reinstate')}
        {btn('edit', 'Edit')}
      </span>
    );
  }

  const a = acting;
  return (
    <>
      <PageHeader title="Products" subtitle="Review new products and act on ones that break the rules." />
      <div className="filters">
        <SearchInput value={values.q} onChange={(v) => set('q', v)} placeholder="Product name" />
        <Select value={values.status} onChange={(v) => set('status', v)} placeholder="Any status" options={['PENDING_APPROVAL', 'ACTIVE', 'OUT_OF_STOCK', 'INACTIVE', 'SUSPENDED']} ariaLabel="Status" />
        {values.shopId && <Button variant="ghost" onClick={() => set('shopId', '')}>Showing one shop ✕</Button>}
      </div>
      <DataTable
        rows={q.data?.data}
        meta={q.data?.meta}
        loading={q.isFetching}
        error={q.error}
        onRetry={() => q.refetch()}
        onPage={(p) => set('page', p)}
        rowKey={(p) => p.id}
        columns={[
          { key: 'img', header: '', width: '56px', render: (p) => (p.images[0] ? <img className="thumb" src={p.images[0].url} alt="" /> : <span className="thumb thumb--empty" aria-hidden="true" />) },
          { key: 'name', header: 'Product', render: (p) => <><strong>{p.name}</strong><br /><span className="muted small">{p.category.name}{p.subcategory ? ` › ${p.subcategory.name}` : ''}</span></> },
          { key: 'shop', header: 'Shop', render: (p) => <button className="link" onClick={() => set('shopId', p.shop.id)}>{p.shop.name}</button> },
          { key: 'price', header: 'Price', align: 'right', render: (p) => money(p.price.amountCents) },
          { key: 'stock', header: 'Stock', align: 'right', render: (p) => `${count(p.stockQuantity)}${p.reservedQuantity ? ` (${count(p.reservedQuantity)} held)` : ''}` },
          { key: 'status', header: 'Status', render: (p) => <><StatusBadge status={p.status} />{p.moderationReason && <div className="muted small">{p.moderationReason}</div>}</> },
          { key: 'added', header: 'Added', render: (p) => dateTime(p.createdAt) },
          { key: 'actions', header: '', align: 'right', render: actionsFor },
        ]}
      />

      {a && a.action === 'approve' && (
        <ActionDialog title={`Approve "${a.p.name}"`} confirmText="Approve" reason="optional" reasonLabel="Note" onConfirm={(note) => api.post(`/admin/products/${a.p.id}/approve`, note ? { note } : {}).then(refresh)} onClose={() => setActing(null)} />
      )}
      {a && ['reject', 'suspend', 'reinstate'].includes(a.action) && (
        <ActionDialog
          title={`${a.action === 'reject' ? 'Reject' : a.action === 'suspend' ? 'Suspend' : 'Reinstate'} "${a.p.name}"`}
          danger={a.action !== 'reinstate'}
          confirmText={a.action === 'reject' ? 'Reject' : a.action === 'suspend' ? 'Suspend' : 'Reinstate'}
          reasonLabel="Reason (the vendor sees it)"
          onConfirm={(reason) => api.post(`/admin/products/${a.p.id}/${a.action}`, { reason }).then(refresh)}
          onClose={() => setActing(null)}
        />
      )}
      {a && a.action === 'edit' && (
        <ActionDialog
          title={`Edit "${a.p.name}"`}
          confirmText="Save"
          extra={
            <>
              <Field label="Name">{(id) => <input id={id} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />}</Field>
              <Field label="Description">{(id) => <textarea id={id} rows={4} value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} />}</Field>
            </>
          }
          onConfirm={(reason) => {
            const body: Record<string, string> = { reason };
            if (edit.name !== a.p.name) body.name = edit.name;
            if (edit.description !== (a.p.description ?? '')) body.description = edit.description;
            return api.patch(`/admin/products/${a.p.id}`, body).then(refresh);
          }}
          onClose={() => setActing(null)}
        />
      )}
    </>
  );
}
