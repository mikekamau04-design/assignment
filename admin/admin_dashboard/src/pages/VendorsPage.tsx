import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, openPrivateFile } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { DataTable } from '../components/DataTable';
import { ActionDialog } from '../components/Modal';
import { Button, Card, ErrorBox, Field, KeyValues, Loading, PageHeader, SearchInput, Select, StatusBadge, Tabs } from '../components/ui';
import { dateTime, label } from '../lib/format';
import { useCounties } from '../lib/useCounties';
import { useListParams } from '../lib/useListParams';
import { MapView } from '../components/MapView';

interface VendorRow {
  id: string;
  status: string;
  owner: { fullName: string; email: string; phone: string; emailVerified: boolean };
  shop: { id: string; name: string; slug: string; category: string; county: string };
  branches?: { total: number; pending: number };
  registeredAt: string;
}

interface VendorDetail {
  id: string;
  status: string;
  rejectionReason: string | null;
  approvedAt: string | null;
  owner: VendorRow['owner'] & { phoneVerified: boolean; nationalId: string; kraPin: string | null; businessRegNo: string | null };
  shop: {
    id: string;
    name: string;
    slug: string;
    description: string | null;
    category: string;
    location: { lat: number; lng: number };
    county: string;
    subCounty: string | null;
    address: string;
    logoUrl: string | null;
  };
  documents: { id: string; type: string; mimeType: string; sizeBytes: number; reviewStatus: string; uploadedAt: string }[];
  branches?: Branch[];
}

/** One of the vendor's shops (one account can run several, e.g. Naivas Westlands and Naivas Nakuru). */
interface Branch {
  id: string;
  name: string;
  approvalStatus: 'PENDING' | 'APPROVED' | 'REJECTED';
  approvalNote: string | null;
  county: string;
  subCounty: string | null;
  category: string;
  address: string;
  isOpen: boolean;
  location?: { lat: number; lng: number };
  createdAt: string;
}

interface Relocation {
  id: string;
  status: string;
  shop: { id: string; name: string };
  reason: string;
  current: { address: string; location: { lat: number; lng: number } };
  requested: { address: string; county: string; location: { lat: number; lng: number } };
  moveKm: number;
  requestedAt: string;
  reviewNote: string | null;
}

const FILTERS = ['q', 'status', 'countyId'] as const;
const mapLink = (l: { lat: number; lng: number }) => `https://www.openstreetmap.org/?mlat=${l.lat}&mlon=${l.lng}#map=17/${l.lat}/${l.lng}`;

