import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import { PageHeader } from '../components/ui';

interface Liveness {
  status: string;
  service: string;
  version: string;
  environment: string;
  uptimeSeconds: number;
  timestamp: string;
}

interface DatabaseCheck {
  status: 'up' | 'down';
  latencyMs?: number;
  serverVersion?: string;
  postgisVersion?: string | null;
}

interface Readiness {
  status: string;
  checks: { database: DatabaseCheck };
}

type CardState = 'ok' | 'warn' | 'down' | 'loading';

const REFRESH_MS = 10_000;

function formatUptime(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return h ? `${h}h ${m}m` : m ? `${m}m ${s}s` : `${s}s`;
}

function StatusCard(props: { title: string; state: CardState; headline: string; rows: [string, string][] }) {
  return (
    <section className={`card card--${props.state}`} aria-live="polite">
      <header className="card__header">
        <span className="dot" aria-hidden="true" />
        <h2>{props.title}</h2>
      </header>
      <p className="card__headline">{props.headline}</p>
      {props.rows.length > 0 && (
        <dl className="card__rows">
          {props.rows.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

export function StatusPage() {
  const [live, setLive] = useState<Liveness | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [ready, setReady] = useState<Readiness | null>(null);
  const [readyError, setReadyError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(true);
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    const [liveResult, readyResult] = await Promise.allSettled([
      api.get<Liveness>('/health', undefined, signal),
      api.get<Readiness>('/health/ready', undefined, signal),
    ]);
    if (signal?.aborted) return;

    if (liveResult.status === 'fulfilled') {
      setLive(liveResult.value);
      setLiveError(null);
    } else {
      setLive(null);
      setLiveError(liveResult.reason instanceof Error ? liveResult.reason.message : 'Unknown error');
    }

    if (readyResult.status === 'fulfilled') {
      setReady(readyResult.value);
      setReadyError(null);
    } else {
      setReady(null);
      setReadyError(readyResult.reason instanceof ApiError ? readyResult.reason : null);
    }

    setCheckedAt(new Date());
    setLoading(false);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    const timer = window.setInterval(() => void refresh(controller.signal), REFRESH_MS);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [refresh]);

  const apiState: CardState = live ? 'ok' : loading && !checkedAt ? 'loading' : 'down';
  const db = ready?.checks.database;
  const dbState: CardState = db ? 'ok' : loading && !checkedAt ? 'loading' : 'down';
  const postgisState: CardState = !db ? (dbState === 'loading' ? 'loading' : 'down') : db.postgisVersion ? 'ok' : 'warn';

  return (
    <>
      <PageHeader
        title="System status"
        subtitle={<>Dashboard → API → PostgreSQL connectivity.{checkedAt && <> Last checked {checkedAt.toLocaleTimeString('en-KE')}.</>}</>}
        actions={
          <button className="btn btn--secondary" onClick={() => void refresh()} disabled={loading}>
            {loading ? 'Checking…' : 'Refresh'}
          </button>
        }
      />
        <div className="grid">
          <StatusCard
            title="API"
            state={apiState}
            headline={live ? 'Online' : apiState === 'loading' ? 'Checking…' : 'Unreachable'}
            rows={
              live
                ? [
                    ['Version', live.version],
                    ['Environment', live.environment],
                    ['Uptime', formatUptime(live.uptimeSeconds)],
                  ]
                : liveError
                  ? [['Error', liveError]]
                  : []
            }
          />
          <StatusCard
            title="Database"
            state={dbState}
            headline={db ? 'Up' : dbState === 'loading' ? 'Checking…' : 'Down'}
            rows={
              db
                ? [
                    ['PostgreSQL', db.serverVersion ?? 'hidden in production'],
                    ['Latency', `${db.latencyMs ?? '-'} ms`],
                  ]
                : readyError
                  ? [
                      ['Error code', readyError.errorCode],
                      ['Request ID', readyError.requestId ?? '-'],
                    ]
                  : []
            }
          />
          <StatusCard
            title="PostGIS"
            state={postgisState}
            headline={
              db?.postgisVersion
                ? `Installed (${db.postgisVersion})`
                : db
                  ? 'Not installed'
                  : postgisState === 'loading'
                    ? 'Checking…'
                    : 'Unknown'
            }
            rows={db && !db.postgisVersion ? [['Action', 'Install PostGIS before Phase 2 (setup guide Step 8c)']] : []}
          />
        </div>
    </>
  );
}
