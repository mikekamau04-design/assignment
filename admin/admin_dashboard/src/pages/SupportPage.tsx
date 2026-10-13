import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api } from '../api/client';
import { Button, Empty, ErrorBox, Loading, PageHeader, SearchInput, Select, StatusBadge, Tabs } from '../components/ui';
import { dateTime, label } from '../lib/format';
import { useLive } from '../realtime/LiveProvider';

type App = 'CUSTOMER' | 'VENDOR' | 'RIDER';
interface Message {
  id: string;
  from: 'USER' | 'SUPPORT';
  agentName: string | null;
  body: string;
  createdAt: string;
}
interface Conversation {
  id: string;
  app: App;
  topic: string;
  subject: string;
  status: 'OPEN' | 'RESOLVED';
  lastMessage: { from: 'USER' | 'SUPPORT'; body: string } | null;
  lastMessageAt: string;
  unread: number;
  createdAt: string;
  resolvedAt: string | null;
  user: { id: string; fullName: string; email: string; phone: string };
  assignedTo: { id: string; fullName: string } | null;
  messages?: Message[];
}

const APP_LABEL: Record<App, string> = { CUSTOMER: 'Customer', VENDOR: 'Seller', RIDER: 'Rider' };
type Filter = 'OPEN' | 'MINE' | 'RESOLVED';

/** Live updates: any support message or status change refreshes the inbox and the open thread. */
function useSupportLive() {
  const { socket } = useLive();
  const qc = useQueryClient();
  useEffect(() => {
    if (!socket) return undefined;
    const refresh = () => void qc.invalidateQueries({ queryKey: ['support'] });
    socket.on('support:message', refresh);
    socket.on('support:status', refresh);
    return () => {
      socket.off('support:message', refresh);
      socket.off('support:status', refresh);
    };
  }, [socket, qc]);
}

