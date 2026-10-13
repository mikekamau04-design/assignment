import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { api, download } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import { AreaOverTime, ChartFrame, ColumnsOverTime, RankedBars } from '../../components/charts';
import { AutoTable, DataClassBadge, DatasetCard, Heatmap, KenyaMap, Kpis, type DataClass, type Dataset } from '../../components/intel';
import { Button, ErrorBox, Loading, PageHeader, Select, Tabs } from '../../components/ui';
import { count, dateTime, label, money, moneyShort } from '../../lib/format';

type Section =
  | 'overview'
  | 'customers'
  | 'vendors'
  | 'riders'
  | 'orders'
  | 'products'
  | 'categories'
  | 'revenue'
  | 'delivery'
  | 'geography'
  | 'advertisements'
  | 'mining'
  | 'warehouse';

const TABS: [Section, string][] = [
  ['overview', 'Overview'],
  ['customers', 'Customers'],
  ['vendors', 'Vendors'],
  ['riders', 'Riders'],
  ['orders', 'Orders'],
  ['products', 'Products'],
  ['categories', 'Categories'],
  ['revenue', 'Revenue'],
  ['delivery', 'Delivery'],
  ['geography', 'Geography'],
  ['advertisements', 'Ads'],
  ['mining', 'Data mining'],
  ['warehouse', 'Warehouse'],
];
const FILTER_KEYS = ['from', 'to', 'countyId', 'subCountyId', 'categoryId', 'shopId', 'riderId', 'productId', 'status', 'granularity'] as const;
const STATUSES = ['PAYMENT_CONFIRMED', 'VENDOR_PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED', 'FAILED', 'REFUNDED', 'PENDING_PAYMENT'];

interface SectionResult {
  filters: { from: string; to: string; days: number };
  source: { separateDatabase: boolean; lastLoadAt: string | null; dataUntil: string | null };
  datasets: Record<string, Dataset<never>>;
}
interface Options {
  counties: { id: number; name: string }[];
  subCounties: { id: number; county_id: number; name: string }[];
  categories: { id: number; name: string }[];
  shops: { id: string; name: string }[];
  riders: { id: string; name: string }[];
}

type Row = Record<string, never>;
const rowsOf = (ds?: Dataset<never>) => (ds && Array.isArray(ds.data) ? (ds.data as Row[]) : []);
const shortDay = (iso: string) => new Date(`${iso}T12:00:00+03:00`).toLocaleDateString('en-KE', { day: 'numeric', month: 'short' });