export function VendorsPage() {
  const navigate = useNavigate();
  const { can } = useAuth();
  const counties = useCounties();
  const { values, set, query } = useListParams(FILTERS);
  const q = useQuery({
    queryKey: ['vendors', query],
    queryFn: ({ signal }) => api.list<VendorRow>('/admin/vendors', query, signal),
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <PageHeader
        title="Vendors"
        subtitle="Shops and their owners. Open a vendor to review their application."
        actions={
          can('vendors.edit') && (
            <Link className="btn btn--secondary" to="/vendors/relocations">
              Shop moves
            </Link>
          )
        }
      />
      <div className="filters">
        <SearchInput value={values.q} onChange={(v) => set('q', v)} placeholder="Shop, owner or email" />
        <Select
          value={values.status}
          onChange={(v) => set('status', v)}
          placeholder="Any status"
          options={['PENDING_APPROVAL', 'ACTIVE', 'REJECTED', 'SUSPENDED', 'INACTIVE']}
          ariaLabel="Status"
        />
        <Select value={values.countyId} onChange={(v) => set('countyId', v)} placeholder="All counties" options={counties} ariaLabel="County" />
      </div>
      <DataTable
        rows={q.data?.data}
        meta={q.data?.meta}
        loading={q.isFetching}
        error={q.error}
        onRetry={() => q.refetch()}
        onPage={(p) => set('page', p)}
        rowKey={(v) => v.id}
        onRowClick={can('vendors.approve') ? (v) => navigate(`/vendors/${v.id}`) : undefined}
        columns={[
          {
            key: 'shop',
            header: 'Shop',
            render: (v) => (
              <>
                <strong>{v.shop.name}</strong>
                {v.branches && v.branches.total > 1 ? <div className="muted small">{v.branches.total} branches</div> : null}
                {v.branches?.pending ? <div className="small">{v.branches.pending} branch waiting for approval</div> : null}
              </>
            ),
          },
          { key: 'category', header: 'Category', render: (v) => v.shop.category },
          { key: 'county', header: 'County', render: (v) => v.shop.county },
          { key: 'owner', header: 'Owner', render: (v) => v.owner.fullName },
          {
            key: 'contact',
            header: 'Contact',
            render: (v) => (
              <>
                {v.owner.email}
                <br />
                <span className="muted">{v.owner.phone}</span>
              </>
            ),
          },
          { key: 'status', header: 'Status', render: (v) => <StatusBadge status={v.status} /> },
          { key: 'registered', header: 'Registered', render: (v) => dateTime(v.registeredAt) },
        ]}
      />
    </>
  );
}

type VendorAction = 'approve' | 'reject' | 'suspend' | 'reactivate' | null;

export function VendorDetailPage() {
  const { id = '' } = useParams();
  const { can } = useAuth();
  const qc = useQueryClient();
  const [action, setAction] = useState<VendorAction>(null);
  const [until, setUntil] = useState('');
  const [docError, setDocError] = useState<unknown>(null);
  const [branchDecision, setBranchDecision] = useState<{ branch: Branch; decision: 'APPROVE' | 'REJECT' } | null>(null);
  // Viewing the application decrypts the National ID; the backend audits every view.
  const q = useQuery({ queryKey: ['vendor', id], queryFn: () => api.get<VendorDetail>(`/admin/vendors/${id}`), staleTime: 60_000 });

  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const v = q.data;
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ['vendor', id] }), qc.invalidateQueries({ queryKey: ['vendors'] })]);
  const post = (path: string, body: object) => api.post(`/admin/vendors/${id}/${path}`, body).then(refresh);

  return (
    <>
      <PageHeader
        title={v.shop.name}
        subtitle={<Link to="/vendors">← All vendors</Link>}
        actions={
          <>
            {v.status === 'PENDING_APPROVAL' && can('vendors.approve') && (
              <>
                <Button variant="danger" onClick={() => setAction('reject')}>
                  Reject
                </Button>
                <Button variant="primary" onClick={() => setAction('approve')}>
                  Approve
                </Button>
              </>
            )}
            {v.status === 'ACTIVE' && can('users.suspend') && (
              <Button variant="danger" onClick={() => setAction('suspend')}>
                Suspend
              </Button>
            )}
            {v.status === 'SUSPENDED' && can('users.suspend') && (
              <Button variant="primary" onClick={() => setAction('reactivate')}>
                Reactivate
              </Button>
            )}
          </>
        }
      />
      {v.status === 'REJECTED' && v.rejectionReason && <div className="alert alert--bad">Rejected: {v.rejectionReason}</div>}

      <div className="grid-2">
        <Card title="Shop">
          {v.shop.logoUrl && <img className="logo" src={v.shop.logoUrl} alt={`${v.shop.name} logo`} />}
          <KeyValues
            rows={[
              ['Status', <StatusBadge status={v.status} />],
              ['Category', v.shop.category],
              ['Description', v.shop.description],
              ['Address', v.shop.address],
              ['County', [v.shop.subCounty, v.shop.county].filter(Boolean).join(', ')],
              [
                'Location',
                <a href={mapLink(v.shop.location)} target="_blank" rel="noreferrer">
                  View on map ↗
                </a>,
              ],
              ['Approved', dateTime(v.approvedAt)],
            ]}
          />
        </Card>
        <Card title="Owner">
          <KeyValues
            rows={[
              ['Name', v.owner.fullName],
              [
                'Email',
                <>
                  {v.owner.email}{' '}
                  {v.owner.emailVerified ? <StatusBadge status="ACTIVE" text="Verified" /> : <StatusBadge status="PENDING" text="Not verified" />}
                </>,
              ],
              [
                'Phone',
                <>
                  {v.owner.phone}{' '}
                  {v.owner.phoneVerified ? <StatusBadge status="ACTIVE" text="Verified" /> : <StatusBadge status="PENDING" text="Not verified" />}
                </>,
              ],
              ['National ID', <span className="sensitive">{v.owner.nationalId}</span>],
              ['KRA PIN', v.owner.kraPin],
              ['Business reg. no.', v.owner.businessRegNo],
            ]}
          />
          <p className="muted small">Opening this page and each document is recorded in the audit log.</p>
          <Link to={`/users/${v.id}`}>Open user account →</Link>
        </Card>
      </div>

      <Card title={(v.branches?.length ?? 0) > 1 ? 'Where the branches are' : 'Where the shop is'}>
        <MapView
          label={`Map of ${v.shop.name}`}
          height={300}
          pins={
            (v.branches ?? []).some((b) => b.location)
              ? (v.branches ?? [])
                  .filter((b) => b.location)
                  .map((b) => ({
                    id: b.id,
                    lat: b.location!.lat,
                    lng: b.location!.lng,
                    kind: 'shop' as const,
                    tone: b.approvalStatus === 'APPROVED' ? ('good' as const) : b.approvalStatus === 'PENDING' ? ('warn' as const) : ('bad' as const),
                    title: b.name,
                    detail: `${b.address} · ${b.approvalStatus === 'APPROVED' ? 'Approved' : b.approvalStatus === 'PENDING' ? 'Waiting for approval' : 'Not approved'}`,
                  }))
              : [{ id: v.shop.id, lat: v.shop.location.lat, lng: v.shop.location.lng, kind: 'shop' as const, tone: 'good' as const, title: v.shop.name, detail: v.shop.address }]
          }
        />
      </Card>
      {(v.branches?.length ?? 0) > 1 && (
        <Card title={`Branches (${v.branches!.length})`}>
          <DataTable<Branch>
            rows={v.branches}
            rowKey={(b) => b.id}
            columns={[
              { key: 'name', header: 'Branch', render: (b) => <strong>{b.name}</strong> },
              { key: 'where', header: 'Where', render: (b) => `${[b.subCounty, b.county].filter(Boolean).join(', ')} · ${b.address}` },
              { key: 'category', header: 'Sells', render: (b) => b.category },
              {
                key: 'status',
                header: 'Approval',
                render: (b) => <StatusBadge status={b.approvalStatus} text={b.approvalStatus === 'PENDING' ? 'Waiting' : undefined} />,
              },
              {
                key: 'actions',
                header: '',
                render: (b) =>
                  b.approvalStatus === 'PENDING' && can('vendors.approve') ? (
                    <span className="row-actions">
                      <Button onClick={() => setBranchDecision({ branch: b, decision: 'APPROVE' })}>Approve</Button>
                      <Button variant="danger" onClick={() => setBranchDecision({ branch: b, decision: 'REJECT' })}>
                        Reject
                      </Button>
                    </span>
                  ) : b.approvalNote ? (
                    <span className="muted small">{b.approvalNote}</span>
                  ) : null,
              },
            ]}
          />
        </Card>
      )}
      {branchDecision && (
        <ActionDialog
          title={`${branchDecision.decision === 'APPROVE' ? 'Approve' : 'Reject'} ${branchDecision.branch.name}`}
          confirmText={branchDecision.decision === 'APPROVE' ? 'Approve branch' : 'Reject branch'}
          danger={branchDecision.decision === 'REJECT'}
          reason={branchDecision.decision === 'APPROVE' ? 'optional' : 'required'}
          reasonLabel={branchDecision.decision === 'APPROVE' ? 'Note' : 'Reason (sent to the vendor)'}
          description={
            branchDecision.decision === 'APPROVE'
              ? 'Customers can then find this branch, and the vendor can open it for orders. Its location is locked.'
              : 'The branch stays hidden from customers.'
          }
          onConfirm={(note) =>
            api.post(`/admin/shops/${branchDecision.branch.id}/branch-decision`, { decision: branchDecision.decision, note: note || undefined }).then(refresh)
          }
          onClose={() => setBranchDecision(null)}
        />
      )}

      <Card title="Documents">
        {docError ? <ErrorBox error={docError} /> : null}
        <DataTable
          rows={v.documents}
          rowKey={(d) => d.id}
          empty="No documents uploaded."
          columns={[
            { key: 'type', header: 'Document', render: (d) => label(d.type) },
            { key: 'format', header: 'Format', render: (d) => (d.mimeType === 'application/pdf' ? 'PDF' : 'Image') },
            { key: 'size', header: 'Size', render: (d) => `${Math.round(d.sizeBytes / 1024)} KB` },
            { key: 'status', header: 'Review', render: (d) => <StatusBadge status={d.reviewStatus} /> },
            { key: 'uploaded', header: 'Uploaded', render: (d) => dateTime(d.uploadedAt) },
            {
              key: 'open',
              header: '',
              align: 'right',
              render: (d) => (
                <Button variant="ghost" onClick={() => openPrivateFile(`/admin/vendors/${id}/documents/${d.id}/file`).catch(setDocError)}>
                  Open ↗
                </Button>
              ),
            },
          ]}
        />
      </Card>

      <p>
        <Link to={`/products?shopId=${v.shop.id}`}>Products</Link> · <Link to={`/orders?shopId=${v.shop.id}`}>Orders</Link> ·{' '}
        <Link to={`/finance?tab=transactions&ownerId=${v.id}&walletType=VENDOR`}>Transactions</Link>
      </p>

      {action === 'approve' && (
        <ActionDialog
          title={`Approve ${v.shop.name}`}
          confirmText="Approve"
          reason="optional"
          reasonLabel="Note"
          description="The shop goes live and the owner is told by email."
          onConfirm={(note) => post('approve', note ? { note } : {})}
          onClose={() => setAction(null)}
        />
      )}
      {action === 'reject' && (
        <ActionDialog
          title={`Reject ${v.shop.name}`}
          danger
          confirmText="Reject"
          reasonLabel="Reason (sent to the applicant)"
          onConfirm={(reason) => post('reject', { reason })}
          onClose={() => setAction(null)}
        />
      )}
      {action === 'suspend' && (
        <ActionDialog
          title={`Suspend ${v.shop.name}`}
          danger
          confirmText="Suspend"
          description="The shop is closed and hidden from customers. Orders already placed continue."
          extra={<Field label="Until (optional)">{(fid) => <input id={fid} type="date" value={until} onChange={(e) => setUntil(e.target.value)} />}</Field>}
          onConfirm={(reason) => post('suspend', { reason, ...(until ? { expiresAt: new Date(`${until}T23:59:00+03:00`).toISOString() } : {}) })}
          onClose={() => setAction(null)}
        />
      )}
      {action === 'reactivate' && (
        <ActionDialog
          title={`Reactivate ${v.shop.name}`}
          confirmText="Reactivate"
          description="The vendor can open the shop again."
          onConfirm={(reason) => post('reactivate', { reason })}
          onClose={() => setAction(null)}
        />
      )}
    </>
  );
}