export function SupportPage() {
  const { id } = useParams();
  const [filter, setFilter] = useState<Filter>('OPEN');
  const [app, setApp] = useState('');
  const [q, setQ] = useState('');
  useSupportLive();

  const list = useQuery({
    queryKey: ['support', 'list', filter, app, q],
    queryFn: () =>
      api.list<Conversation>('/admin/support/conversations', {
        status: filter === 'RESOLVED' ? 'RESOLVED' : filter === 'OPEN' ? 'OPEN' : undefined,
        mine: filter === 'MINE' ? 'true' : undefined,
        app: app || undefined,
        q: q || undefined,
        limit: 50,
      }),
    placeholderData: keepPreviousData,
    refetchInterval: 60_000, // a safety net; live events normally refresh it at once
  });
  const waiting = (list.data?.meta as { waiting?: number } | undefined)?.waiting ?? 0;

  return (
    <>
      <PageHeader
        title="Support"
        subtitle={
          <>
            Customers, sellers and riders write from their app; replies reach them instantly and on their phone.{' '}
            {waiting > 0 && <strong>{waiting} waiting for an answer.</strong>}
          </>
        }
      />
      <div className="support">
        <aside className="support__list card" aria-label="Conversations">
          <Tabs<Filter>
            tabs={[
              ['OPEN', 'Open'],
              ['MINE', 'Mine'],
              ['RESOLVED', 'Resolved'],
            ]}
            value={filter}
            onChange={setFilter}
          />
          <div className="support__filters">
            <SearchInput value={q} onChange={setQ} placeholder="Name, email or subject" />
            <Select value={app} onChange={setApp} placeholder="All apps" ariaLabel="App" options={Object.entries(APP_LABEL) as [string, string][]} />
          </div>
          {list.isLoading && <Loading />}
          {list.error && <ErrorBox error={list.error} onRetry={() => void list.refetch()} />}
          {list.data && list.data.data.length === 0 && <Empty>No conversations here.</Empty>}
          <ul className="support__items">
            {list.data?.data.map((c) => (
              <li key={c.id}>
                <Link to={`/support/${c.id}`} className={`support__item${c.id === id ? ' is-active' : ''}${c.unread ? ' is-unread' : ''}`}>
                  <span className="support__who">
                    {c.user.fullName}
                    <span className={`support__app support__app--${c.app.toLowerCase()}`}>{APP_LABEL[c.app]}</span>
                  </span>
                  <span className="support__subject">{c.subject}</span>
                  <span className="support__preview muted">
                    {c.lastMessage?.from === 'SUPPORT' ? 'You: ' : ''}
                    {c.lastMessage?.body}
                  </span>
                  <span className="support__meta muted small">
                    {dateTime(c.lastMessageAt)}
                    {c.unread > 0 && <span className="support__unread">{c.unread} new</span>}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </aside>
        <section className="support__thread card" aria-label="Conversation">
          {id ? <Thread id={id} key={id} /> : <Empty>Choose a conversation to read and answer it.</Empty>}
        </section>
      </div>
    </>
  );
}

function Thread({ id }: { id: string }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const end = useRef<HTMLDivElement>(null);
  const q = useQuery({ queryKey: ['support', 'thread', id], queryFn: () => api.get<Conversation>(`/admin/support/conversations/${id}`) });
  const count = q.data?.messages?.length ?? 0;

  useEffect(() => {
    end.current?.scrollIntoView?.({ block: 'end' });
  }, [count]);

  const refresh = () => qc.invalidateQueries({ queryKey: ['support'] });
  async function send(e: FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api.post(`/admin/support/conversations/${id}/messages`, { body: text.trim() });
      setText('');
      await refresh();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }
  async function change(body: { status?: 'OPEN' | 'RESOLVED'; assignToMe?: boolean }) {
    setError(null);
    try {
      await api.post(`/admin/support/conversations/${id}/status`, body);
      await refresh();
    } catch (err) {
      setError(err);
    }
  }

  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBox error={q.error} onRetry={() => void q.refetch()} />;
  const c = q.data;
  return (
    <>
      <header className="support__head">
        <div>
          <h2>{c.subject}</h2>
          <p className="muted small">
            {c.user.fullName} · {APP_LABEL[c.app]} app · {c.user.email} · {c.user.phone} · {label(c.topic)}
          </p>
          <p className="small">
            <StatusBadge status={c.status === 'OPEN' ? 'PENDING' : 'COMPLETED'} text={c.status === 'OPEN' ? 'Open' : 'Resolved'} />{' '}
            {c.assignedTo ? <span className="muted">Handled by {c.assignedTo.fullName}</span> : <span className="muted">Not taken yet</span>}
          </p>
        </div>
        <div className="support__actions">
          <Button onClick={() => void change({ assignToMe: true })}>Take it</Button>
          {c.status === 'OPEN' ? (
            <Button variant="primary" onClick={() => void change({ status: 'RESOLVED' })}>
              Mark resolved
            </Button>
          ) : (
            <Button onClick={() => void change({ status: 'OPEN' })}>Reopen</Button>
          )}
          <Button variant="ghost" className="support__back" onClick={() => navigate('/support')}>
            Back
          </Button>
        </div>
      </header>
      <div className="support__messages" role="log" aria-live="polite">
        {c.messages?.map((m) => (
          <div key={m.id} className={`bubble bubble--${m.from === 'SUPPORT' ? 'out' : 'in'}`}>
            <p>{m.body}</p>
            <span className="bubble__meta">
              {m.from === 'SUPPORT' ? `${m.agentName ?? 'Support'} · ` : ''}
              {dateTime(m.createdAt)}
            </span>
          </div>
        ))}
        <div ref={end} />
      </div>
      {error ? <ErrorBox error={error} /> : null}
      <form className="support__reply" onSubmit={send}>
        <label htmlFor="support-reply" className="visually-hidden">
          Reply
        </label>
        <textarea
          id="support-reply"
          rows={3}
          maxLength={2000}
          value={text}
          placeholder={c.status === 'RESOLVED' ? 'Replying reopens the conversation' : 'Write a reply…'}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void send(e);
          }}
        />
        <Button variant="primary" type="submit" busy={busy} disabled={!text.trim()}>
          Send
        </Button>
      </form>
    </>
  );
}
