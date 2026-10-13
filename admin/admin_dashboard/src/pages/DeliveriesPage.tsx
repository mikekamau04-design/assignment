import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useOrderLive } from '../realtime/LiveProvider';
import { Link, useNavigate, useParams } from 'react-router';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { DataTable } from '../components/DataTable';
import { ActionDialog } from '../components/Modal';
import { Button, Card, ErrorBox, KeyValues, Loading, PageHeader, Select, StatusBadge } from '../components/ui';
import { dateTime, label, money } from '../lib/format';
import { useListParams } from '../lib/useListParams';
import { MapView } from '../components/MapView';

interface DeliveryRow {
  deliveryId: string;
  orderNumber: string;
  status: string;
  orderStatus: string;
  rider: { id: string; name: string } | string | null;
  county: string;
  createdAt: string;
  assignedAt: string | null;
}

interface DeliveryDetail {
  deliveryId: string;
  orderId: string;
  orderNumber: string;
  status: string;
  orderStatus: string;
  rider: { id: string; name: string; location: { lat: number; lng: number; recordedAt: string } | null } | null;
  routeKm: number;
  feeCents: number;
  riderEarningCents: number;
  codeAttempts: { deliveryPin: number };
  stops: { stopId: string; sequence: number; type: string; status: string; shopName: string | null; location: { lat: number; lng: number } }[];
  assignments: { rider: string; status: string; reason: string | null; assignedBy: string | null; offeredAt: string; respondedAt: string | null; endedAt: string | null }[];
}

interface Candidate {
  id: string;
  fullName: string;
  vehicle: { type: string; plateNumber: string | null };
  rating: { average: number; count: number };
  distanceKm: number;
  acceptanceRate: number;
  score: number;
}

const STATUSES = ['PENDING_ASSIGNMENT', 'OFFERED', 'ASSIGNED', 'EN_ROUTE_TO_PICKUP', 'PICKING_UP', 'ALL_COLLECTED', 'OUT_FOR_DELIVERY', 'DELIVERED', 'FAILED', 'CANCELLED'];
const DONE = ['DELIVERED', 'FAILED', 'CANCELLED'];
const riderName = (r: DeliveryRow['rider']) => (r === null ? '—' : typeof r === 'string' ? r : r.name);

export function DeliveriesPage() {
  const navigate = useNavigate();
  const { values, set, query } = useListParams(['status'] as const);
  const q = useQuery({
    queryKey: ['deliveries', query],
    queryFn: ({ signal }) => api.list<DeliveryRow>('/admin/deliveries', query, signal),
    placeholderData: keepPreviousData,
    refetchInterval: 15_000,
  });
  return (
    <>
      <PageHeader title="Deliveries" subtitle="One rider per order collects from every shop, then delivers. Updates every 15 seconds." />
      <div className="filters">
        <Select value={values.status} onChange={(v) => set('status', v)} placeholder="Active deliveries" options={STATUSES} ariaLabel="Status" />
      </div>
      <DataTable
        rows={q.data?.data}
        meta={q.data?.meta}
        loading={q.isFetching}
        error={q.error}
        onRetry={() => q.refetch()}
        onPage={(p) => set('page', p)}
        rowKey={(d) => d.deliveryId}
        onRowClick={(d) => navigate(`/deliveries/${d.deliveryId}`)}
        columns={[
          { key: 'order', header: 'Order', render: (d) => <strong className="mono">{d.orderNumber}</strong> },
          { key: 'status', header: 'Delivery', render: (d) => <StatusBadge status={d.status} /> },
          { key: 'orderStatus', header: 'Order status', render: (d) => <StatusBadge status={d.orderStatus} /> },
          { key: 'rider', header: 'Rider', render: (d) => riderName(d.rider) },
          { key: 'county', header: 'County', render: (d) => d.county },
          { key: 'created', header: 'Created', render: (d) => dateTime(d.createdAt) },
          { key: 'assigned', header: 'Assigned', render: (d) => dateTime(d.assignedAt) },
        ]}
      />
    </>
  );
}

