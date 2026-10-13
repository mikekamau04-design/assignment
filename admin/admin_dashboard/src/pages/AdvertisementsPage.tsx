import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ApiError, api } from '../api/client';
import { ChartFrame, ColumnsOverTime, RankedBars } from '../components/charts';
import { DataTable } from '../components/DataTable';
import { ActionDialog } from '../components/Modal';
import { Button, Card, ErrorBox, Field, KeyValues, Loading, PageHeader, SearchInput, Select, StatusBadge } from '../components/ui';
import { count, dateTime, fromLocalInput, label, toLocalInput } from '../lib/format';
import { useCounties } from '../lib/useCounties';
import { useListParams } from '../lib/useListParams';

type Targeting = 'NATIONWIDE' | 'COUNTY' | 'SUB_COUNTY';
interface SubCounty {
  id: number;
  name: string;
  county: { id: number; name: string };
}

/** Who sees the ad, in words. */
function audience(a: Ad): string {
  if (a.targeting === 'NATIONWIDE') return 'All of Kenya';
  if (a.targeting === 'SUB_COUNTY') return a.subCounties.map((s) => `${s.name} (${s.county.name})`).join(', ');
  return a.counties.map((c) => c.name).join(', ');
}

interface Ad {
  id: string;
  title: string;
  description: string | null;
  imageUrl: string;
  placement: 'SPLASH' | 'IN_APP';
  inAppSlot: 'HOME' | 'FEED' | 'CATEGORY' | null;
  targeting: Targeting;
  counties: { id: number; name: string }[];
  subCounties: SubCounty[];
  action: { type: string; value: string | null };
  startsAt: string;
  endsAt: string;
  displaySeconds: number | null;
  isDismissible: boolean;
  priority: number;
  status: string;
  state: string;
  stats?: { impressions: number; clicks: number };
  createdAt: string;
}

interface Stats {
  totals: { impressions: number; clicks: number; dismissals: number; clickThroughRate: number | null };
  byCounty: { countyId: number | null; county: string; impressions: number; clicks: number }[];
  byDay: { day: string; impressions: number; clicks: number; dismissals: number }[];
}

const FILTERS = ['q', 'status', 'state', 'placement', 'countyId'] as const;
const where = (a: Ad) => (a.placement === 'SPLASH' ? 'Splash (app opening)' : `In-app: ${label(a.inAppSlot)}`);

