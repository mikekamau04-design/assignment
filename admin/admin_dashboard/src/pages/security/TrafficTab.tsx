/**
 * Security Center → Live traffic: the attack shield (level, why, what it does, who can
 * change it), what is hitting the API right now, and the busiest addresses and endpoints,
 * with one-click blocking. Refreshes every 5 seconds; shield changes arrive live.
 */

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import { AreaOverTime, ChartFrame, ColumnsOverTime } from '../../components/charts';
import { DataTable } from '../../components/DataTable';
import { ActionDialog } from '../../components/Modal';
import { Button, Card, ErrorBox, Loading, Select } from '../../components/ui';
import { count, dateTime } from '../../lib/format';
import { useLive } from '../../realtime/LiveProvider';
import { AddRuleDialog } from '../SecurityPage';

type Level = 'NORMAL' | 'ELEVATED' | 'UNDER_ATTACK';
type Mode = 'AUTO' | Level;

export interface ShieldStatus {
  mode: Mode;
  level: Level;
  label: string;
  since: string;
  reason: string;
  effects: string[];
  levels: { level: Level; label: string; effects: string[] }[];
  signals: {
    requestsLastMinute: number;
    normalPerMinute: number | null;
    surgeRatio: number | null;
    refusedOverloaded: number;
    rateLimited: number;
    attackSignatures: number;
    blockedAddresses: number;
    eventLoopDelayMs: number;
  };
  pauseSignupsUnderAttack: boolean;
}
interface TrafficBucket {
  t: number;
  total: number;
  s2xx: number;
  s3xx: number;
  s4xx: number;
  s5xx: number;
  blocked: number;
  limited: number;
  shed: number;
  attack: number;
  ms: number;
  slowest: number;
}
interface Traffic {
  at: string;
  servers: { instance: string; at: string; inFlight: number; peakInFlight: number; eventLoopDelayMs: number }[];
  perSecond: TrafficBucket[];
  perMinute: TrafficBucket[];
  lastMinute: TrafficBucket;
  topAddresses: { ip: string; requests: number; refused: number; lastPath: string | null }[];
  topEndpoints: { route: string; requests: number; serverErrors: number; avgMs: number }[];
}

const LEVEL_ALERT: Record<Level, string> = { NORMAL: 'alert--good', ELEVATED: 'alert--warn', UNDER_ATTACK: 'alert--bad' };
const LEVEL_ICON: Record<Level, string> = { NORMAL: '✓', ELEVATED: '!', UNDER_ATTACK: '‼' };
const MODE_TEXT: Record<Mode, string> = {
  AUTO: 'Automatic (follows live traffic)',
  NORMAL: 'Fixed: Normal',
  ELEVATED: 'Fixed: Elevated',
  UNDER_ATTACK: 'Fixed: Under attack',
};
const refused = (b: TrafficBucket) => b.blocked + b.limited + b.shed + b.attack;
const clock = (t: number, unit: 's' | 'm') =>
  new Date(unit === 's' ? t * 1000 : t * 60_000).toLocaleTimeString('en-GB', {
    timeZone: 'Africa/Nairobi',
    hour: '2-digit',
    minute: '2-digit',
    ...(unit === 's' ? { second: '2-digit' } : {}),
  });

function Stat({ title, value, note, tone }: { title: string; value: string; note?: string; tone?: 'bad' | 'warn' }) {
  return (
    <div className={`stat ${tone ? `stat--${tone}` : ''}`}>
      <div className="stat__label">{title}</div>
      <div className="stat__value">{value}</div>
      {note && <div className="stat__note muted">{note}</div>}
    </div>
  );
}

