import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useOrderLive } from '../realtime/LiveProvider';
import { Link, useNavigate, useParams } from 'react-router';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { DataTable } from '../components/DataTable';
import { ActionDialog } from '../components/Modal';
import { Button, Card, ErrorBox, KeyValues, Loading, PageHeader, SearchInput, Select, StatusBadge } from '../components/ui';
import { dateTime, label, money, percentFromBps } from '../lib/format';
import { useCounties } from '../lib/useCounties';
import { useListParams } from '../lib/useListParams';

export const ORDER_STATUSES = [
  'PENDING_PAYMENT', 'PAYMENT_CONFIRMED', 'ORDER_CONFIRMED', 'VENDOR_PREPARING', 'READY_FOR_PICKUP', 'RIDER_ASSIGNED',
  'RIDER_GOING_TO_VENDOR', 'PICKING_UP', 'ALL_ITEMS_COLLECTED', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED', 'FAILED',
  'REFUNDED', 'DISPUTED',
];

interface OrderRow {
  id: string;
  orderNumber: string;
  status: string;
  paymentStatus: string;
  totalCents: number;
  customer: string;
  county: string;
  shopCount: number;
  placedAt: string;
}

interface OrderDetail {
  id: string;
  orderNumber: string;
  status: string;
  paymentStatus: string;
  placedAt: string;
  paymentDueAt: string | null;
  totals: { itemsSubtotalCents: number; deliveryFeeCents: number; serviceFeeCents: number; discountCents: number; totalCents: number };
  delivery: { address: string; instructions: string | null; status: string; distanceKm: number; stops: { sequence: number; type: string; status: string; shopName: string | null }[] } | null;
  shops: {
    orderVendorId: string;
    shop: { id: string; name: string };
    status: string;
    subtotalCents: number;
    items: { id: string; name: string; unitPriceCents: number; quantity: number; lineTotalCents: number }[];
    rejectionReason: string | null;
    commissionBps: number;
    commissionCents: number;
    vendorPayoutCents: number;
  }[];
  timeline: { status: string; by: string; note: string | null; at: string }[];
  cancelledAt: string | null;
  cancelReason: string | null;
  customer: { id: string; fullName: string; phone: string };
  deliveryId: string | null;
}

const FILTERS = ['q', 'status', 'countyId', 'shopId', 'from', 'to'] as const;
const TERMINAL = ['DELIVERED', 'CANCELLED', 'FAILED', 'REFUNDED'];

export function OrdersPage() {
  const navigate = useNavigate();
  const counties = useCounties();
  const { values, set, query } = useListParams(FILTERS);
  const q = useQuery({
    queryKey: ['orders', query],
    queryFn: ({ signal }) => api.list<OrderRow>('/admin/orders', query, signal),
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
  });
  return (
    <>
      <PageHeader title="Orders" subtitle="Every checkout. One order can include several shops." />
      <div className="filters">
        <SearchInput value={values.q} onChange={(v) => set('q', v)} placeholder="Order number or customer" />
        <Select value={values.status} onChange={(v) => set('status', v)} placeholder="Any status" options={ORDER_STATUSES} ariaLabel="Status" />
        <Select value={values.countyId} onChange={(v) => set('countyId', v)} placeholder="All counties" options={counties} ariaLabel="County" />
        <label className="inline-field">From <input type="date" value={values.from} onChange={(e) => set('from', e.target.value)} /></label>
        <label className="inline-field">To <input type="date" value={values.to} onChange={(e) => set('to', e.target.value)} /></label>
        {values.shopId && <Button variant="ghost" onClick={() => set('shopId', '')}>Showing one shop ✕</Button>}
      </div>
      <DataTable
        rows={q.data?.data}
        meta={q.data?.meta}
        loading={q.isFetching}
        error={q.error}
        onRetry={() => q.refetch()}
        onPage={(p) => set('page', p)}
        rowKey={(o) => o.id}
        onRowClick={(o) => navigate(`/orders/${o.id}`)}
        columns={[
          { key: 'no', header: 'Order', render: (o) => <strong className="mono">{o.orderNumber}</strong> },
          { key: 'placed', header: 'Placed', render: (o) => dateTime(o.placedAt) },
          { key: 'customer', header: 'Customer', render: (o) => o.customer },
          { key: 'county', header: 'County', render: (o) => o.county },
          { key: 'shops', header: 'Shops', align: 'right', render: (o) => o.shopCount },
          { key: 'total', header: 'Total', align: 'right', render: (o) => money(o.totalCents) },
          { key: 'payment', header: 'Payment', render: (o) => <StatusBadge status={o.paymentStatus} /> },
          { key: 'status', header: 'Status', render: (o) => <StatusBadge status={o.status} /> },
        ]}
      />
    </>
  );
}

