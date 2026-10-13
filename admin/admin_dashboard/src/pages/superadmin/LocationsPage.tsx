import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../api/client';
import { DataTable } from '../../components/DataTable';
import { ActionDialog } from '../../components/Modal';
import { Button, ErrorBox, Field, Loading, PageHeader, SearchInput, StatusBadge } from '../../components/ui';
import { count } from '../../lib/format';

interface SubCounty {
  id: number;
  name: string;
  isActive: boolean;
  hasBoundary: boolean;
}
interface County {
  id: number;
  name: string;
  isActive: boolean;
  hasBoundary: boolean;
  shops: number;
  customers: number;
  subCounties: SubCounty[];
}

type Dialog = { kind: 'county'; c: County; pause?: boolean } | { kind: 'add-sub'; c: County } | { kind: 'sub'; c: County; s: SubCounty } | null;

export function LocationsPage() {
  const qc = useQueryClient();
  const [open, setOpen] = useState<number | null>(null);
  const [search, setSearch] = useState('');
  const [dialog, setDialog] = useState<Dialog>(null);
  const [name, setName] = useState('');
  const [active, setActive] = useState(true);
  const q = useQuery({ queryKey: ['sa-locations'], queryFn: () => api.get<County[]>('/super-admin/locations') });
  const refresh = () => qc.invalidateQueries({ queryKey: ['sa-locations'] });

  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const rows = q.data.filter((c) => !search || c.name.toLowerCase().includes(search.toLowerCase()));
  const expanded = q.data.find((c) => c.id === open);

  return (
    <>
      <PageHeader
        title="Kenya locations"
        subtitle="The 47 counties are fixed by the Constitution. Here you can correct names, pause service in a county, and manage sub-counties. Every change is audited."
      />
      <div className="filters">
        <SearchInput value={search} onChange={setSearch} placeholder="Find a county" />
      </div>
      <DataTable
        rows={rows}
        rowKey={(c) => String(c.id)}
        onRowClick={(c) => setOpen(open === c.id ? null : c.id)}
        columns={[
          { key: 'code', header: 'Code', render: (c) => <span className="mono">{String(c.id).padStart(3, '0')}</span> },
          { key: 'name', header: 'County', render: (c) => <strong>{c.name}</strong> },
          {
            key: 'service',
            header: 'Service',
            render: (c) => <StatusBadge status={c.isActive ? 'ACTIVE' : 'SUSPENDED'} text={c.isActive ? 'Open' : 'Paused'} />,
          },
          { key: 'subs', header: 'Sub-counties', align: 'right', render: (c) => count(c.subCounties.length) },
          { key: 'shops', header: 'Shops', align: 'right', render: (c) => count(c.shops) },
          { key: 'customers', header: 'Customers', align: 'right', render: (c) => count(c.customers) },
          { key: 'map', header: 'Boundary', render: (c) => (c.hasBoundary ? 'Loaded' : <span className="muted">Approximate</span>) },
          {
            key: 'act',
            header: '',
            align: 'right',
            render: (c) => (
              <span className="row-actions" onClick={(e) => e.stopPropagation()}>
                <Button variant="ghost" onClick={() => (setName(c.name), setDialog({ kind: 'county', c }))}>
                  Rename
                </Button>
                <Button variant={c.isActive ? 'ghost' : 'primary'} onClick={() => setDialog({ kind: 'county', c, pause: c.isActive })}>
                  {c.isActive ? 'Pause' : 'Resume'}
                </Button>
              </span>
            ),
          },
        ]}
      />
      <p className="muted small">
        “Approximate” means boundaries are not imported yet, so places are matched to the nearest county headquarters (see the setup guide to import official
        boundaries).
      </p>

      {expanded && (
        <div className="panel">
          <div className="panel__header">
            <h2>{expanded.name}: sub-counties</h2>
            <div className="panel__actions">
              <Button onClick={() => (setName(''), setDialog({ kind: 'add-sub', c: expanded }))}>Add sub-county</Button>
            </div>
          </div>
          <ul className="chips">
            {expanded.subCounties.map((s) => (
              <li key={s.id} className={s.isActive ? 'chip' : 'chip chip--off'}>
                <button className="link" onClick={() => (setName(s.name), setActive(s.isActive), setDialog({ kind: 'sub', c: expanded, s }))}>
                  {s.name}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {dialog?.kind === 'county' && (
        <ActionDialog
          title={dialog.pause === undefined ? `Rename ${dialog.c.name}` : `${dialog.pause ? 'Pause' : 'Resume'} service in ${dialog.c.name}`}
          danger={dialog.pause === true}
          confirmText={dialog.pause === undefined ? 'Save' : dialog.pause ? 'Pause service' : 'Resume service'}
          description={
            dialog.pause
              ? `New addresses, shop searches and checkouts in ${dialog.c.name} will be refused as "outside the service area" until you resume. Orders already placed continue.`
              : undefined
          }
          extra={
            dialog.pause === undefined ? (
              <Field label="Name">{(id) => <input id={id} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
            ) : undefined
          }
          onConfirm={(reason) =>
            api.patch(`/super-admin/counties/${dialog.c.id}`, dialog.pause === undefined ? { name, reason } : { isActive: !dialog.pause, reason }).then(refresh)
          }
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'add-sub' && (
        <ActionDialog
          title={`Add a sub-county to ${dialog.c.name}`}
          confirmText="Add"
          reason="optional"
          extra={<Field label="Name">{(id) => <input id={id} value={name} onChange={(e) => setName(e.target.value)} />}</Field>}
          onConfirm={(reason) => api.post(`/super-admin/counties/${dialog.c.id}/sub-counties`, { name, ...(reason ? { reason } : {}) }).then(refresh)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'sub' && (
        <ActionDialog
          title={`Edit ${dialog.s.name}`}
          confirmText="Save"
          reason="optional"
          extra={
            <>
              <Field label="Name">{(id) => <input id={id} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
              <label className="checkbox">
                <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Shown in the apps
              </label>
            </>
          }
          onConfirm={(reason) => api.patch(`/super-admin/sub-counties/${dialog.s.id}`, { name, isActive: active, ...(reason ? { reason } : {}) }).then(refresh)}
          onClose={() => setDialog(null)}
        />
      )}
    </>
  );
}