export function TrafficTab({ onLookupIp }: { onLookupIp: (ip: string) => void }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const { socket } = useLive();
  const [blockIp, setBlockIp] = useState<string | null>(null);
  const [changeTo, setChangeTo] = useState<Mode | ''>('');
  const [reviewing, setReviewing] = useState(false);

  const shield = useQuery({
    queryKey: ['security', 'shield'],
    queryFn: ({ signal }) => api.get<ShieldStatus>('/admin/security/shield', undefined, signal),
    refetchInterval: 5000,
  });
  const traffic = useQuery({
    queryKey: ['security', 'traffic'],
    queryFn: ({ signal }) => api.get<Traffic>('/admin/security/traffic', undefined, signal),
    refetchInterval: 5000,
  });

  // A shield change on any server arrives at once.
  useEffect(() => {
    if (!socket) return undefined;
    const onShield = (s: ShieldStatus) => qc.setQueryData(['security', 'shield'], s);
    socket.on('security:shield', onShield);
    return () => {
      socket.off('security:shield', onShield);
    };
  }, [socket, qc]);

  if (shield.error) return <ErrorBox error={shield.error} onRetry={() => void shield.refetch()} />;
  if (!shield.data) return <Loading />;
  const s = shield.data;
  const t = traffic.data;
  const delay = t ? Math.max(...t.servers.map((x) => x.eventLoopDelayMs)) : s.signals.eventLoopDelayMs;
  const inFlight = t ? t.servers.reduce((a, x) => a + x.inFlight, 0) : 0;

  return (
    <>
      <div className={`alert ${LEVEL_ALERT[s.level]} shield`} role="status" aria-live="polite">
        <div className="shield__level">
          <span aria-hidden="true">{LEVEL_ICON[s.level]}</span> Attack shield: {s.label}
        </div>
        <div>
          {MODE_TEXT[s.mode]} · since {dateTime(s.since)} · {s.reason}
        </div>
        <ul className="shield__effects">
          {s.effects.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      </div>

      <div className="grid-2">
        <Card title="Right now (last minute)">
          <div className="stats">
            <Stat
              title="Requests"
              value={count(s.signals.requestsLastMinute)}
              note={
                s.signals.normalPerMinute === null
                  ? 'Normal level still being learned'
                  : `Normal ${count(s.signals.normalPerMinute)} a minute${s.signals.surgeRatio ? ` · ${s.signals.surgeRatio}×` : ''}`
              }
              tone={s.signals.surgeRatio && s.signals.surgeRatio >= 5 ? 'bad' : undefined}
            />
            <Stat title="Blocked addresses" value={count(s.signals.blockedAddresses)} note="Requests refused" />
            <Stat title="Over their limits" value={count(s.signals.rateLimited)} note="Burst and request limits" tone={s.signals.rateLimited > 200 ? 'warn' : undefined} />
            <Stat title="Attack signatures" value={count(s.signals.attackSignatures)} note="Scanners, tools, injection" tone={s.signals.attackSignatures > 20 ? 'warn' : undefined} />
            <Stat title="Refused: overloaded" value={count(s.signals.refusedOverloaded)} note="“Busy, try again”" tone={s.signals.refusedOverloaded > 0 ? 'bad' : undefined} />
            <Stat
              title="Server delay"
              value={`${count(delay)} ms`}
              note={`${count(inFlight)} requests in progress · ${t ? t.servers.length : 1} server${t && t.servers.length === 1 ? '' : 's'}`}
              tone={delay >= 400 ? 'bad' : delay >= 100 ? 'warn' : undefined}
            />
          </div>
        </Card>

        <Card title="Shield control">
          <p className="muted">
            Automatic is recommended: the shield rises at once when a flood starts and steps down by itself after a calm period. Fix a level for a planned
            event (a big promotion) or while handling an attack. Every change needs a reason and is recorded.
          </p>
          {s.levels.map((l) => (
            <details key={l.level}>
              <summary>
                <strong>{l.label}</strong>
                {l.level === s.level ? ' (now)' : ''}
              </summary>
              <ul className="shield__effects">
                {l.effects.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            </details>
          ))}
          <p>
            Pause new sign-ups when Under attack: <strong>{s.pauseSignupsUnderAttack ? 'Yes' : 'No'}</strong> (Protections tab → Attack shield)
          </p>
          {can('security.shield') ? (
            <div className="row">
              <Select
                ariaLabel="New shield mode"
                value={changeTo}
                onChange={(v) => setChangeTo(v as Mode)}
                placeholder="Change the shield…"
                options={(['AUTO', 'NORMAL', 'ELEVATED', 'UNDER_ATTACK'] as Mode[]).filter((m) => m !== s.mode).map((m) => [m, MODE_TEXT[m]])}
              />
              <Button variant={changeTo === 'UNDER_ATTACK' ? 'danger' : 'primary'} disabled={!changeTo} onClick={() => setReviewing(true)}>
                {changeTo ? 'Review change' : 'Change'}
              </Button>
            </div>
          ) : (
            <p className="muted">Only a Super Admin (permission security.shield) can change the shield.</p>
          )}
        </Card>
      </div>

      {traffic.error && <ErrorBox error={traffic.error} onRetry={() => void traffic.refetch()} />}
      {t && (
        <>
          <div className="grid-2">
            <ChartFrame title="Requests per second" subtitle="Last 60 seconds, every API server (Nairobi time)">
              <ColumnsOverTime data={t.perSecond.map((b) => ({ label: clock(b.t, 's'), value: b.total }))} format={count} valueHeader="Requests" />
            </ChartFrame>
            <ChartFrame title="Refused per second" subtitle="Blocked, over limits, attack signatures and overloaded">
              <ColumnsOverTime data={t.perSecond.map((b) => ({ label: clock(b.t, 's'), value: refused(b) }))} format={count} valueHeader="Refused" />
            </ChartFrame>
          </div>
          <ChartFrame title="Requests per minute" subtitle="Last hour">
            <AreaOverTime data={t.perMinute.map((b) => ({ label: clock(b.t, 'm'), value: b.total }))} format={count} valueHeader="Requests" />
          </ChartFrame>

          <div className="grid-2">
            <Card title="Busiest addresses (last 5 minutes)">
              <DataTable
                rows={t.topAddresses}
                rowKey={(r) => r.ip}
                empty="No traffic yet."
                columns={[
                  { key: 'ip', header: 'Address', render: (r) => <code>{r.ip}</code> },
                  { key: 'n', header: 'Requests', align: 'right', render: (r) => count(r.requests) },
                  { key: 'refused', header: 'Refused', align: 'right', render: (r) => (r.refused ? <span className="badge badge--bad">{count(r.refused)}</span> : '0') },
                  { key: 'last', header: 'Last endpoint', render: (r) => <span className="muted">{r.lastPath ?? '—'}</span> },
                  {
                    key: 'act',
                    header: '',
                    render: (r) => (
                      <span className="row-actions">
                        <Button variant="ghost" onClick={() => onLookupIp(r.ip)}>
                          History
                        </Button>
                        {can('security.block_ip') && (
                          <Button variant="danger" onClick={() => setBlockIp(r.ip)}>
                            Block
                          </Button>
                        )}
                      </span>
                    ),
                  },
                ]}
              />
            </Card>
            <Card title="Busiest endpoints (last 5 minutes)">
              <DataTable
                rows={t.topEndpoints}
                rowKey={(r) => r.route}
                empty="No traffic yet."
                columns={[
                  { key: 'route', header: 'Endpoint', render: (r) => <code>{r.route}</code> },
                  { key: 'n', header: 'Requests', align: 'right', render: (r) => count(r.requests) },
                  { key: 'err', header: 'Server errors', align: 'right', render: (r) => (r.serverErrors ? <span className="badge badge--bad">{count(r.serverErrors)}</span> : '0') },
                  { key: 'ms', header: 'Average', align: 'right', render: (r) => `${count(r.avgMs)} ms` },
                ]}
              />
            </Card>
          </div>

          <Card title="API servers">
            <DataTable
              rows={t.servers}
              rowKey={(r) => r.instance}
              columns={[
                { key: 'i', header: 'Server', render: (r) => <code>{r.instance}</code> },
                { key: 'f', header: 'In progress', align: 'right', render: (r) => count(r.inFlight) },
                { key: 'p', header: 'Peak', align: 'right', render: (r) => count(r.peakInFlight) },
                { key: 'd', header: 'Delay', align: 'right', render: (r) => `${count(r.eventLoopDelayMs)} ms` },
                { key: 'a', header: 'Updated', render: (r) => dateTime(r.at) },
              ]}
            />
            <p className="muted">
              This shows what reaches the API. Very large floods are absorbed before that by the network shield (Cloudflare, see the deployment guide);
              during such an attack, switch it to its strictest mode as well.
            </p>
          </Card>
        </>
      )}

      {blockIp && <AddRuleDialog list="BLOCK" initialIp={blockIp} onClose={() => setBlockIp(null)} />}
      {reviewing && changeTo && (
        <ShieldDialog
          to={changeTo}
          current={s}
          onClose={() => {
            setReviewing(false);
            setChangeTo('');
          }}
        />
      )}
    </>
  );
}

function ShieldDialog({ to, current, onClose }: { to: Mode; current: ShieldStatus; onClose: () => void }) {
  const qc = useQueryClient();
  const target = to === 'AUTO' ? null : current.levels.find((l) => l.level === to);
  return (
    <ActionDialog
      title={to === 'AUTO' ? 'Return the shield to automatic' : `Fix the shield at ${target?.label}`}
      danger={to === 'UNDER_ATTACK'}
      description={
        to === 'AUTO' ? (
          'The shield will follow live traffic again: up at once during a flood, down after a calm period.'
        ) : (
          <>
            <p>Until someone returns it to automatic:</p>
            <ul className="shield__effects">
              {target?.effects.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
            {to !== 'NORMAL' && <p>Stricter limits can also slow down real customers on shared mobile networks. Return to automatic when it is over.</p>}
          </>
        )
      }
      confirmText={to === 'AUTO' ? 'Return to automatic' : 'Fix the level'}
      onConfirm={async (reason) => {
        const res = await api.put<ShieldStatus>('/admin/security/shield', { mode: to, reason });
        qc.setQueryData(['security', 'shield'], res.data);
        await qc.invalidateQueries({ queryKey: ['security'] });
      }}
      onClose={onClose}
    />
  );
}
