import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { api, request } from '../../api/client';
import { DataTable } from '../../components/DataTable';
import { Modal } from '../../components/Modal';
import { KeyValues, PageHeader, Select, StatusBadge } from '../../components/ui';
import { dateTime, label } from '../../lib/format';

interface LoginItem {
  id: number;
  at: string;
  success: boolean;
  reason: string | null;
  app: string;
  ip: string | null;
  user: { id: string; name: string; email: string } | null;
}
interface AuditItem {
  id: number;
  at: string;
  actor: { name: string; role: string };
  action: string;
  target: { type: string; id: string | null; label: string | null };
  previousValue: unknown;
  newValue: unknown;
  reason: string | null;
  ip: string | null;
}
interface Answer {
  question: string;
  title: string;
  kind: 'logins' | 'audit';
  items: (LoginItem | AuditItem)[];
}

const ORDER = ['logins', 'failedLogins', 'permissions', 'commissions', 'suspensions', 'advertisements', 'settings', 'security', 'ip', 'exports', 'sensitive'];

export function SystemAuditPage() {
  const [params, setParams] = useSearchParams();
  const question = params.get('q') || 'permissions';
  const page = Number(params.get('page') || 1);
  const [app, setApp] = useState('');
  const [open, setOpen] = useState<AuditItem | null>(null);
  const questions = useQuery({ queryKey: ['sa-audit-questions'], queryFn: () => api.get<Record<string, string>>('/super-admin/system-audit') });
  const q = useQuery({
    queryKey: ['sa-audit', question, page, app],
    queryFn: ({ signal }) => request<Answer>('GET', `/super-admin/system-audit/${question}`, { query: { page, app: app || undefined }, signal }),
    placeholderData: keepPreviousData,
  });
  const ans = q.data?.data;

  return (
    <>
      <PageHeader title="System audit" subtitle="Direct answers from the tamper-evident audit log and the sign-in log." />
      <div className="question-chips">
        {ORDER.filter((k) => questions.data?.[k]).map((k) => (
          <button key={k} className={k === question ? 'chip chip--active' : 'chip'} onClick={() => setParams({ q: k })}>
            {questions.data![k]}
          </button>
        ))}
      </div>
      {ans?.kind === 'logins' && (
        <div className="filters">
          <Select value={app} onChange={setApp} placeholder="All apps" options={['ADMIN', 'CUSTOMER', 'VENDOR', 'RIDER']} ariaLabel="App" />
        </div>
      )}
      {ans?.kind === 'logins' ? (
        <DataTable<LoginItem>
          rows={ans.items as LoginItem[]}
          meta={q.data?.meta}
          onPage={(p) => setParams({ q: question, page: String(p) })}
          loading={q.isFetching}
          error={q.error}
          rowKey={(r) => String(r.id)}
          empty="Nothing recorded."
          columns={[
            { key: 'at', header: 'When', render: (r) => dateTime(r.at) },
            {
              key: 'who',
              header: 'Account',
              render: (r) =>
                r.user ? (
                  <>
                    {r.user.name}
                    <br />
                    <span className="muted small">{r.user.email}</span>
                  </>
                ) : (
                  <span className="muted">Unknown account</span>
                ),
            },
            { key: 'app', header: 'App', render: (r) => label(r.app) },
            {
              key: 'result',
              header: 'Result',
              render: (r) => <StatusBadge status={r.success ? 'ACTIVE' : 'FAILED'} text={r.success ? 'Signed in' : label(r.reason ?? 'failed')} />,
            },
            { key: 'ip', header: 'IP', render: (r) => <span className="mono small">{r.ip ?? '—'}</span> },
          ]}
        />
      ) : (
        <DataTable<AuditItem>
          rows={ans?.items as AuditItem[] | undefined}
          meta={q.data?.meta}
          onPage={(p) => setParams({ q: question, page: String(p) })}
          loading={q.isFetching}
          error={q.error}
          rowKey={(r) => String(r.id)}
          onRowClick={setOpen}
          empty="Nothing recorded."
          columns={[
            { key: 'at', header: 'When', render: (r) => dateTime(r.at) },
            {
              key: 'who',
              header: 'Who',
              render: (r) => (
                <>
                  {r.actor.name}
                  <br />
                  <span className="muted small">{label(r.actor.role)}</span>
                </>
              ),
            },
            { key: 'what', header: 'What', render: (r) => label(r.action) },
            { key: 'target', header: 'On', render: (r) => r.target.label ?? r.target.id ?? '—' },
            { key: 'reason', header: 'Reason', render: (r) => r.reason ?? '—' },
          ]}
        />
      )}
      {open && (
        <Modal title={label(open.action)} onClose={() => setOpen(null)}>
          <KeyValues
            rows={[
              ['When', dateTime(open.at)],
              ['Who', `${open.actor.name} (${label(open.actor.role)})`],
              ['On', `${label(open.target.type)}: ${open.target.label ?? open.target.id ?? ''}`],
              ['Reason', open.reason],
              ['Before', open.previousValue ? <pre className="json">{JSON.stringify(open.previousValue, null, 2)}</pre> : '—'],
              ['After', open.newValue ? <pre className="json">{JSON.stringify(open.newValue, null, 2)}</pre> : '—'],
              ['IP address', open.ip],
            ]}
          />
        </Modal>
      )}
    </>
  );
}
