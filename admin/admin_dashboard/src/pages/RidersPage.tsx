import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, openPrivateFile } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { DataTable } from '../components/DataTable';
import { ActionDialog } from '../components/Modal';
import { Button, Card, ErrorBox, Field, KeyValues, Loading, PageHeader, SearchInput, Select, StatusBadge } from '../components/ui';
import { count, dateTime, label } from '../lib/format';
import { useCounties } from '../lib/useCounties';
import { useListParams } from '../lib/useListParams';
import { MapView } from '../components/MapView';

interface RiderRow {
  id: string;
  fullName: string;
  phone: string;
  photoUrl: string | null;
  status: string;
  availability: string;
  vehicle: { type: string; plateNumber: string | null; make: string | null; color: string | null };
  county: string;
  rating: { average: number; count: number };
  registeredAt: string;
}

interface RiderDetail extends RiderRow {
  email: string;
  emailVerified: boolean;
  phoneVerified: boolean;
  nationalId: string;
  drivingLicenceNo: string | null;
  rejectionReason: string | null;
  approvedAt: string | null;
  lastOnlineAt: string | null;
  location: { lat: number; lng: number; recordedAt: string } | null;
  deliveries: { completed: number; cancelled: number; declined: number };
  documents: { id: string; type: string; mimeType: string; reviewStatus: string; uploadedAt: string }[];
}

const FILTERS = ['q', 'status', 'availability', 'countyId'] as const;