export function AdvertisementsPage() {
  const navigate = useNavigate();
  const counties = useCounties();
  const { values, set, query } = useListParams(FILTERS);
  const q = useQuery({
    queryKey: ['ads', query],
    queryFn: ({ signal }) => api.list<Ad>('/admin/advertisements', query, signal),
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <PageHeader
        title="Advertisements"
        subtitle="Splash and in-app ads, nationwide or by county. Ads show only between their start and end dates."
        actions={
          <Link className="btn btn--primary" to="/advertisements/new">
            New advertisement
          </Link>
        }
      />
      <div className="filters">
        <SearchInput value={values.q} onChange={(v) => set('q', v)} placeholder="Title" />
        <Select
          value={values.state}
          onChange={(v) => set('state', v)}
          placeholder="Any timing"
          options={[
            ['LIVE', 'Showing now'],
            ['SCHEDULED', 'Scheduled'],
            ['EXPIRED', 'Ended'],
          ]}
          ariaLabel="Timing"
        />
        <Select
          value={values.status}
          onChange={(v) => set('status', v)}
          placeholder="Any status"
          options={['DRAFT', 'ACTIVE', 'INACTIVE', 'ARCHIVED']}
          ariaLabel="Status"
        />
        <Select
          value={values.placement}
          onChange={(v) => set('placement', v)}
          placeholder="Any placement"
          options={[
            ['SPLASH', 'Splash'],
            ['IN_APP', 'In-app'],
          ]}
          ariaLabel="Placement"
        />
        <Select value={values.countyId} onChange={(v) => set('countyId', v)} placeholder="Shown in any county" options={counties} ariaLabel="County" />
      </div>
      <DataTable
        rows={q.data?.data}
        meta={q.data?.meta}
        loading={q.isFetching}
        error={q.error}
        onRetry={() => q.refetch()}
        onPage={(p) => set('page', p)}
        rowKey={(a) => a.id}
        onRowClick={(a) => navigate(`/advertisements/${a.id}`)}
        columns={[
          { key: 'img', header: '', width: '72px', render: (a) => <img className="thumb thumb--wide" src={a.imageUrl} alt="" /> },
          { key: 'title', header: 'Title', render: (a) => <strong>{a.title}</strong> },
          { key: 'where', header: 'Where', render: where },
          { key: 'target', header: 'Audience', render: (a) => audience(a) },
          {
            key: 'dates',
            header: 'Runs',
            render: (a) => (
              <>
                {dateTime(a.startsAt)}
                <br />
                <span className="muted">to {dateTime(a.endsAt)}</span>
              </>
            ),
          },
          { key: 'state', header: 'Status', render: (a) => <StatusBadge status={a.state} text={a.state === 'LIVE' ? 'Showing now' : undefined} /> },
          { key: 'views', header: 'Views', align: 'right', render: (a) => count(a.stats?.impressions ?? 0) },
          { key: 'clicks', header: 'Clicks', align: 'right', render: (a) => count(a.stats?.clicks ?? 0) },
        ]}
      />
    </>
  );
}

interface FormState {
  title: string;
  description: string;
  placement: 'SPLASH' | 'IN_APP';
  inAppSlot: string;
  targeting: Targeting;
  countyIds: number[];
  subCounties: SubCounty[];
  actionType: string;
  actionValue: string;
  startsAt: string;
  endsAt: string;
  displaySeconds: string;
  isDismissible: boolean;
  priority: string;
}

function initialForm(ad?: Ad): FormState {
  const now = new Date();
  return {
    title: ad?.title ?? '',
    description: ad?.description ?? '',
    placement: ad?.placement ?? 'IN_APP',
    inAppSlot: ad?.inAppSlot ?? 'HOME',
    targeting: ad?.targeting ?? 'NATIONWIDE',
    countyIds: ad?.counties.map((c) => c.id) ?? [],
    subCounties: ad?.subCounties ?? [],
    actionType: ad?.action.type ?? 'NONE',
    actionValue: ad?.action.value ?? '',
    startsAt: toLocalInput(ad?.startsAt ?? now.toISOString()),
    endsAt: toLocalInput(ad?.endsAt ?? new Date(now.getTime() + 14 * 86_400_000).toISOString()),
    displaySeconds: ad?.displaySeconds ? String(ad.displaySeconds) : '',
    isDismissible: ad?.isDismissible ?? true,
    priority: String(ad?.priority ?? 0),
  };
}

export function AdvertisementFormPage() {
  const { id } = useParams();
  const editing = Boolean(id);
  const q = useQuery({ queryKey: ['ad', id], queryFn: () => api.get<Ad>(`/admin/advertisements/${id}`), enabled: editing });
  if (editing && q.isLoading) return <Loading />;
  if (editing && (q.error || !q.data)) return <ErrorBox error={q.error} />;
  return <AdForm ad={q.data} key={q.data?.id ?? 'new'} />;
}

function AdForm({ ad }: { ad?: Ad }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const counties = useCounties();
  const [f, setF] = useState<FormState>(() => initialForm(ad));
  const [image, setImage] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(ad?.imageUrl ?? null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const fieldErrors = error instanceof ApiError ? error.fieldErrors : {};
  const up = <K extends keyof FormState>(k: K, v: FormState[K]) => setF((prev) => ({ ...prev, [k]: v }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const form = new FormData();
    form.set('title', f.title);
    if (f.description) form.set('description', f.description);
    form.set('placement', f.placement);
    if (f.placement === 'IN_APP') form.set('inAppSlot', f.inAppSlot);
    form.set('targeting', f.targeting);
    form.set('countyIds', f.targeting === 'COUNTY' ? f.countyIds.join(',') : '');
    form.set('subCountyIds', f.targeting === 'SUB_COUNTY' ? f.subCounties.map((x) => x.id).join(',') : '');
    form.set('actionType', f.actionType);
    if (f.actionType !== 'NONE') form.set('actionValue', f.actionValue.trim());
    form.set('startsAt', fromLocalInput(f.startsAt));
    form.set('endsAt', fromLocalInput(f.endsAt));
    if (f.placement === 'SPLASH' && f.displaySeconds) form.set('displaySeconds', f.displaySeconds);
    form.set('isDismissible', String(f.isDismissible));
    form.set('priority', f.priority || '0');
    if (ad && reason.trim()) form.set('reason', reason.trim());
    if (image) form.set('image', image);
    try {
      const { data } = ad ? await api.upload<Ad>('PATCH', `/admin/advertisements/${ad.id}`, form) : await api.upload<Ad>('POST', '/admin/advertisements', form);
      await qc.invalidateQueries({ queryKey: ['ads'] });
      qc.setQueryData(['ad', data.id], data);
      navigate(`/advertisements/${data.id}`);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader
        title={ad ? `Edit "${ad.title}"` : 'New advertisement'}
        subtitle={<Link to={ad ? `/advertisements/${ad.id}` : '/advertisements'}>← Back</Link>}
      />
      <form className="form" onSubmit={submit}>
        <div className="grid-2">
          <Card title="Content">
            <Field label="Title" error={fieldErrors.title}>
              {(id) => <input id={id} value={f.title} maxLength={80} onChange={(e) => up('title', e.target.value)} required />}
            </Field>
            <Field label="Description (optional)" error={fieldErrors.description}>
              {(id) => <textarea id={id} rows={2} maxLength={300} value={f.description} onChange={(e) => up('description', e.target.value)} />}
            </Field>
            <Field
              label={ad ? 'Replace image (optional)' : 'Image'}
              hint={
                f.placement === 'SPLASH'
                  ? 'Portrait works best (1080×1920). JPEG, PNG or WebP, up to 5 MB.'
                  : 'Wide banner works best (1600×800). JPEG, PNG or WebP, up to 5 MB.'
              }
            >
              {(id) => (
                <input
                  id={id}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  required={!ad}
                  onChange={(e) => {
                    const file = e.target.files?.[0] ?? null;
                    setImage(file);
                    setPreview(file ? URL.createObjectURL(file) : (ad?.imageUrl ?? null));
                  }}
                />
              )}
            </Field>
            {preview && <img className={f.placement === 'SPLASH' ? 'ad-preview ad-preview--splash' : 'ad-preview'} src={preview} alt="Preview" />}
            <Field label="When tapped" error={fieldErrors.actionValue}>
              {(id) => (
                <div className="row">
                  <select id={id} value={f.actionType} onChange={(e) => up('actionType', e.target.value)}>
                    <option value="NONE">Nothing</option>
                    <option value="URL">Open a web link</option>
                    <option value="SHOP">Open a shop (shop ID)</option>
                    <option value="PRODUCT">Open a product (product ID)</option>
                    <option value="CATEGORY">Open a category (category ID)</option>
                  </select>
                  {f.actionType !== 'NONE' && (
                    <input
                      aria-label="Link or ID"
                      placeholder={f.actionType === 'URL' ? 'https://…' : 'ID'}
                      value={f.actionValue}
                      onChange={(e) => up('actionValue', e.target.value)}
                      required
                    />
                  )}
                </div>
              )}
            </Field>
          </Card>
          <Card title="Where and when">
            <Field label="Placement">
              {(id) => (
                <select id={id} value={f.placement} onChange={(e) => up('placement', e.target.value as FormState['placement'])}>
                  <option value="IN_APP">In the app (Home, Feed or Category screen)</option>
                  <option value="SPLASH">Splash (while the app opens)</option>
                </select>
              )}
            </Field>
            {f.placement === 'IN_APP' ? (
              <Field label="Screen" hint="Ads never appear in checkout, payment or the rider app.">
                {(id) => (
                  <select id={id} value={f.inAppSlot} onChange={(e) => up('inAppSlot', e.target.value)}>
                    <option value="HOME">Home</option>
                    <option value="FEED">Feed</option>
                    <option value="CATEGORY">Category pages</option>
                  </select>
                )}
              </Field>
            ) : (
              <>
                <Field
                  label="Show for (seconds)"
                  hint="Leave empty for the platform default (5 s). The maximum is a platform setting."
                  error={fieldErrors.displaySeconds}
                >
                  {(id) => <input id={id} type="number" min={1} max={30} value={f.displaySeconds} onChange={(e) => up('displaySeconds', e.target.value)} />}
                </Field>
                <label className="checkbox">
                  <input type="checkbox" checked={f.isDismissible} onChange={(e) => up('isDismissible', e.target.checked)} /> Customers can skip it
                </label>
              </>
            )}
            <Field label="Audience">
              {(id) => (
                <select id={id} value={f.targeting} onChange={(e) => up('targeting', e.target.value as FormState['targeting'])}>
                  <option value="NATIONWIDE">All of Kenya</option>
                  <option value="COUNTY">Selected counties</option>
                  <option value="SUB_COUNTY">Selected sub-counties</option>
                </select>
              )}
            </Field>
            {f.targeting === 'COUNTY' && (
              <fieldset className="county-picker">
                <legend>Counties ({f.countyIds.length} selected)</legend>
                {counties.map(([cid, name]) => (
                  <label key={cid} className="checkbox">
                    <input
                      type="checkbox"
                      checked={f.countyIds.includes(Number(cid))}
                      onChange={(e) => up('countyIds', e.target.checked ? [...f.countyIds, Number(cid)] : f.countyIds.filter((x) => x !== Number(cid)))}
                    />{' '}
                    {name}
                  </label>
                ))}
              </fieldset>
            )}
            {f.targeting === 'SUB_COUNTY' && <SubCountyPicker value={f.subCounties} onChange={(v) => up('subCounties', v)} error={fieldErrors.subCountyIds} />}
            <div className="row">
              <Field label="Starts (Nairobi time)" error={fieldErrors.startsAt}>
                {(id) => <input id={id} type="datetime-local" value={f.startsAt} onChange={(e) => up('startsAt', e.target.value)} required />}
              </Field>
              <Field label="Ends" error={fieldErrors.endsAt}>
                {(id) => <input id={id} type="datetime-local" value={f.endsAt} onChange={(e) => up('endsAt', e.target.value)} required />}
              </Field>
            </div>
            <Field label="Priority" hint="Higher shows first. At equal priority, the most local ad comes first: sub-county, then county, then nationwide.">
              {(id) => <input id={id} type="number" min={-100} max={100} value={f.priority} onChange={(e) => up('priority', e.target.value)} />}
            </Field>
            {ad && (
              <Field label="Reason for the change (optional, saved in the audit log)">
                {(id) => <input id={id} value={reason} onChange={(e) => setReason(e.target.value)} />}
              </Field>
            )}
          </Card>
        </div>
        {error ? <ErrorBox error={error} /> : null}
        <div className="form__actions">
          <Button variant="primary" type="submit" busy={busy}>
            {ad ? 'Save changes' : 'Save as draft'}
          </Button>
        </div>
      </form>
    </>
  );
}

type AdAction = 'activate' | 'deactivate' | 'archive' | 'delete' | null;

export function AdvertisementDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [action, setAction] = useState<AdAction>(null);
  const q = useQuery({ queryKey: ['ad', id], queryFn: () => api.get<Ad>(`/admin/advertisements/${id}`) });
  const stats = useQuery({ queryKey: ['ad-stats', id], queryFn: () => api.get<Stats>(`/admin/advertisements/${id}/stats`) });
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const a = q.data;
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ['ad', id] }), qc.invalidateQueries({ queryKey: ['ads'] })]);
  const s = stats.data;
  return (
    <>
      <PageHeader
        title={a.title}
        subtitle={<Link to="/advertisements">← All advertisements</Link>}
        actions={
          a.status !== 'ARCHIVED' && (
            <>
              <Link className="btn btn--secondary" to={`/advertisements/${id}/edit`}>
                Edit
              </Link>
              {['DRAFT', 'INACTIVE'].includes(a.status) && (
                <Button variant="primary" onClick={() => setAction('activate')}>
                  Activate
                </Button>
              )}
              {a.status === 'ACTIVE' && <Button onClick={() => setAction('deactivate')}>Deactivate</Button>}
              {a.status === 'DRAFT' && !s?.totals.impressions && (
                <Button variant="danger" onClick={() => setAction('delete')}>
                  Delete
                </Button>
              )}
              <Button variant="ghost" onClick={() => setAction('archive')}>
                Archive
              </Button>
            </>
          )
        }
      />
      <div className="grid-2">
        <Card title="Advertisement">
          <img className={a.placement === 'SPLASH' ? 'ad-preview ad-preview--splash' : 'ad-preview'} src={a.imageUrl} alt={a.title} />
          <KeyValues
            rows={[
              ['Status', <StatusBadge status={a.state} text={a.state === 'LIVE' ? 'Showing now' : undefined} />],
              ['Where', where(a)],
              ['Audience', audience(a)],
              ['Runs', `${dateTime(a.startsAt)} → ${dateTime(a.endsAt)}`],
              ...(a.placement === 'SPLASH' ? ([['Shows for', `${a.displaySeconds} s${a.isDismissible ? ', skippable' : ''}`]] as [string, string][]) : []),
              ['When tapped', a.action.type === 'NONE' ? 'Nothing' : `${label(a.action.type)}: ${a.action.value}`],
              ['Priority', a.priority],
              ['Description', a.description],
            ]}
          />
        </Card>
        <Card title="Performance">
          {stats.isLoading && <Loading />}
          {s && (
            <>
              <div className="stats stats--small">
                <div className="stat">
                  <div className="stat__label">Views</div>
                  <div className="stat__value">{count(s.totals.impressions)}</div>
                </div>
                <div className="stat">
                  <div className="stat__label">Taps</div>
                  <div className="stat__value">{count(s.totals.clicks)}</div>
                </div>
                <div className="stat">
                  <div className="stat__label">Tap rate</div>
                  <div className="stat__value">{s.totals.clickThroughRate === null ? '—' : `${s.totals.clickThroughRate}%`}</div>
                </div>
                <div className="stat">
                  <div className="stat__label">Skipped</div>
                  <div className="stat__value">{count(s.totals.dismissals)}</div>
                </div>
              </div>
              {s.byDay.length > 0 && (
                <ChartFrame title="Views per day">
                  <ColumnsOverTime data={s.byDay.map((d) => ({ label: d.day.slice(5), value: d.impressions }))} format={count} valueHeader="Views" />
                </ChartFrame>
              )}
              {s.byCounty.length > 0 && (
                <ChartFrame title="Views by county">
                  <RankedBars data={s.byCounty.slice(0, 8).map((c) => ({ label: c.county, value: c.impressions }))} format={count} valueHeader="Views" />
                </ChartFrame>
              )}
              <p className="muted small">Anonymous counts: no individual customer is tracked.</p>
            </>
          )}
        </Card>
      </div>
      {action && action !== 'delete' && (
        <ActionDialog
          title={`${label(action)} "${a.title}"`}
          danger={action !== 'activate'}
          confirmText={label(action)}
          reason="optional"
          description={action === 'archive' ? 'Archived ads stop showing and cannot be edited or re-activated. Their statistics are kept.' : undefined}
          onConfirm={(reason) => api.post(`/admin/advertisements/${id}/${action}`, reason ? { reason } : {}).then(refresh)}
          onClose={() => setAction(null)}
        />
      )}
      {action === 'delete' && (
        <ActionDialog
          title={`Delete "${a.title}"?`}
          danger
          confirmText="Delete"
          reason="optional"
          description="This draft was never shown, so it can be deleted completely."
          onConfirm={(reason) =>
            api
              .del(`/admin/advertisements/${id}`, reason ? { reason } : {})
              .then(() => (qc.invalidateQueries({ queryKey: ['ads'] }), navigate('/advertisements')))
          }
          onClose={() => setAction(null)}
        />
      )}
    </>
  );
}