export function IntelligencePage() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const section = (params.get('tab') as Section) || 'overview';
  const filters = Object.fromEntries(FILTER_KEYS.map((k) => [k, params.get(k) ?? '']).filter(([, v]) => v)) as Record<string, string>;
  const setFilter = (k: string, v: string) =>
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (v) next.set(k, v);
      else next.delete(k);
      if (k === 'countyId') next.delete('subCountyId');
      return next;
    });
  const options = useQuery({ queryKey: ['intel-options'], queryFn: () => api.get<Options>('/super-admin/analytics/options'), staleTime: 300_000 });
  const q = useQuery({
    queryKey: ['intel', section, filters],
    queryFn: ({ signal }) => api.get<SectionResult>(`/super-admin/analytics/${section}`, filters, signal),
    enabled: section !== 'warehouse',
    placeholderData: keepPreviousData,
  });
  const [exportError, setExportError] = useState<unknown>(null);
  const exporter = (dataset: string) =>
    can('reports.export')
      ? () => {
          setExportError(null);
          download(`/super-admin/analytics/${section}/export`, { ...filters, dataset }).catch(setExportError);
        }
      : undefined;

  const o = options.data;
  return (
    <>
      <PageHeader
        title="Data & Intelligence"
        subtitle="Analytics from the data warehouse, never the live database. Every figure is labelled Aggregated, Calculated or Estimate. Customers are anonymous."
      />
      <Tabs<Section>
        tabs={TABS}
        value={section}
        onChange={(t) =>
          setParams((prev) => {
            const n = new URLSearchParams(prev);
            n.set('tab', t);
            return n;
          })
        }
      />

      {section !== 'warehouse' && (
        <div className="filters">
          <label className="inline-field">
            From <input type="date" value={filters.from ?? ''} onChange={(e) => setFilter('from', e.target.value)} />
          </label>
          <label className="inline-field">
            To <input type="date" value={filters.to ?? ''} onChange={(e) => setFilter('to', e.target.value)} />
          </label>
          <Select
            value={filters.countyId ?? ''}
            onChange={(v) => setFilter('countyId', v)}
            placeholder="All counties"
            options={(o?.counties ?? []).map((c) => [String(c.id), c.name])}
            ariaLabel="County"
          />
          {filters.countyId && (
            <Select
              value={filters.subCountyId ?? ''}
              onChange={(v) => setFilter('subCountyId', v)}
              placeholder="All sub-counties"
              options={(o?.subCounties ?? []).filter((s) => String(s.county_id) === filters.countyId).map((s) => [String(s.id), s.name])}
              ariaLabel="Sub-county"
            />
          )}
          <Select
            value={filters.categoryId ?? ''}
            onChange={(v) => setFilter('categoryId', v)}
            placeholder="All categories"
            options={(o?.categories ?? []).map((c) => [String(c.id), c.name])}
            ariaLabel="Category"
          />
          <Select
            value={filters.shopId ?? ''}
            onChange={(v) => setFilter('shopId', v)}
            placeholder="All vendors"
            options={(o?.shops ?? []).map((s) => [s.id, s.name])}
            ariaLabel="Vendor"
          />
          <Select
            value={filters.riderId ?? ''}
            onChange={(v) => setFilter('riderId', v)}
            placeholder="All riders"
            options={(o?.riders ?? []).map((r) => [r.id, r.name])}
            ariaLabel="Rider"
          />
          <ProductFilter value={filters.productId ?? ''} onChange={(v) => setFilter('productId', v)} />
          <Select
            value={filters.status ?? ''}
            onChange={(v) => setFilter('status', v)}
            placeholder="Any order status"
            options={STATUSES}
            ariaLabel="Order status"
          />
          {Object.keys(filters).length > 0 && (
            <Button variant="ghost" onClick={() => setParams({ tab: section })}>
              Clear filters
            </Button>
          )}
        </div>
      )}
      {exportError ? <ErrorBox error={exportError} /> : null}

      {section === 'warehouse' ? (
        <WarehouseTab />
      ) : q.isLoading ? (
        <Loading text="Analysing…" />
      ) : q.error || !q.data ? (
        <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <div className={q.isFetching ? 'table--stale' : undefined}>
          <p className="muted small">
            {q.data.filters.from} to {q.data.filters.to} ({q.data.filters.days} days) · warehouse data up to {dateTime(q.data.source.dataUntil)} · last load{' '}
            {dateTime(q.data.source.lastLoadAt)}
            {!q.data.source.lastLoadAt && <strong> · The warehouse has not been loaded yet: open the Warehouse tab.</strong>}
          </p>
          {renderSection(section, q.data.datasets, exporter, filters, setFilter)}
        </div>
      )}
    </>
  );
}