export function RidersPage() {
  const navigate = useNavigate();
  const { can } = useAuth();
  const counties = useCounties();
  const { values, set, query } = useListParams(FILTERS);
  const q = useQuery({
    queryKey: ['riders', query],
    queryFn: ({ signal }) => api.list<RiderRow>('/admin/riders', query, signal),
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <PageHeader title="Riders" subtitle="Delivery riders, their verification and current availability." />
      <div className="filters">
        <SearchInput value={values.q} onChange={(v) => set('q', v)} placeholder="Name, phone or plate" />
        <Select value={values.status} onChange={(v) => set('status', v)} placeholder="Any status" options={['PENDING_VERIFICATION', 'ACTIVE', 'INACTIVE', 'SUSPENDED']} ariaLabel="Status" />
        <Select value={values.availability} onChange={(v) => set('availability', v)} placeholder="Any availability" options={['ONLINE', 'ON_DELIVERY', 'OFFLINE']} ariaLabel="Availability" />
        <Select value={values.countyId} onChange={(v) => set('countyId', v)} placeholder="All counties" options={counties} ariaLabel="County" />
      </div>
      <DataTable
        rows={q.data?.data}
        meta={q.data?.meta}
        loading={q.isFetching}
        error={q.error}
        onRetry={() => q.refetch()}
        onPage={(p) => set('page', p)}
        rowKey={(r) => r.id}
        onRowClick={can('riders.approve') ? (r) => navigate(`/riders/${r.id}`) : undefined}
        columns={[
          { key: 'name', header: 'Rider', render: (r) => <strong>{r.fullName}</strong> },
          { key: 'phone', header: 'Phone', render: (r) => r.phone },
          { key: 'vehicle', header: 'Vehicle', render: (r) => `${label(r.vehicle.type)}${r.vehicle.plateNumber ? ` · ${r.vehicle.plateNumber}` : ''}` },
          { key: 'county', header: 'County', render: (r) => r.county },
          { key: 'rating', header: 'Rating', align: 'right', render: (r) => (r.rating.count ? `★ ${r.rating.average.toFixed(1)} (${r.rating.count})` : 'No ratings') },
          { key: 'status', header: 'Status', render: (r) => <StatusBadge status={r.status} /> },
          { key: 'availability', header: 'Now', render: (r) => <StatusBadge status={r.availability} /> },
        ]}
      />
    </>
  );
}

type RiderAction = 'approve' | 'reject' | 'suspend' | 'reactivate' | null;

export function RiderDetailPage() {
  const { id = '' } = useParams();
  const { can } = useAuth();
  const qc = useQueryClient();
  const [action, setAction] = useState<RiderAction>(null);
  const [until, setUntil] = useState('');
  const [docError, setDocError] = useState<unknown>(null);
  const q = useQuery({ queryKey: ['rider', id], queryFn: () => api.get<RiderDetail>(`/admin/riders/${id}`), staleTime: 60_000 });

  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const r = q.data;
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ['rider', id] }), qc.invalidateQueries({ queryKey: ['riders'] })]);
  const post = (path: string, body: object) => api.post(`/admin/riders/${id}/${path}`, body).then(refresh);

  return (
    <>
      <PageHeader
        title={r.fullName}
        subtitle={<Link to="/riders">← All riders</Link>}
        actions={
          <>
            {r.status === 'PENDING_VERIFICATION' && can('riders.approve') && (
              <>
                <Button variant="danger" onClick={() => setAction('reject')}>Reject</Button>
                <Button variant="primary" onClick={() => setAction('approve')}>Approve</Button>
              </>
            )}
            {r.status === 'ACTIVE' && can('users.suspend') && <Button variant="danger" onClick={() => setAction('suspend')}>Suspend</Button>}
            {r.status === 'SUSPENDED' && can('users.suspend') && <Button variant="primary" onClick={() => setAction('reactivate')}>Reactivate</Button>}
          </>
        }
      />
      {r.rejectionReason && r.status !== 'ACTIVE' && <div className="alert alert--bad">Rejected: {r.rejectionReason}</div>}
      <div className="grid-2">
        <Card title="Rider">
          {r.photoUrl && <img className="avatar" src={r.photoUrl} alt={r.fullName} />}
          <KeyValues
            rows={[
              ['Status', <StatusBadge status={r.status} />],
              ['Now', <StatusBadge status={r.availability} />],
              ['Email', <>{r.email} {r.emailVerified ? <StatusBadge status="ACTIVE" text="Verified" /> : <StatusBadge status="PENDING" text="Not verified" />}</>],
              ['Phone', <>{r.phone} {r.phoneVerified ? <StatusBadge status="ACTIVE" text="Verified" /> : <StatusBadge status="PENDING" text="Not verified" />}</>],
              ['National ID', <span className="sensitive">{r.nationalId}</span>],
              ['Driving licence', r.drivingLicenceNo],
              ['County', r.county],
              ['Approved', dateTime(r.approvedAt)],
              ['Last online', dateTime(r.lastOnlineAt)],
            ]}
          />
          <Link to={`/users/${r.id}`}>Open user account →</Link>
        </Card>
        <div className="stack">
          <Card title="Vehicle">
            <KeyValues rows={[['Type', label(r.vehicle.type)], ['Plate', r.vehicle.plateNumber], ['Make', r.vehicle.make], ['Colour', r.vehicle.color]]} />
          </Card>
          <Card title="Performance">
            <KeyValues
              rows={[
                ['Rating', r.rating.count ? `★ ${r.rating.average.toFixed(2)} from ${r.rating.count} ratings` : 'No ratings yet'],
                ['Deliveries completed', count(r.deliveries.completed)],
                ['Handed back / cancelled', count(r.deliveries.cancelled)],
                ['Offers declined', count(r.deliveries.declined)],
              ]}
            />
            <Link to={`/finance?tab=transactions&ownerId=${r.id}&walletType=RIDER`}>Earnings and withdrawals →</Link>
          </Card>
          {r.location && (
            <Card title="Last known position">
              <MapView
                label={`Position of ${r.fullName}`}
                height={260}
                pins={[{ id: r.id, lat: r.location.lat, lng: r.location.lng, kind: 'rider', tone: 'good', title: r.fullName, detail: `At ${dateTime(r.location.recordedAt)}` }]}
              />
              <p>
                <a href={`https://www.openstreetmap.org/?mlat=${r.location.lat}&mlon=${r.location.lng}#map=16/${r.location.lat}/${r.location.lng}`} target="_blank" rel="noreferrer">
                  View on map ↗
                </a>{' '}
                <span className="muted">at {dateTime(r.location.recordedAt)}</span>
              </p>
            </Card>
          )}
        </div>
      </div>
      <Card title="Documents">
        {docError ? <ErrorBox error={docError} /> : null}
        <DataTable
          rows={r.documents}
          rowKey={(d) => d.id}
          empty="No documents uploaded."
          columns={[
            { key: 'type', header: 'Document', render: (d) => label(d.type) },
            { key: 'status', header: 'Review', render: (d) => <StatusBadge status={d.reviewStatus} /> },
            { key: 'uploaded', header: 'Uploaded', render: (d) => dateTime(d.uploadedAt) },
            {
              key: 'open',
              header: '',
              align: 'right',
              render: (d) => (
                <Button variant="ghost" onClick={() => openPrivateFile(`/admin/riders/${id}/documents/${d.id}/file`).catch(setDocError)}>
                  Open ↗
                </Button>
              ),
            },
          ]}
        />
      </Card>

      {action === 'approve' && <ActionDialog title={`Approve ${r.fullName}`} confirmText="Approve" reason="optional" reasonLabel="Note" description="They can go online and receive deliveries." onConfirm={(note) => post('approve', note ? { note } : {})} onClose={() => setAction(null)} />}
      {action === 'reject' && <ActionDialog title={`Reject ${r.fullName}`} danger confirmText="Reject" reasonLabel="Reason (sent to the applicant)" onConfirm={(reason) => post('reject', { reason })} onClose={() => setAction(null)} />}
      {action === 'suspend' && (
        <ActionDialog
          title={`Suspend ${r.fullName}`}
          danger
          confirmText="Suspend"
          description="They are taken offline and receive no new deliveries."
          extra={<Field label="Until (optional)">{(fid) => <input id={fid} type="date" value={until} onChange={(e) => setUntil(e.target.value)} />}</Field>}
          onConfirm={(reason) => post('suspend', { reason, ...(until ? { expiresAt: new Date(`${until}T23:59:00+03:00`).toISOString() } : {}) })}
          onClose={() => setAction(null)}
        />
      )}
      {action === 'reactivate' && <ActionDialog title={`Reactivate ${r.fullName}`} confirmText="Reactivate" onConfirm={(reason) => post('reactivate', { reason })} onClose={() => setAction(null)} />}
    </>
  );
}