export function DeliveryDetailPage() {
  const { id = '' } = useParams();
  const { can } = useAuth();
  const qc = useQueryClient();
  const [assigning, setAssigning] = useState<Candidate | null>(null);
  const q = useQuery({ queryKey: ['delivery', id], queryFn: () => api.get<DeliveryDetail>(`/admin/deliveries/${id}`) });
  const [livePos, setLivePos] = useState<{ lat: number; lng: number; recordedAt: string } | null>(null);
  // Live: the rider's position as it moves, and a refresh whenever the delivery changes status.
  useOrderLive(q.data?.orderId, (event, p) => {
    if (event === 'rider:location') setLivePos({ lat: Number(p.lat), lng: Number(p.lng), recordedAt: String(p.recordedAt) });
    else void qc.invalidateQueries({ queryKey: ['delivery', id] });
  });
  const canAssign = can('deliveries.reassign') && q.data !== undefined && !DONE.includes(q.data.status);
  const candidates = useQuery({
    queryKey: ['delivery-candidates', id],
    queryFn: () => api.get<Candidate[]>(`/admin/deliveries/${id}/candidate-riders`, { limit: 10 }),
    enabled: canAssign,
    refetchInterval: 20_000,
  });

  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const d = q.data;

  return (
    <>
      <PageHeader title={`Delivery for ${d.orderNumber}`} subtitle={<><Link to="/deliveries">← All deliveries</Link> · <Link to={`/orders/${d.orderId}`}>Open order</Link></>} />
      <Card title="Map">
        <MapView
          label={`Map of the delivery for ${d.orderNumber}`}
          height={340}
          fitKey={d.deliveryId}
          path={[
            ...((livePos ?? d.rider?.location) ? [livePos ?? d.rider!.location!] : []),
            ...d.stops.filter((st) => st.status !== 'COMPLETED' && st.status !== 'SKIPPED').map((st) => st.location),
          ]}
          pins={[
            ...d.stops.map((st) => ({
              id: st.stopId,
              lat: st.location.lat,
              lng: st.location.lng,
              kind: st.type === 'PICKUP' ? ('pickup' as const) : ('dropoff' as const),
              tone: st.status === 'COMPLETED' ? ('neutral' as const) : st.type === 'PICKUP' ? ('warn' as const) : ('bad' as const),
              badge: String(st.sequence),
              title: st.type === 'PICKUP' ? `${st.sequence}. Collect from ${st.shopName}` : `${st.sequence}. Hand over to the customer`,
              detail: label(st.status),
            })),
            ...((livePos ?? d.rider?.location)
              ? [
                  {
                    id: 'rider',
                    lat: (livePos ?? d.rider!.location!).lat,
                    lng: (livePos ?? d.rider!.location!).lng,
                    kind: 'rider' as const,
                    tone: 'good' as const,
                    title: d.rider?.name ?? 'Rider',
                    detail: `${livePos ? 'Live' : 'Last seen'} ${dateTime((livePos ?? d.rider!.location!).recordedAt)}`,
                  },
                ]
              : []),
          ]}
        />
      </Card>
      <div className="grid-2">
        <Card title="Delivery">
          <KeyValues
            rows={[
              ['Status', <StatusBadge status={d.status} />],
              ['Order status', <StatusBadge status={d.orderStatus} />],
              ['Rider', d.rider ? <Link to={`/riders/${d.rider.id}`}>{d.rider.name}</Link> : 'Not assigned'],
              [
                'Rider position',
                (livePos ?? d.rider?.location) ? (
                  <a
                    href={`https://www.openstreetmap.org/?mlat=${(livePos ?? d.rider!.location!).lat}&mlon=${(livePos ?? d.rider!.location!).lng}#map=16/${(livePos ?? d.rider!.location!).lat}/${(livePos ?? d.rider!.location!).lng}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {dateTime((livePos ?? d.rider!.location!).recordedAt)} ↗ {livePos && <span className="badge badge--good">● live</span>}
                  </a>
                ) : (
                  '—'
                ),
              ],
              ['Route', `${d.routeKm} km`],
              ['Delivery fee', money(d.feeCents)],
              ['Rider earns', money(d.riderEarningCents)],
              ['Wrong PIN attempts', d.codeAttempts.deliveryPin],
            ]}
          />
        </Card>
        <Card title="Stops">
          <ol className="timeline">
            {d.stops.map((s) => (
              <li key={s.stopId}>
                <strong>{s.sequence}.</strong> {s.type === 'PICKUP' ? `Collect from ${s.shopName}` : 'Hand over to the customer'} <StatusBadge status={s.status} />
              </li>
            ))}
          </ol>
        </Card>
      </div>

      {canAssign && (
        <Card title={d.rider ? 'Reassign to another rider' : 'Assign a rider'} actions={<span className="muted small">Ranked by distance, rating and acceptance</span>}>
          <DataTable
            rows={candidates.data}
            loading={candidates.isFetching}
            error={candidates.error}
            rowKey={(c) => c.id}
            empty="No verified rider is online and free nearby right now."
            columns={[
              { key: 'name', header: 'Rider', render: (c) => <strong>{c.fullName}</strong> },
              { key: 'vehicle', header: 'Vehicle', render: (c) => `${label(c.vehicle.type)}${c.vehicle.plateNumber ? ` · ${c.vehicle.plateNumber}` : ''}` },
              { key: 'distance', header: 'Distance', align: 'right', render: (c) => `${c.distanceKm} km` },
              { key: 'rating', header: 'Rating', align: 'right', render: (c) => (c.rating.count ? `★ ${c.rating.average.toFixed(1)}` : 'New') },
              { key: 'accept', header: 'Accepts', align: 'right', render: (c) => `${Math.round(c.acceptanceRate * 100)}%` },
              { key: 'go', header: '', align: 'right', render: (c) => <Button variant="primary" onClick={() => setAssigning(c)}>Assign</Button> },
            ]}
          />
        </Card>
      )}

      <Card title="Offers and assignments">
        <DataTable
          rows={d.assignments}
          rowKey={(a) => `${a.rider}-${a.offeredAt}`}
          empty="No rider has been offered this delivery yet."
          columns={[
            { key: 'rider', header: 'Rider', render: (a) => a.rider },
            { key: 'status', header: 'Outcome', render: (a) => <StatusBadge status={a.status} /> },
            { key: 'by', header: 'Assigned by', render: (a) => a.assignedBy ?? 'Automatic' },
            { key: 'reason', header: 'Reason', render: (a) => a.reason ?? '—' },
            { key: 'offered', header: 'Offered', render: (a) => dateTime(a.offeredAt) },
            { key: 'ended', header: 'Ended', render: (a) => dateTime(a.endedAt) },
          ]}
        />
      </Card>

      {assigning && (
        <ActionDialog
          title={`${d.rider ? 'Reassign' : 'Assign'} to ${assigning.fullName}`}
          confirmText={d.rider ? 'Reassign' : 'Assign'}
          description={d.rider ? `${d.rider.name} is taken off this delivery. Both riders and the customer are notified.` : 'The rider and the customer are notified.'}
          onConfirm={(reason) =>
            api.post(`/admin/deliveries/${id}/assign`, { riderId: assigning.id, reason }).then(() =>
              Promise.all([qc.invalidateQueries({ queryKey: ['delivery', id] }), qc.invalidateQueries({ queryKey: ['delivery-candidates', id] })]),
            )
          }
          onClose={() => setAssigning(null)}
        />
      )}
    </>
  );
}