function ProductFilter({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [term, setTerm] = useState('');
  const results = useQuery({
    queryKey: ['intel-products', term],
    queryFn: () => api.get<{ id: string; name: string; shop: string }[]>('/super-admin/analytics/product-search', { q: term }),
    enabled: term.length >= 2,
  });
  if (value)
    return (
      <Button variant="ghost" onClick={() => onChange('')}>
        One product ✕
      </Button>
    );
  return (
    <span className="product-filter">
      <input type="search" placeholder="Product…" aria-label="Product" value={term} onChange={(e) => setTerm(e.target.value)} />
      {term.length >= 2 && results.data && results.data.length > 0 && (
        <span className="product-filter__menu">
          {results.data.map((p) => (
            <button key={p.id} onClick={() => (onChange(p.id), setTerm(''))}>
              {p.name} <span className="muted small">{p.shop}</span>
            </button>
          ))}
        </span>
      )}
    </span>
  );
}

function renderSection(
  section: Section,
  d: Record<string, Dataset<never>>,
  exp: (dataset: string) => (() => void) | undefined,
  filters: Record<string, string>,
  setFilter: (k: string, v: string) => void,
): ReactNode {
  const card = (key: string, title: string, body?: ReactNode) =>
    d[key] ? (
      <DatasetCard key={`${key}:${title}`} title={title} ds={d[key]} onExport={exp(key)}>
        {body ?? <AutoTable rows={rowsOf(d[key])} />}
      </DatasetCard>
    ) : null;
  const daily = (key: string, field: string, title: string, fmt: (v: number) => string = count, area = false) => {
    const data = rowsOf(d[key]).map((r) => ({ label: shortDay(r.day ?? r.period), value: Number(r[field]) }));
    return area ? (
      <ChartFrame title={title}>
        <AreaOverTime data={data} format={fmt} axisFormat={fmt === money ? moneyShort : undefined} valueHeader={title} />
      </ChartFrame>
    ) : (
      <ChartFrame title={title}>
        <ColumnsOverTime data={data} format={fmt} valueHeader={title} />
      </ChartFrame>
    );
  };
  const ranked = (key: string, labelKey: string, valueKey: string, fmt: (v: number) => string = count, max = 10) => (
    <RankedBars
      data={rowsOf(d[key])
        .slice(0, max)
        .map((r) => ({ label: label(String(r[labelKey])), value: Number(r[valueKey]) }))}
      format={fmt}
      valueHeader={valueKey}
    />
  );

  switch (section) {
    case 'overview': {
      const k = d.kpis.data as unknown as Record<string, number>;
      const c = (d.kpis as unknown as { changePercent: Record<string, number | null> }).changePercent;
      return (
        <>
          <DatasetCard title="Key figures" ds={d.kpis}>
            <Kpis
              items={[
                { label: 'Paid orders', value: count(k.paidOrders), change: c.paidOrders },
                { label: 'Gross sales', value: money(k.grossSalesCents), change: c.grossSalesCents },
                { label: 'Average order', value: money(k.averageOrderValueCents), change: c.averageOrderValueCents },
                { label: 'AfriCart revenue', value: money(k.platformRevenueCents), change: c.platformRevenueCents },
                { label: 'Active customers', value: count(k.activeCustomers), change: c.activeCustomers },
                { label: 'New customers', value: count(k.newCustomers), change: c.newCustomers },
                { label: 'Completion rate', value: k.completionRate === null ? '—' : `${k.completionRate}%`, change: c.completionRate },
                {
                  label: 'Avg. order → delivered',
                  value: k.averageMinutesToDeliver === null ? '—' : `${k.averageMinutesToDeliver} min`,
                  change: c.averageMinutesToDeliver,
                  goodWhenUp: false,
                },
              ]}
            />
          </DatasetCard>
          <div className="grid-2">
            {card('daily', 'Paid orders per day', daily('daily', 'orders', 'Paid orders'))}
            {card('daily', 'Gross sales per day', daily('daily', 'gross_cents', 'Gross sales', money, true))}
          </div>
          {card('forecast', 'Next 7 days: expected paid orders')}
        </>
      );
    }
    case 'customers':
      return (
        <>
          <div className="grid-2">
            {card('registrations', 'New customer accounts', daily('registrations', 'registrations', 'Registrations'))}
            {card('orderFrequency', 'How often customers order', ranked('orderFrequency', 'bucket', 'customers'))}
          </div>
          {card('retention', 'Retention by first-order month')}
          <div className="grid-2">
            {card('byCounty', 'Customers by county', ranked('byCounty', 'name', 'customers'))}
            {filters.countyId ? card('bySubCounty', 'Customers by sub-county') : null}
          </div>
        </>
      );
    case 'vendors':
      return (
        <>
          {card('topShops', 'Vendor performance')}
          <div className="grid-3">
            {card('registrations', 'New vendor registrations', daily('registrations', 'registrations', 'Registrations'))}
            {card('statusCounts', 'Vendors by status')}
            {card('byCounty', 'Vendors by county', ranked('byCounty', 'county', 'shops'))}
          </div>
        </>
      );
    case 'riders': {
      const t = (d.times?.data ?? {}) as unknown as Record<string, number | null>;
      return (
        <>
          <DatasetCard title="Delivery times" ds={d.times}>
            <Kpis
              items={[
                { label: 'Created → rider accepted', value: t.assign === null ? '—' : `${t.assign} min` },
                { label: 'Accepted → all collected', value: t.collect === null ? '—' : `${t.collect} min` },
                { label: 'Accepted → handed over', value: t.deliver === null ? '—' : `${t.deliver} min` },
                { label: '90% delivered within', value: t.deliver_p90 === null ? '—' : `${t.deliver_p90} min` },
              ]}
            />
          </DatasetCard>
          {card('topRiders', 'Rider performance')}
          <div className="grid-3">
            {card('daily', 'Completed deliveries per day', daily('daily', 'delivered', 'Delivered'))}
            {card('statusCounts', 'Riders by status')}
            {card('byCounty', 'Deliveries by county', ranked('byCounty', 'county', 'deliveries'))}
          </div>
        </>
      );
    }
    case 'orders':
      return (
        <>
          <div className="filters">
            <span className="muted small">Group by</span>
            <Select
              value={filters.granularity ?? 'day'}
              onChange={(v) => setFilter('granularity', v === 'day' ? '' : v)}
              options={[
                ['day', 'Day'],
                ['week', 'Week'],
                ['month', 'Month'],
              ]}
              ariaLabel="Group by"
            />
          </div>
          <div className="grid-2">
            {card('series', 'Paid orders', daily('series', 'orders', 'Paid orders'))}
            {card('series', 'Average order value', daily('series', 'averageOrderCents', 'Average order', money, true))}
          </div>
          <div className="grid-3">
            {card('byStatus', 'Orders by status', ranked('byStatus', 'status', 'orders'))}
            {card('byCounty', 'Orders by county', ranked('byCounty', 'county', 'orders'))}
            {card('byCategory', 'Sales by category', ranked('byCategory', 'category', 'revenue_cents', moneyShort))}
          </div>
          {card('byShop', 'Orders by vendor')}
        </>
      );
    case 'products':
      return (
        <>
          <div className="grid-2">
            {card('mostPurchased', 'Most purchased')}
            {card('leastPurchased', 'Least purchased (active products)')}
          </div>
          <div className="grid-2">
            {card('conversion', 'Views → orders')}
            {card('stockTrend', 'Stock on hand', daily('stockTrend', 'stock_units', 'Units in stock', count, true))}
          </div>
          {card('topProductByCounty', 'Top product in each county')}
        </>
      );
    case 'categories':
      return (
        <div className="grid-2">
          {card('categories', 'Sales by category', ranked('categories', 'name', 'revenue_cents', moneyShort, 15))}
          {card('categories', 'Categories in detail')}
        </div>
      );
    case 'revenue': {
      const t = (d.totals?.data ?? {}) as unknown as Record<string, number>;
      const sr = (d.paymentSuccessRate?.data ?? {}) as unknown as { successPercent: number | null; attempts: number };
      return (
        <>
          <DatasetCard title="Money in the period" ds={d.totals} onExport={exp('totals')}>
            <Kpis
              items={[
                { label: 'Customer payments', value: money(t.customer_payments_cents) },
                {
                  label: 'AfriCart revenue',
                  value: money((t.commission_cents ?? 0) + (t.delivery_share_cents ?? 0) + (t.service_fee_cents ?? 0)),
                  note: `Commission ${money(t.commission_cents)}, delivery ${money(t.delivery_share_cents)}, service ${money(t.service_fee_cents)}`,
                },
                { label: 'Vendor earnings', value: money(t.vendor_earnings_cents) },
                { label: 'Rider earnings', value: money(t.rider_earnings_cents) },
                { label: 'Refunds paid', value: money(t.refunds_paid_cents) },
                { label: 'Withdrawals paid', value: money(t.withdrawals_cents) },
                {
                  label: 'Payment success',
                  value: sr.successPercent === null ? '—' : `${sr.successPercent}%`,
                  note: `${count(sr.attempts)} completed attempts`,
                },
              ]}
            />
          </DatasetCard>
          <div className="grid-2">
            {card('daily', 'AfriCart commission per day', daily('daily', 'commission_cents', 'Commission', money, true))}
            {card('daily', 'Vendor earnings per day', daily('daily', 'vendor_earnings_cents', 'Vendor earnings', money, true))}
          </div>
          <div className="grid-2">
            {card('payments', 'Payment attempts by outcome')}
            {card('failureReasons', 'Why payments failed')}
          </div>
        </>
      );
    }
    case 'delivery':
      return (
        <>
          {card('demandByHour', 'Delivery demand by weekday and hour', <Heatmap rows={rowsOf(d.demandByHour)} valueKey="deliveries" unit="deliveries" />)}
          <div className="grid-3">
            {card('byStops', 'Time by number of shops')}
            {card('daily', 'Deliveries per day', daily('daily', 'delivered', 'Delivered'))}
            {card('byCounty', 'Deliveries by county', ranked('byCounty', 'county', 'deliveries'))}
          </div>
        </>
      );
    case 'geography': {
      const counties = rowsOf(d.counties) as unknown as { name: string; hq_lat: number; hq_lng: number; orders: number; is_active: boolean }[];
      return (
        <>
          <div className="grid-2">
            {card(
              'counties',
              'Paid orders by county',
              <KenyaMap
                points={counties.map((c) => ({ name: c.name, lat: c.hq_lat, lng: c.hq_lng, value: c.orders, paused: !c.is_active }))}
                format={count}
                unit="paid orders"
              />,
            )}
            {card(
              'counties',
              'Counties in detail',
              <AutoTable rows={rowsOf(d.counties)} columns={['name', 'orders', 'gross_cents', 'customers', 'active_shops', 'avg_minutes_to_deliver']} />,
            )}
          </div>
          {filters.countyId ? card('subCounties', 'Sub-counties') : <p className="muted small">Choose a county above to see its sub-counties.</p>}
        </>
      );
    }
    case 'advertisements':
      return (
        <>
          {card('byAd', 'Advertisement performance')}
          <div className="grid-2">
            {card('daily', 'Ad views per day', daily('daily', 'impressions', 'Views'))}
            {card('byCounty', 'Ads by county')}
          </div>
        </>
      );
    case 'mining': {
      const r = (d.repeatPurchasing?.data ?? {}) as unknown as Record<string, number | null>;
      return (
        <>
          <div className="alert alert--info">
            Patterns in orders and products, computed with statistical methods (association rules, frequencies). They show what happens together, not why, and
            describe no individual.
          </div>
          {card('productPairs', 'Frequently bought together: products')}
          {card('categoryPairs', 'Frequently bought together: categories')}
          {card('peakPeriods', 'Peak shopping periods', <Heatmap rows={rowsOf(d.peakPeriods)} valueKey="orders" unit="paid orders" />)}
          <DatasetCard title="Repeat purchasing" ds={d.repeatPurchasing}>
            <Kpis
              items={[
                { label: 'Buyers in the period', value: count(r.buyers) },
                { label: 'Bought more than once', value: r.repeatBuyerPercent === null ? '—' : `${r.repeatBuyerPercent}%` },
                { label: 'Orders from repeat buyers', value: r.ordersFromRepeatPercent === null ? '—' : `${r.ordersFromRepeatPercent}%` },
              ]}
            />
          </DatasetCard>
          <div className="grid-2">
            {card('categoryTrends', 'Weekly sales by category')}
            {card('shopDemandByHour', 'When the busiest vendors get orders')}
          </div>
        </>
      );
    }
    default:
      return null;
  }
}

interface WarehouseStatus {
  separateDatabase: boolean;
  scheduleMinutes: number;
  lastSuccessfulLoad: string | null;
  dataUntil: string | null;
  stale: boolean;
  runs: { id: number; trigger: string; status: string; startedAt: string; seconds: number | null; rowsLoaded: Record<string, number>; error: string | null }[];
  tables: { table_name: string; data_class: string; grain: string; description: string; approxRows: number }[];
}

function WarehouseTab() {
  const { can } = useAuth();
  const qc = useQueryClient();
  const [busy, setBusy] = useState<'load' | 'full' | null>(null);
  const [error, setError] = useState<unknown>(null);
  const q = useQuery({ queryKey: ['warehouse'], queryFn: () => api.get<WarehouseStatus>('/super-admin/warehouse') });
  const run = (full: boolean) => {
    setBusy(full ? 'full' : 'load');
    setError(null);
    api
      .post('/super-admin/warehouse/run', { full })
      .then(() => qc.invalidateQueries())
      .catch(setError)
      .finally(() => setBusy(null));
  };
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBox error={q.error} />;
  const w = q.data;
  return (
    <>
      <div className="stats">
        <div className="stat">
          <div className="stat__label">Where</div>
          <div className="stat__value small-value">{w.separateDatabase ? 'Separate database' : 'Schema “dw” in the app database'}</div>
        </div>
        <div className="stat">
          <div className="stat__label">Last successful load</div>
          <div className="stat__value small-value">{dateTime(w.lastSuccessfulLoad)}</div>
          {w.stale && <div className="stat__note delta--bad">Out of date</div>}
        </div>
        <div className="stat">
          <div className="stat__label">Automatic load</div>
          <div className="stat__value small-value">Every {w.scheduleMinutes} min</div>
        </div>
      </div>
      {can('warehouse.manage') && (
        <div className="filters">
          <Button variant="primary" busy={busy === 'load'} onClick={() => run(false)}>
            Load new data now
          </Button>
          <Button busy={busy === 'full'} onClick={() => run(true)}>
            Full reload
          </Button>
          <span className="muted small">Loads read only what changed since last time; a full reload re-reads everything (safe to repeat).</span>
        </div>
      )}
      {error ? <ErrorBox error={error} /> : null}
      <DatasetCard title="Recent loads">
        <AutoTable
          rows={
            w.runs.map((r) => ({
              started: dateTime(r.startedAt),
              trigger: r.trigger,
              status: r.status,
              seconds: r.seconds,
              rows: Object.values(r.rowsLoaded ?? {}).reduce((a, b) => a + Number(b), 0),
              error: r.error,
            })) as unknown as Record<string, unknown>[]
          }
        />
      </DatasetCard>
      <DatasetCard title="Warehouse tables (star schema)">
        <div className="table-wrap">
          <table className="table table--compact">
            <thead>
              <tr>
                <th>Table</th>
                <th>Class</th>
                <th>One row per</th>
                <th>Contents</th>
                <th style={{ textAlign: 'right' }}>Rows (approx.)</th>
              </tr>
            </thead>
            <tbody>
              {w.tables.map((t) => (
                <tr key={t.table_name}>
                  <td className="mono small">dw.{t.table_name}</td>
                  <td>
                    <DataClassBadge cls={t.data_class as DataClass} />
                  </td>
                  <td>{t.grain}</td>
                  <td>{t.description}</td>
                  <td style={{ textAlign: 'right' }}>{count(t.approxRows)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted small">No names, phone numbers, emails, ID numbers or locations of customers are copied into the warehouse.</p>
      </DatasetCard>
    </>
  );
}