export function OrderDetailPage() {
  const { id = '' } = useParams();
  const { can } = useAuth();
  const qc = useQueryClient();
  const [cancelling, setCancelling] = useState(false);
  const q = useQuery({ queryKey: ['order', id], queryFn: () => api.get<OrderDetail>(`/admin/orders/${id}`) });
  // Live: the page refreshes as the order moves through its steps.
  useOrderLive(id, (event) => event === 'order:status' && void qc.invalidateQueries({ queryKey: ['order', id] }));

  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const o = q.data;

  return (
    <>
      <PageHeader
        title={`Order ${o.orderNumber}`}
        subtitle={<Link to="/orders">← All orders</Link>}
        actions={
          <>
            {can('transactions.view') && <Link className="btn btn--secondary" to={`/finance?tab=payments&q=${o.orderNumber}`}>Payments</Link>}
            {o.deliveryId && <Link className="btn btn--secondary" to={`/deliveries/${o.deliveryId}`}>Delivery</Link>}
            {can('orders.manage') && !TERMINAL.includes(o.status) && (
              <Button variant="danger" onClick={() => setCancelling(true)}>Cancel order</Button>
            )}
          </>
        }
      />
      {o.cancelReason && <div className="alert alert--bad">Cancelled {dateTime(o.cancelledAt)}: {o.cancelReason}</div>}

      <div className="grid-2">
        <Card title="Summary">
          <KeyValues
            rows={[
              ['Status', <StatusBadge status={o.status} />],
              ['Payment', <StatusBadge status={o.paymentStatus} />],
              ['Placed', dateTime(o.placedAt)],
              ['Customer', <Link to={`/users/${o.customer.id}`}>{o.customer.fullName}</Link>],
              ['Customer phone', o.customer.phone],
              ['Deliver to', o.delivery?.address],
              ['Instructions', o.delivery?.instructions],
              ['Route', o.delivery ? `${o.delivery.distanceKm} km` : '—'],
            ]}
          />
        </Card>
        <Card title="Money">
          <KeyValues
            rows={[
              ['Items', money(o.totals.itemsSubtotalCents)],
              ['Delivery fee', money(o.totals.deliveryFeeCents)],
              ['Service fee', money(o.totals.serviceFeeCents)],
              ['Discount', money(o.totals.discountCents)],
              ['Total paid by customer', <strong>{money(o.totals.totalCents)}</strong>],
            ]}
          />
          <p className="muted small">Commission rates were fixed when the order was placed and never change afterwards.</p>
        </Card>
      </div>

      {o.shops.map((s) => (
        <Card key={s.orderVendorId} title={<>{s.shop.name} <StatusBadge status={s.status} /></>} actions={<span className="muted small">Commission {percentFromBps(s.commissionBps)} = {money(s.commissionCents)} · vendor gets {money(s.vendorPayoutCents)}</span>}>
          {s.rejectionReason && <div className="alert alert--bad">{s.rejectionReason}</div>}
          <DataTable
            rows={s.items}
            rowKey={(i) => i.id}
            columns={[
              { key: 'name', header: 'Item', render: (i) => i.name },
              { key: 'qty', header: 'Qty', align: 'right', render: (i) => i.quantity },
              { key: 'price', header: 'Unit price', align: 'right', render: (i) => money(i.unitPriceCents) },
              { key: 'total', header: 'Line total', align: 'right', render: (i) => money(i.lineTotalCents) },
            ]}
          />
        </Card>
      ))}

      <Card title="Timeline">
        <ol className="timeline">
          {o.timeline.map((t, i) => (
            <li key={i}>
              <span className="timeline__time">{dateTime(t.at)}</span> <StatusBadge status={t.status} /> <span className="muted">by {label(t.by)}</span>
              {t.note && <div className="timeline__note">{t.note}</div>}
            </li>
          ))}
        </ol>
      </Card>

      {cancelling && (
        <ActionDialog
          title={`Cancel order ${o.orderNumber}`}
          danger
          confirmText="Cancel order"
          reasonLabel="Reason (the customer and shops see it)"
          description={o.paymentStatus === 'SUCCESSFUL' ? 'The customer has paid: their money is refunded automatically to M-Pesa.' : undefined}
          onConfirm={(reason) => api.post(`/admin/orders/${id}/cancel`, { reason }).then(() => qc.invalidateQueries({ queryKey: ['order', id] }))}
          onClose={() => setCancelling(false)}
        />
      )}
    </>
  );
}
