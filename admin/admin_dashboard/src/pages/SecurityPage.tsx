/**
 * Security Center (Section 55): overview tiles, the incident log with triage,
 * and IP address management. Wording follows Section 55.1: events are
 * "suspicious" or a "potential threat"; only a person confirms an incident.
 */

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { api, ApiError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { ChartFrame, ColumnsOverTime } from '../components/charts';
import { DataTable } from '../components/DataTable';
import { ActionDialog, Modal } from '../components/Modal';
import { Button, Card, ErrorBox, Field, KeyValues, Loading, PageHeader, SearchInput, Select, Tabs } from '../components/ui';
import { count, dateTime, label } from '../lib/format';
import { useListParams } from '../lib/useListParams';
import { useLive } from '../realtime/LiveProvider';
import { ProtectionsTab } from './security/ProtectionsTab';
import { TrafficTab } from './security/TrafficTab';

type Severity = 'INFO' | 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
const SEVERITIES: Severity[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'];
const CLASSIFICATIONS: [string, string][] = [
  ['SECURITY_EVENT', 'Security event'],
  ['SUSPICIOUS', 'Suspicious activity'],
  ['POTENTIAL_THREAT', 'Potential threat'],
  ['CONFIRMED_INCIDENT', 'Confirmed incident'],
];
const STATUSES: [string, string][] = [
  ['OPEN', 'Open'],
  ['ACKNOWLEDGED', 'Acknowledged'],
  ['RESOLVED', 'Resolved'],
  ['FALSE_POSITIVE', 'False positive'],
];
const actionText = (a: string | null) => (a ? label(a).replace(/ip/gi, 'IP') : '—');
const classText = (c: string) => CLASSIFICATIONS.find(([k]) => k === c)?.[1] ?? label(c);

interface Overview {
  hours: number;
  status: { level: 'NORMAL' | 'WATCH' | 'ELEVATED' | 'CRITICAL'; label: string };
  openBySeverity: Record<Severity, number>;
  tiles: Record<string, number>;
  hourly: { hour: string; events: number; high: number }[];
  topSources: { ip: string; events: number; worst: Severity; blocked: boolean }[];
  topTypes: { type: string; n: number }[];
  recentIncidents: { id: number; type: string; severity: Severity; classification: string; status: string; ip: string | null; description: string; created_at: string }[];
}
interface SecurityEvent {
  id: number;
  createdAt: string;
  type: string;
  severity: Severity;
  classification: string;
  status: string;
  ip: string | null;
  method: string | null;
  endpoint: string | null;
  account: { id: string; name: string } | null;
  description: string;
  metadata: Record<string, unknown>;
  actionTaken: string | null;
  classifiedBy: string | null;
  resolvedBy: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
  related?: SecurityEvent[];
}
interface IpRule {
  id: string;
  ip: string;
  list: 'BLOCK' | 'ALLOW';
  source: 'MANUAL' | 'AUTOMATIC';
  reason: string;
  expiresAt: string | null;
  createdAt: string;
  createdBy: { id: string; name: string } | null;
  removedAt: string | null;
  removedBy: { id: string; name: string } | null;
  removalReason: string | null;
  active: boolean;
}
interface IpLookup {
  ip: string;
  status: 'NORMAL' | 'BLOCKED' | 'ALLOWED';
  activeRule: IpRule | null;
  rules: IpRule[];
  eventsByType: { type: string; n: number }[];
  recentEvents: { id: number; type: string; severity: Severity; status: string; endpoint: string | null; description: string; created_at: string }[];
  signIns30d: { succeeded: number; failed: number; accounts_tried: number; last_attempt: string | null; accountsRegistered: number };
}

const SEV_TONE: Record<Severity, string> = { CRITICAL: 'bad', HIGH: 'bad', MEDIUM: 'warn', LOW: 'neutral', INFO: 'neutral' };
const SEV_ICON: Record<Severity, string> = { CRITICAL: '‼', HIGH: '!', MEDIUM: '▲', LOW: '•', INFO: 'i' };

/** Severity pill: colour, icon and word (never colour alone). */
export function SeverityBadge({ severity }: { severity: Severity }) {
  return (
    <span className={`badge badge--${SEV_TONE[severity]}`}>
      <span aria-hidden="true">{SEV_ICON[severity]}</span> {label(severity)}
    </span>
  );
}

const LEVEL_TONE = { NORMAL: 'good', WATCH: 'info', ELEVATED: 'bad', CRITICAL: 'bad' } as const;

type Tab = 'overview' | 'traffic' | 'events' | 'ips' | 'protections';

export function SecurityPage() {
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as Tab) || 'overview';
  const qc = useQueryClient();
  const { socket } = useLive();

  // New events arrive live (admin:security room); refresh what is on screen.
  useEffect(() => {
    if (!socket) return undefined;
    let t: number | undefined;
    const onEvent = () => {
      window.clearTimeout(t);
      t = window.setTimeout(() => void qc.invalidateQueries({ queryKey: ['security'] }), 800);
    };
    socket.on('security:event', onEvent);
    return () => {
      window.clearTimeout(t);
      socket.off('security:event', onEvent);
    };
  }, [socket, qc]);

  return (
    <>
      <PageHeader
        title="Security Center"
        subtitle="Suspicious activity, potential threats, blocked addresses, live traffic and the attack shield. Automatic protection only ever blocks temporarily."
      />
      <Tabs<Tab>
        tabs={[
          ['overview', 'Overview'],
          ['traffic', 'Live traffic & shield'],
          ['events', 'Incident log'],
          ['ips', 'IP addresses'],
          ['protections', 'Protections'],
        ]}
        value={tab}
        onChange={(t) => setParams({ tab: t })}
      />
      {tab === 'overview' && <OverviewTab onOpenEvents={(q) => setParams({ tab: 'events', ...q })} onOpenIp={(ip) => setParams({ tab: 'ips', lookup: ip })} />}
      {tab === 'events' && <EventsTab />}
      {tab === 'ips' && <IpTab />}
      {tab === 'traffic' && <TrafficTab onLookupIp={(ip) => setParams({ tab: 'ips', lookup: ip })} />}
      {tab === 'protections' && <ProtectionsTab onOpenEvents={(type) => setParams({ tab: 'events', type })} />}
    </>
  );
}

// ---------------------------------------------------------------------------------------
// Overview (55.1)
// ---------------------------------------------------------------------------------------

function Tile({ title, value, note, onClick }: { title: string; value: number; note?: string; onClick?: () => void }) {
  const body = (
    <>
      <div className="stat__label">{title}</div>
      <div className="stat__value">{count(value)}</div>
      {note && <div className="stat__note muted">{note}</div>}
    </>
  );
  return onClick ? (
    <button type="button" className="stat stat--link" onClick={onClick}>
      {body}
    </button>
  ) : (
    <div className="stat">{body}</div>
  );
}

function OverviewTab({ onOpenEvents, onOpenIp }: { onOpenEvents: (q: Record<string, string>) => void; onOpenIp: (ip: string) => void }) {
  const [hours, setHours] = useState('24');
  const q = useQuery({
    queryKey: ['security', 'overview', hours],
    queryFn: ({ signal }) => api.get<Overview>('/admin/security/overview', { hours }, signal),
    refetchInterval: 60_000,
  });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} onRetry={() => void q.refetch()} />;
  const o = q.data!;
  const t = o.tiles;
  const period = hours === '24' ? 'last 24 hours' : hours === '168' ? 'last 7 days' : `last ${hours} hours`;

  return (
    <>
      <div className={`alert alert--${LEVEL_TONE[o.status.level]} security-status`} role="status">
        <strong>Status: {o.status.label}</strong>
        <span className="muted">
          {' '}
          Open events: {SEVERITIES.filter((s) => o.openBySeverity[s]).map((s) => `${o.openBySeverity[s]} ${label(s).toLowerCase()}`).join(', ') || 'none'}
        </span>
      </div>
      <div className="filters">
        <Select
          value={hours}
          onChange={setHours}
          ariaLabel="Period"
          options={[
            ['1', 'Last hour'],
            ['24', 'Last 24 hours'],
            ['168', 'Last 7 days'],
            ['720', 'Last 30 days'],
          ]}
        />
      </div>
      <div className="stats">
        <Tile title="Active threats" value={t.activeThreats} note="Open potential threats and confirmed incidents" onClick={() => onOpenEvents({ status: 'OPEN', classification: 'POTENTIAL_THREAT' })} />
        <Tile title="Suspicious activity (open)" value={t.suspiciousOpen} note="Waiting for review" onClick={() => onOpenEvents({ status: 'OPEN', classification: 'SUSPICIOUS' })} />
        <Tile title="Blocked IP addresses" value={t.blockedIps} note={`${count(t.blockedAutomatically)} automatic (temporary)`} />
        <Tile title="Confirmed incidents" value={t.confirmedIncidents} note={period} onClick={() => onOpenEvents({ classification: 'CONFIRMED_INCIDENT' })} />
      </div>
      <div className="stats stats--small">
        <Tile title="Suspicious requests" value={t.suspiciousRequests} note={period} />
        <Tile title="Failed sign-ins" value={t.failedLogins} note={`from ${count(t.failedLoginSources)} ${t.failedLoginSources === 1 ? 'address' : 'addresses'}`} />
        <Tile title="Successful sign-ins" value={t.successfulLogins} note={period} />
        <Tile title="Rate-limit events" value={t.rateLimitEvents} note={period} onClick={() => onOpenEvents({ type: 'RATE_LIMIT_EXCEEDED' })} />
        <Tile title="Account lockouts" value={t.accountLockouts} note={period} onClick={() => onOpenEvents({ type: 'ACCOUNT_LOCKOUT' })} />
        <Tile title="API abuse signals" value={t.apiAbuse} note={period} />
        <Tile title="Authentication alerts" value={t.authenticationAlerts} note={period} />
        <Tile title="Admin security events" value={t.adminSecurityEvents} note={period} />
      </div>

      <div className="grid-2">
        <Card title="Events per hour">
          <ChartFrame title="Security events" subtitle={`Per hour, ${period} (Nairobi time)`}>
            <ColumnsOverTime
              data={o.hourly.map((h) => ({ label: h.hour.slice(5).replace('T', ' '), value: h.events }))}
              format={(v) => count(v)}
              valueHeader="Events"
            />
          </ChartFrame>
        </Card>
        <Card title="Most active sources">
          {o.topSources.length === 0 ? (
            <p className="muted">No events with an address in this period.</p>
          ) : (
            <table className="table table--compact">
              <thead>
                <tr>
                  <th>Address</th>
                  <th style={{ textAlign: 'right' }}>Events</th>
                  <th>Worst</th>
                  <th>Blocked</th>
                </tr>
              </thead>
              <tbody>
                {o.topSources.map((s) => (
                  <tr key={s.ip}>
                    <td>
                      <button type="button" className="link mono" onClick={() => onOpenIp(s.ip)}>
                        {s.ip}
                      </button>
                    </td>
                    <td style={{ textAlign: 'right' }}>{count(s.events)}</td>
                    <td>
                      <SeverityBadge severity={s.worst} />
                    </td>
                    <td>{s.blocked ? 'Yes' : 'No'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>

      <div className="grid-2">
        <Card title="Recent medium and higher events">
          {o.recentIncidents.length === 0 ? (
            <p className="muted">Nothing needs attention.</p>
          ) : (
            <ul className="event-list">
              {o.recentIncidents.map((e) => (
                <li key={e.id}>
                  <SeverityBadge severity={e.severity} /> <strong>{label(e.type)}</strong>{' '}
                  <span className="muted small">
                    {classText(e.classification)} · {label(e.status)} · {dateTime(e.created_at)}
                    {e.ip && ` · ${e.ip}`}
                  </span>
                  <div className="small">{e.description}</div>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="Event types">
          {o.topTypes.length === 0 ? (
            <p className="muted">No events in this period.</p>
          ) : (
            <table className="table table--compact">
              <tbody>
                {o.topTypes.map((x) => (
                  <tr key={x.type}>
                    <td>
                      <button type="button" className="link" onClick={() => onOpenEvents({ type: x.type })}>
                        {label(x.type)}
                      </button>
                    </td>
                    <td style={{ textAlign: 'right' }}>{count(x.n)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------------------
// Incident log and triage (55.5)
// ---------------------------------------------------------------------------------------

const EVENT_KEYS = ['severity', 'classification', 'status', 'type', 'ip', 'q'] as const;

function EventsTab() {
  const { values, set, query } = useListParams(EVENT_KEYS);
  const [openId, setOpenId] = useState<number | null>(null);
  const types = useQuery({ queryKey: ['security', 'types'], queryFn: () => api.get<string[]>('/admin/security/events/types') });
  const q = useQuery({
    queryKey: ['security', 'events', query],
    queryFn: ({ signal }) => api.list<SecurityEvent>('/admin/security/events', query, signal),
    placeholderData: keepPreviousData,
  });

  return (
    <>
      <div className="filters">
        <Select value={values.severity} onChange={(v) => set('severity', v)} placeholder="Any severity" ariaLabel="Severity" options={[['CRITICAL,HIGH', 'High and critical'], ...SEVERITIES.map((s) => [s, label(s)] as [string, string])]} />
        <Select value={values.classification} onChange={(v) => set('classification', v)} placeholder="Any classification" ariaLabel="Classification" options={CLASSIFICATIONS} />
        <Select value={values.status} onChange={(v) => set('status', v)} placeholder="Any status" ariaLabel="Status" options={STATUSES} />
        <Select value={values.type} onChange={(v) => set('type', v)} placeholder="Any type" ariaLabel="Type" options={types.data ?? []} />
        <SearchInput value={values.ip} onChange={(v) => set('ip', v)} placeholder="IP address or range" />
        <SearchInput value={values.q} onChange={(v) => set('q', v)} placeholder="Search description or endpoint" />
      </div>
      <DataTable<SecurityEvent>
        rows={q.data?.data}
        meta={q.data?.meta}
        onPage={(p) => set('page', p)}
        loading={q.isFetching}
        error={q.error}
        onRetry={() => void q.refetch()}
        rowKey={(r) => String(r.id)}
        onRowClick={(r) => setOpenId(r.id)}
        empty="No security events match."
        columns={[
          { key: 'at', header: 'When', render: (r) => dateTime(r.createdAt) },
          { key: 'sev', header: 'Severity', render: (r) => <SeverityBadge severity={r.severity} /> },
          { key: 'type', header: 'Event', render: (r) => <>{label(r.type)}<br /><span className="muted small">{classText(r.classification)}</span></> },
          { key: 'src', header: 'Source', render: (r) => <><span className="mono small">{r.ip ?? '—'}</span>{r.endpoint && <><br /><span className="muted small mono">{r.method} {r.endpoint}</span></>}</> },
          { key: 'action', header: 'Action taken', render: (r) => actionText(r.actionTaken) },
          { key: 'status', header: 'Status', render: (r) => label(r.status) },
        ]}
      />
      {openId !== null && <EventModal id={openId} onClose={() => setOpenId(null)} />}
    </>
  );
}

function EventModal({ id, onClose }: { id: number; onClose: () => void }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['security', 'event', id], queryFn: () => api.get<SecurityEvent>(`/admin/security/events/${id}`) });
  const [status, setStatus] = useState('');
  const [classification, setClassification] = useState('');
  const [note, setNote] = useState('');
  const save = useMutation({
    mutationFn: () =>
      api.patch<SecurityEvent>(`/admin/security/events/${id}`, {
        status: status || undefined,
        classification: classification || undefined,
        note: note.trim() || undefined,
      }),
    onSuccess: () => {
      setStatus('');
      setClassification('');
      setNote('');
      void qc.invalidateQueries({ queryKey: ['security'] });
    },
  });
  const e = q.data;
  const closing = status === 'RESOLVED' || status === 'FALSE_POSITIVE';
  const noteError = save.error instanceof ApiError ? save.error.fieldErrors.note : undefined;

  return (
    <Modal title={e ? label(e.type) : 'Security event'} onClose={onClose}>
      {q.isLoading && <Loading />}
      <ErrorBox error={q.error} />
      {e && (
        <>
          <KeyValues
            rows={[
              ['When', dateTime(e.createdAt)],
              ['Severity', <SeverityBadge key="s" severity={e.severity} />],
              ['Classification', classText(e.classification)],
              ['Status', label(e.status)],
              ['Source address', e.ip ? <span className="mono">{e.ip}</span> : null],
              ['Request', e.endpoint ? <span className="mono small">{e.method} {e.endpoint}</span> : null],
              ['Account', e.account?.name],
              ['What happened', e.description],
              ['Action taken', e.actionTaken ? actionText(e.actionTaken) : null],
              ['Details', Object.keys(e.metadata ?? {}).length ? <pre className="json">{JSON.stringify(e.metadata, null, 2)}</pre> : null],
              ['Classified by', e.classifiedBy],
              ['Resolved', e.resolvedAt ? `${dateTime(e.resolvedAt)} by ${e.resolvedBy}` : null],
              ['Resolution note', e.resolutionNote],
            ]}
          />
          {can('security.manage') ? (
            <section className="triage">
              <h3>Triage</h3>
              <p className="muted small">The facts above never change. Only a person can confirm an incident; the change is saved in the audit log.</p>
              <div className="filters">
                <Select value={status} onChange={setStatus} placeholder="Keep status" ariaLabel="New status" options={STATUSES.filter(([k]) => k !== e.status)} />
                <Select
                  value={classification}
                  onChange={setClassification}
                  placeholder="Keep classification"
                  ariaLabel="New classification"
                  options={CLASSIFICATIONS.filter(([k]) => k !== e.classification)}
                />
              </div>
              <Field label={closing ? 'What was found or done (required)' : 'Note (optional)'} error={noteError}>
                {(fid) => <textarea id={fid} rows={2} maxLength={1000} value={note} onChange={(x) => setNote(x.target.value)} />}
              </Field>
              {save.error && !noteError ? <ErrorBox error={save.error} /> : null}
              {save.isSuccess && <div className="alert alert--good">Saved.</div>}
              <Button variant="primary" busy={save.isPending} disabled={(!status && !classification) || (closing && note.trim().length < 3)} onClick={() => save.mutate()}>
                Save triage
              </Button>
            </section>
          ) : (
            <p className="muted small">You can view events. Triage needs the security.manage permission.</p>
          )}
          {e.related && e.related.length > 0 && (
            <>
              <h3>Other events from this address</h3>
              <ul className="event-list">
                {e.related.map((r) => (
                  <li key={r.id}>
                    <SeverityBadge severity={r.severity} /> {label(r.type)} <span className="muted small">· {dateTime(r.createdAt)} · {label(r.status)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------------------------------
// IP management (55.3)
// ---------------------------------------------------------------------------------------

const RULE_KEYS = ['status', 'list', 'q', 'lookup'] as const;

function IpTab() {
  const { can } = useAuth();
  const { values, set, query } = useListParams(RULE_KEYS);
  const [adding, setAdding] = useState<'BLOCK' | 'ALLOW' | null>(null);
  const [removing, setRemoving] = useState<IpRule | null>(null);
  const qc = useQueryClient();
  const { lookup, ...ruleQuery } = query;
  const listQuery = { status: 'ACTIVE', ...ruleQuery };
  const q = useQuery({
    queryKey: ['security', 'rules', listQuery],
    queryFn: ({ signal }) => api.list<IpRule>('/admin/security/ip-rules', listQuery, signal),
    placeholderData: keepPreviousData,
  });

  return (
    <>
      <IpLookupPanel ip={String(lookup ?? '')} onLookup={(ip) => set('lookup', ip)} onRemove={setRemoving} />
      <div className="filters">
        <Select value={values.status || 'ACTIVE'} onChange={(v) => set('status', v)} ariaLabel="Rule status" options={[['ACTIVE', 'Active rules'], ['ENDED', 'Ended rules']]} />
        <Select value={values.list} onChange={(v) => set('list', v)} placeholder="Blocks and allows" ariaLabel="List" options={[['BLOCK', 'Block list'], ['ALLOW', 'Allow list']]} />
        <SearchInput value={values.q} onChange={(v) => set('q', v)} placeholder="Address or reason" />
        {can('security.block_ip') && (
          <>
            <Button variant="danger" onClick={() => setAdding('BLOCK')}>
              Block an address
            </Button>
            <Button onClick={() => setAdding('ALLOW')}>Allow-list an address</Button>
          </>
        )}
      </div>
      <DataTable<IpRule>
        rows={q.data?.data}
        meta={q.data?.meta}
        onPage={(p) => set('page', p)}
        loading={q.isFetching}
        error={q.error}
        onRetry={() => void q.refetch()}
        rowKey={(r) => r.id}
        onRowClick={(r) => set('lookup', r.ip.replace(/\/(32|128)$/, ''))}
        empty="No rules."
        columns={[
          { key: 'ip', header: 'Address', render: (r) => <span className="mono">{r.ip}</span> },
          { key: 'list', header: 'List', render: (r) => <span className={`badge badge--${r.list === 'BLOCK' ? 'bad' : 'good'}`}>{r.list === 'BLOCK' ? '✕ Blocked' : '✓ Allowed'}</span> },
          { key: 'src', header: 'By', render: (r) => (r.source === 'AUTOMATIC' ? 'Automatic protection' : (r.createdBy?.name ?? '—')) },
          { key: 'reason', header: 'Reason', render: (r) => r.reason },
          { key: 'when', header: 'Added', render: (r) => dateTime(r.createdAt) },
          {
            key: 'exp',
            header: 'Ends',
            render: (r) => (r.removedAt ? `Removed ${dateTime(r.removedAt)}${r.removedBy ? ` by ${r.removedBy.name}` : ''}` : r.expiresAt ? dateTime(r.expiresAt) : 'Permanent'),
          },
          {
            key: 'actions',
            header: '',
            render: (r) =>
              r.active && can('security.block_ip') ? (
                <Button
                  variant="ghost"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    setRemoving(r);
                  }}
                >
                  {r.list === 'BLOCK' ? 'Unblock' : 'Remove'}
                </Button>
              ) : null,
          },
        ]}
      />
      {adding && <AddRuleDialog list={adding} initialIp={String(lookup ?? '')} onClose={() => setAdding(null)} />}
      {removing && (
        <ActionDialog
          title={removing.list === 'BLOCK' ? `Unblock ${removing.ip}` : `Remove ${removing.ip} from the allow list`}
          description={removing.list === 'BLOCK' ? 'Requests from this address will be accepted again.' : 'This address will be treated like any other again (it can be rate-limited and blocked).'}
          confirmText={removing.list === 'BLOCK' ? 'Unblock' : 'Remove'}
          onConfirm={async (reason) => {
            await api.del(`/admin/security/ip-rules/${removing.id}`, { reason });
            await qc.invalidateQueries({ queryKey: ['security'] });
          }}
          onClose={() => setRemoving(null)}
        />
      )}
    </>
  );
}

function IpLookupPanel({ ip, onLookup, onRemove }: { ip: string; onLookup: (ip: string) => void; onRemove: (r: IpRule) => void }) {
  const { can } = useAuth();
  const [text, setText] = useState(ip);
  useEffect(() => setText(ip), [ip]);
  const q = useQuery({
    queryKey: ['security', 'ip', ip],
    queryFn: () => api.get<IpLookup>(`/admin/security/ips/${encodeURIComponent(ip)}`),
    enabled: ip.length > 1,
  });
  const d = q.data;
  return (
    <Card
      title="Look up an address"
      actions={
        <form
          className="inline-form"
          onSubmit={(ev) => {
            ev.preventDefault();
            onLookup(text.trim());
          }}
        >
          <input value={text} onChange={(ev) => setText(ev.target.value)} placeholder="e.g. 197.232.10.4" aria-label="IP address" className="mono" />
          <Button type="submit">Look up</Button>
          {ip && (
            <Button type="button" variant="ghost" onClick={() => onLookup('')}>
              Clear
            </Button>
          )}
        </form>
      }
    >
      {!ip && <p className="muted small">See an address's rules, security events and sign-in counts. Which accounts were tried is not shown.</p>}
      {q.isLoading && <Loading />}
      <ErrorBox error={q.error} />
      {d && (
        <>
          <div className="stats stats--small">
            <div className="stat">
              <div className="stat__label">Status</div>
              <div className="stat__value">{d.status === 'BLOCKED' ? 'Blocked' : d.status === 'ALLOWED' ? 'Allow-listed' : 'Normal'}</div>
              {d.activeRule && (
                <div className="stat__note muted">
                  {d.activeRule.expiresAt ? `until ${dateTime(d.activeRule.expiresAt)}` : 'permanent'}
                  {can('security.block_ip') && (
                    <>
                      {' · '}
                      <button type="button" className="link" onClick={() => onRemove(d.activeRule!)}>
                        {d.activeRule.list === 'BLOCK' ? 'unblock' : 'remove'}
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
            <div className="stat">
              <div className="stat__label">Failed sign-ins (30 days)</div>
              <div className="stat__value">{count(d.signIns30d.failed)}</div>
              <div className="stat__note muted">{count(d.signIns30d.accounts_tried)} different accounts</div>
            </div>
            <div className="stat">
              <div className="stat__label">Successful sign-ins (30 days)</div>
              <div className="stat__value">{count(d.signIns30d.succeeded)}</div>
              <div className="stat__note muted">Last attempt {dateTime(d.signIns30d.last_attempt)}</div>
            </div>
            <div className="stat">
              <div className="stat__label">Accounts registered (30 days)</div>
              <div className="stat__value">{count(d.signIns30d.accountsRegistered)}</div>
            </div>
          </div>
          {d.eventsByType.length > 0 && (
            <p className="small">
              <strong>Events:</strong> {d.eventsByType.map((x) => `${label(x.type)} (${x.n})`).join(', ')}
            </p>
          )}
          {d.recentEvents.length > 0 && (
            <ul className="event-list">
              {d.recentEvents.slice(0, 8).map((e) => (
                <li key={e.id}>
                  <SeverityBadge severity={e.severity} /> {label(e.type)}{' '}
                  <span className="muted small">
                    · {dateTime(e.created_at)} · {label(e.status)}
                    {e.endpoint && ` · ${e.endpoint}`}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {d.rules.length > 0 && (
            <p className="small muted">
              Rule history: {d.rules.map((r) => `${r.list === 'BLOCK' ? 'blocked' : 'allowed'} ${dateTime(r.createdAt)} (${r.source === 'AUTOMATIC' ? 'automatic' : r.createdBy?.name})${r.active ? '' : ', ended'}`).join('; ')}
            </p>
          )}
        </>
      )}
    </Card>
  );
}

export function AddRuleDialog({ list, initialIp, onClose }: { list: 'BLOCK' | 'ALLOW'; initialIp: string; onClose: () => void }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const [ip, setIp] = useState(initialIp);
  const [hours, setHours] = useState(list === 'BLOCK' ? '24' : '');
  const permanentAllowed = list === 'ALLOW' || can('security.block_ip_permanent');
  const options: [string, string][] = [
    ['1', '1 hour'],
    ['24', '24 hours'],
    ['168', '7 days'],
    ['720', '30 days'],
    ...(permanentAllowed ? [['', 'Permanent'] as [string, string]] : []),
  ];
  return (
    <ActionDialog
      title={list === 'BLOCK' ? 'Block an address' : 'Allow-list an address'}
      description={
        list === 'BLOCK'
          ? 'Every request from this address (or range) is refused. Ranges wider than /24 (IPv4) or /48 (IPv6) are refused, because they could cut off a whole mobile network.'
          : 'An allow-listed address is never rate-limited or blocked automatically. Use it for trusted offices and partners only.'
      }
      confirmText={list === 'BLOCK' ? 'Block' : 'Allow-list'}
      danger={list === 'BLOCK'}
      extra={
        <>
          <Field label="IP address or range" hint="For example 197.232.10.4 or 197.232.10.0/24">
            {(id) => <input id={id} className="mono" value={ip} onChange={(e) => setIp(e.target.value)} autoComplete="off" />}
          </Field>
          <Field label="How long" hint={list === 'BLOCK' && !permanentAllowed ? 'Permanent blocks need the security.block_ip_permanent permission.' : undefined}>
            {(id) => (
              <select id={id} value={hours} onChange={(e) => setHours(e.target.value)}>
                {options.map(([v, t]) => (
                  <option key={v} value={v}>
                    {t}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </>
      }
      onConfirm={async (reason) => {
        await api.post('/admin/security/ip-rules', { ip: ip.trim(), list, reason, hours: hours ? Number(hours) : null });
        await qc.invalidateQueries({ queryKey: ['security'] });
      }}
      onClose={onClose}
    />
  );
}
