import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api } from '../api/client';
import { AreaOverTime, ChartFrame, ColumnsOverTime, RankedBars } from '../components/charts';
import { Card, ErrorBox, Loading, PageHeader } from '../components/ui';
import { count, label, money, moneyShort } from '../lib/format';

interface Overview {
  generatedAt: string;
  today: { paidOrders: number; gmvCents: number; platformIncomeCents: number; delivered: number; cancelled: number; inProgress: number };
  people: { customers: number; newCustomers7d: number; activeVendors: number; shopsOpenNow: number; activeRiders: number; ridersOnline: number; ridersOnDelivery: number };
  attention: Record<string, number>;
  trend14d: { day: string; orders: number; gmvCents: number }[];
  ordersByStatus30d: { status: string; count: number }[];
  topCounties30d: { id: number; name: string; orders: number; gmvCents: number }[];
  topShops30d: { id: string; name: string; orders: number; salesCents: number }[];
}

const ATTENTION: [string, string, string][] = [
  ['vendorsToApprove', 'Vendors to approve', '/vendors?status=PENDING_APPROVAL'],
  ['ridersToVerify', 'Riders to verify', '/riders?status=PENDING_VERIFICATION'],
  ['productsToReview', 'Products to review', '/products?status=PENDING_APPROVAL'],
  ['relocationsToReview', 'Shop moves to review', '/vendors/relocations'],
  ['deliveriesWaitingForRider', 'Deliveries without a rider', '/deliveries?status=PENDING_ASSIGNMENT'],
  ['withdrawalsToApprove', 'Withdrawals to approve', '/finance?tab=withdrawals&status=REQUESTED'],
  ['refundsFailed', 'Failed refunds', '/finance?tab=refunds&status=FAILED'],
  ['reviewsFlagged', 'Reviews to moderate', '/ratings?status=FLAGGED'],
  ['openSecurityAlerts', 'High security alerts', '/audit'],
];

function Stat({ title, value, note }: { title: string; value: string; note?: string }) {
  return (
    <div className="stat">
      <div className="stat__label">{title}</div>
      <div className="stat__value">{value}</div>
      {note && <div className="stat__note muted">{note}</div>}
    </div>
  );
}

const shortDay = (iso: string) => new Date(`${iso}T12:00:00+03:00`).toLocaleDateString('en-KE', { day: 'numeric', month: 'short' });

export function DashboardPage() {
  const q = useQuery({ queryKey: ['dashboard'], queryFn: () => api.get<Overview>('/admin/dashboard'), refetchInterval: 60_000 });
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const d = q.data;
  const pending = ATTENTION.filter(([k]) => (d.attention[k] ?? 0) > 0);

  return (
    <>
      <PageHeader title="Dashboard" subtitle={`Today in Nairobi time · updated ${new Date(d.generatedAt).toLocaleTimeString('en-KE')}`} />

      <div className="stats">
        <Stat title="Paid orders today" value={count(d.today.paidOrders)} note={`${count(d.today.inProgress)} in progress now`} />
        <Stat title="Sales today" value={money(d.today.gmvCents)} note="Paid orders, before refunds" />
        <Stat title="AfriCart income today" value={money(d.today.platformIncomeCents)} note="Commissions and fees earned" />
        <Stat title="Delivered today" value={count(d.today.delivered)} note={`${count(d.today.cancelled)} cancelled`} />
        <Stat title="Shops open now" value={count(d.people.shopsOpenNow)} note={`of ${count(d.people.activeVendors)} active vendors`} />
        <Stat title="Riders online" value={count(d.people.ridersOnline)} note={`${count(d.people.ridersOnDelivery)} on a delivery`} />
      </div>

      <Card title="Needs attention">
        {pending.length === 0 ? (
          <p className="muted">Nothing is waiting. 🎉</p>
        ) : (
          <ul className="attention">
            {pending.map(([k, text, to]) => (
              <li key={k}>
                <Link to={to}>
                  <span className="attention__count">{count(d.attention[k])}</span> {text}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <div className="grid-2">
        <Card>
          <ChartFrame title="Paid orders per day" subtitle="Last 14 days">
            <ColumnsOverTime data={d.trend14d.map((t) => ({ label: shortDay(t.day), value: t.orders }))} format={count} valueHeader="Paid orders" />
          </ChartFrame>
        </Card>
        <Card>
          <ChartFrame title="Sales per day" subtitle="Last 14 days, KES">
            <AreaOverTime data={d.trend14d.map((t) => ({ label: shortDay(t.day), value: t.gmvCents }))} format={money} axisFormat={moneyShort} valueHeader="Sales" />
          </ChartFrame>
        </Card>
      </div>

      <div className="grid-3">
        <Card>
          <ChartFrame title="Orders by status" subtitle="Last 30 days">
            <RankedBars data={d.ordersByStatus30d.map((s) => ({ label: label(s.status), value: s.count }))} format={count} valueHeader="Orders" />
          </ChartFrame>
        </Card>
        <Card>
          <ChartFrame title="Top counties by orders" subtitle="Last 30 days">
            <RankedBars data={d.topCounties30d.map((c) => ({ label: c.name, value: c.orders }))} format={count} valueHeader="Orders" />
          </ChartFrame>
        </Card>
        <Card>
          <ChartFrame title="Top shops by sales" subtitle="Last 30 days">
            <RankedBars data={d.topShops30d.map((s) => ({ label: s.name, value: s.salesCents }))} format={moneyShort} valueHeader="Sales" />
          </ChartFrame>
        </Card>
      </div>

      <div className="stats stats--small">
        <Stat title="Customers" value={count(d.people.customers)} note={`${count(d.people.newCustomers7d)} new this week`} />
        <Stat title="Active vendors" value={count(d.people.activeVendors)} />
        <Stat title="Active riders" value={count(d.people.activeRiders)} />
      </div>
    </>
  );
}