/** Choose sub-counties: pick a county, tick its sub-counties; the choices from every county are kept. */
function SubCountyPicker({ value, onChange, error }: { value: SubCounty[]; onChange: (v: SubCounty[]) => void; error?: string }) {
  const counties = useCounties();
  const [countyId, setCountyId] = useState(value[0] ? String(value[0].county.id) : '');
  const list = useQuery({
    queryKey: ['sub-counties', countyId],
    queryFn: () => api.get<{ id: number; name: string }[]>(`/locations/counties/${countyId}/sub-counties`),
    enabled: Boolean(countyId),
    staleTime: Infinity,
  });
  const countyName = counties.find(([id]) => id === countyId)?.[1] ?? '';
  const chosen = new Set(value.map((x) => x.id));
  const toggle = (sc: { id: number; name: string }, on: boolean) =>
    onChange(on ? [...value, { id: sc.id, name: sc.name, county: { id: Number(countyId), name: countyName } }] : value.filter((x) => x.id !== sc.id));
  return (
    <div className="sub-county-picker">
      <Field label="Sub-counties" hint="Pick a county, then tick its sub-counties. You can add sub-counties from several counties." error={error}>
        {() => <Select value={countyId} onChange={setCountyId} placeholder="Choose a county" options={counties} ariaLabel="County for sub-counties" />}
      </Field>
      {value.length > 0 && (
        <div className="chips" aria-label="Chosen sub-counties">
          {value.map((x) => (
            <button type="button" key={x.id} className="chip" onClick={() => onChange(value.filter((y) => y.id !== x.id))} title="Remove">
              {x.name} · {x.county.name} ✕
            </button>
          ))}
        </div>
      )}
      {countyId && (
        <fieldset className="county-picker">
          <legend>Sub-counties of {countyName}</legend>
          {list.isLoading && <Loading />}
          {(list.data ?? []).map((sc) => (
            <label key={sc.id} className="checkbox">
              <input type="checkbox" checked={chosen.has(sc.id)} onChange={(e) => toggle(sc, e.target.checked)} /> {sc.name}
            </label>
          ))}
        </fieldset>
      )}
    </div>
  );
}
