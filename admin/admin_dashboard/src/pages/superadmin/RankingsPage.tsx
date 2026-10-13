import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { api } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import { DataTable, type Column } from '../../components/DataTable';
import { PageHeader, Select, Tabs } from '../../components/ui';
import { count, ksh } from '../../lib/format';
import { useCounties } from '../../lib/useCounties';
import { ExportButtons } from './finance/shared';

type Type = 'shops' | 'riders' | 'customers';
interface Rating {
  average: number | null;
  count: number;
  fiveStar: number;
}
interface ShopRow {
  rank: number;
  id: string;
  name: string;
  branch: { county: string; subCounty: string | null; ofBrand: boolean };
  category: string;
  vendor: { owner: string; branches: number };
  orders: number;
  units: number;
  salesCents: number;
  earningsCents: number;
  commissionCents: number;
  rating: Rating;
}
interface RiderRow {
  rank: number;
  id: string;
  name: string;
  county: string;
  vehicle: string;
  deliveries: number;
  earningsCents: number;
  distanceKm: number;
  rating: Rating;
}
interface CustomerRow {
  rank: number;
  id: string;
  name: string;
  county: string | null;
  orders: number;
  spendCents: number;
  averageOrderCents: number;
  ratingsGiven: number;
}
type Row = ShopRow | RiderRow | CustomerRow;
interface Ranking {
  label: string;
  period: { from: string; to: string };
  items: Row[];
}

const METRICS: Record<Type, [string, string][]> = {
  shops: [
    ['sales', 'Highest sales'],
    ['units', 'Best selling (units)'],
    ['earnings', 'Top earning vendors'],
    ['commission', 'Most commission for AfriCart'],
    ['orders', 'Most orders'],
    ['rating', 'Best rated (5 stars)'],
  ],
  riders: [
    ['deliveries', 'Most deliveries'],
    ['earnings', 'Top earning riders'],
    ['distance', 'Longest distance'],
    ['rating', 'Best rated (5 stars)'],
  ],
  customers: [
    ['spend', 'Top spenders'],
    ['orders', 'Most orders'],
    ['reviews', 'Most ratings given'],
  ],
};

const stars = (r: Rating) => (r.average === null ? '—' : `★ ${r.average.toFixed(2)} (${count(r.count)} · ${count(r.fiveStar)}× 5★)`);

const COLUMNS: Record<Type, Column<Row>[]> = {
  shops: [
    { key: 'rank', header: '#', align: 'right', render: (r) => r.rank },
    {
      key: 'name',
      header: 'Shop (each branch on its own)',
      render: (r) => {
        const s = r as ShopRow;
        return (
          <>
            <strong>{s.name}</strong>
            <div className="muted small">
              {[s.branch.subCounty, s.branch.county].filter(Boolean).join(', ')} · {s.category}
              {s.vendor.branches > 1 ? ` · ${s.vendor.branches} branches` : ''}
            </div>
          </>
        );
      },
    },
    { key: 'owner', header: 'Owner', render: (r) => (r as ShopRow).vendor.owner },
    { key: 'orders', header: 'Orders', align: 'right', render: (r) => count((r as ShopRow).orders) },
    { key: 'units', header: 'Units sold', align: 'right', render: (r) => count((r as ShopRow).units) },
    { key: 'sales', header: 'Sales', align: 'right', render: (r) => ksh((r as ShopRow).salesCents) },
    { key: 'earned', header: 'Vendor earned', align: 'right', render: (r) => ksh((r as ShopRow).earningsCents) },
    { key: 'commission', header: 'AfriCart commission', align: 'right', render: (r) => ksh((r as ShopRow).commissionCents) },
    { key: 'rating', header: 'Rating', render: (r) => stars((r as ShopRow).rating) },
  ],
  riders: [
    { key: 'rank', header: '#', align: 'right', render: (r) => r.rank },
    { key: 'name', header: 'Rider', render: (r) => <strong>{(r as RiderRow).name}</strong> },
    { key: 'county', header: 'County', render: (r) => (r as RiderRow).county },
    { key: 'vehicle', header: 'Vehicle', render: (r) => (r as RiderRow).vehicle.toLowerCase() },
    { key: 'deliveries', header: 'Deliveries', align: 'right', render: (r) => count((r as RiderRow).deliveries) },
    { key: 'earned', header: 'Earned', align: 'right', render: (r) => ksh((r as RiderRow).earningsCents) },
    { key: 'distance', header: 'Distance', align: 'right', render: (r) => `${(r as RiderRow).distanceKm} km` },
    { key: 'rating', header: 'Rating', render: (r) => stars((r as RiderRow).rating) },
  ],
  customers: [
    { key: 'rank', header: '#', align: 'right', render: (r) => r.rank },
    { key: 'name', header: 'Customer', render: (r) => <strong>{(r as CustomerRow).name}</strong> },
    { key: 'county', header: 'County', render: (r) => (r as CustomerRow).county ?? '—' },
    { key: 'orders', header: 'Orders', align: 'right', render: (r) => count((r as CustomerRow).orders) },
    { key: 'spend', header: 'Spent', align: 'right', render: (r) => ksh((r as CustomerRow).spendCents) },
    { key: 'avg', header: 'Average order', align: 'right', render: (r) => ksh((r as CustomerRow).averageOrderCents) },
    { key: 'ratings', header: 'Ratings given', align: 'right', render: (r) => count((r as CustomerRow).ratingsGiven) },
  ],
};