export function RelocationsPage() {
  const qc = useQueryClient();
  const [status, setStatus] = useState<'PENDING' | 'APPROVED' | 'REJECTED'>('PENDING');
  const [deciding, setDeciding] = useState<{ r: Relocation; approve: boolean } | null>(null);
  const q = useQuery({ queryKey: ['relocations', status], queryFn: () => api.get<Relocation[]>('/admin/shop-location-requests', { status }) });
  return (
    <>
      <PageHeader
        title="Shop moves"
        subtitle={
          <>
            <Link to="/vendors">← Vendors</Link> · A shop's location only changes with admin approval, so customers' 50 km radius stays honest.
          </>
        }
      />
      <Tabs
        tabs={[
          ['PENDING', 'Waiting'],
          ['APPROVED', 'Approved'],
          ['REJECTED', 'Rejected'],
        ]}
        value={status}
        onChange={setStatus}
      />
      <DataTable
        rows={q.data}
        loading={q.isFetching}
        error={q.error}
        onRetry={() => q.refetch()}
        rowKey={(r) => r.id}
        empty="No requests."
        columns={[
          { key: 'shop', header: 'Shop', render: (r) => <strong>{r.shop.name}</strong> },
          {
            key: 'from',
            header: 'From',
            render: (r) => (
              <a href={mapLink(r.current.location)} target="_blank" rel="noreferrer">
                {r.current.address} ↗
              </a>
            ),
          },
          {
            key: 'to',
            header: 'To',
            render: (r) => (
              <a href={mapLink(r.requested.location)} target="_blank" rel="noreferrer">
                {r.requested.address}, {r.requested.county} ↗
              </a>
            ),
          },
          { key: 'km', header: 'Distance', align: 'right', render: (r) => `${r.moveKm} km` },
          { key: 'reason', header: 'Reason', render: (r) => r.reason },
          { key: 'when', header: 'Requested', render: (r) => dateTime(r.requestedAt) },
          {
            key: 'decide',
            header: '',
            align: 'right',
            render: (r) =>
              r.status === 'PENDING' ? (
                <span className="row-actions">
                  <Button variant="ghost" onClick={() => setDeciding({ r, approve: false })}>
                    Reject
                  </Button>
                  <Button variant="primary" onClick={() => setDeciding({ r, approve: true })}>
                    Approve
                  </Button>
                </span>
              ) : (
                <span className="muted">{r.reviewNote}</span>
              ),
          },
        ]}
      />
      {deciding && (
        <ActionDialog
          title={`${deciding.approve ? 'Approve' : 'Reject'} the move of ${deciding.r.shop.name}`}
          danger={!deciding.approve}
          confirmText={deciding.approve ? 'Approve move' : 'Reject'}
          reason="optional"
          reasonLabel="Note to the vendor"
          onConfirm={(note) =>
            api
              .post(`/admin/shop-location-requests/${deciding.r.id}/decide`, { approve: deciding.approve, ...(note ? { note } : {}) })
              .then(() => qc.invalidateQueries({ queryKey: ['relocations'] }))
          }
          onClose={() => setDeciding(null)}
        />
      )}
    </>
  );
}