/** Top shops (each branch separately), riders and customers, with PDF / CSV export. */
export function RankingsPage() {
  const { can } = useAuth();
  const counties = useCounties();
  const [params, setParams] = useSearchParams();
  const type = (params.get('type') as Type) || 'shops';
  const metric = METRICS[type].some(([m]) => m === params.get('metric')) ? params.get('metric')! : METRICS[type][0][0];
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? '';
  const countyId = params.get('countyId') ?? '';
  const update = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    setParams(next, { replace: true });
  };
  const query = {
    type,
    metric,
    from: from ? new Date(`${from}T00:00:00+03:00`).toISOString() : undefined,
    to: to ? new Date(`${to}T23:59:59+03:00`).toISOString() : undefined,
    countyId: countyId || undefined,
    minRatings: metric === 'rating' ? 3 : undefined,
    limit: 50,
  };
  const q = useQuery({
    queryKey: ['rankings', query],
    queryFn: () => api.get<Ranking>('/super-admin/rankings', query),
    placeholderData: keepPreviousData,
  });

  return (
    <>
      <PageHeader
        title="Top performers"
        subtitle="Best selling, best earning and best rated shops, riders and customers. Delivered orders only. Each branch is ranked on its own, e.g. a brand's Nairobi and Nakuru shops are separate rows."
        actions={can('reports.export') && <ExportButtons path="/super-admin/rankings/export" query={query} />}
      />
      <Tabs<Type>
        tabs={[
          ['shops', 'Shops & vendors'],
          ['riders', 'Riders'],
          ['customers', 'Customers'],
        ]}
        value={type}
        onChange={(t) => update({ type: t, metric: '' })}
      />
      <div className="filters">
        <select aria-label="Ranking" value={metric} onChange={(e) => update({ metric: e.target.value })}>
          {METRICS[type].map(([m, l]) => (
            <option key={m} value={m}>
              {l}
            </option>
          ))}
        </select>
        <label className="inline-field">
          From <input type="date" value={from} onChange={(e) => update({ from: e.target.value })} />
        </label>
        <label className="inline-field">
          To <input type="date" value={to} onChange={(e) => update({ to: e.target.value })} />
        </label>
        <Select value={countyId} onChange={(v) => update({ countyId: v })} placeholder="All counties" options={counties} ariaLabel="County" />
        <span className="muted small">
          {q.data ? `${new Date(q.data.period.from).toLocaleDateString('en-KE')} – ${new Date(q.data.period.to).toLocaleDateString('en-KE')}` : 'Last 30 days'}
          {metric === 'rating' ? ' · at least 3 ratings in the period' : ''}
          {type === 'customers' ? ' · customers are not rated in AfriCart; names and counties only' : ''}
        </span>
      </div>
      <DataTable<Row>
        rows={q.data?.items}
        loading={q.isLoading}
        error={q.error}
        onRetry={() => void q.refetch()}
        rowKey={(r) => r.id}
        columns={COLUMNS[type]}
        empty="Nothing to rank in this period."
      />
    </>
  );
}
