import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { api } from '../api/client';
import { DataTable } from '../components/DataTable';
import { ActionDialog } from '../components/Modal';
import { Button, PageHeader, Select, StatusBadge } from '../components/ui';
import { dateTime } from '../lib/format';
import { useListParams } from '../lib/useListParams';

interface Rating {
  ratingId: string;
  reviewId: string | null;
  stars: number;
  review: string | null;
  reviewStatus: string | null;
  target: { type: 'SHOP' | 'RIDER' | 'PRODUCT'; id: string; name: string };
  customer: { id: string; name: string };
  orderId: string;
  orderNumber: string;
  flag: { reason: string; automatic: boolean; at: string } | null;
  moderation: { reason: string; at: string } | null;
  createdAt: string;
}

const Stars = ({ n }: { n: number }) => (
  <span className="stars" aria-label={`${n} out of 5 stars`}>
    {'★'.repeat(n)}
    <span className="stars__off">{'★'.repeat(5 - n)}</span>
  </span>
);

export function RatingsPage() {
  const qc = useQueryClient();
  const { values, set, query } = useListParams(['status', 'target', 'stars', 'withReview'] as const);
  const [acting, setActing] = useState<{ r: Rating; action: 'hide' | 'restore' } | null>(null);
  const q = useQuery({
    queryKey: ['ratings', query],
    queryFn: ({ signal }) => api.list<Rating>('/admin/ratings', query, signal),
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <PageHeader title="Ratings & reviews" subtitle="Ratings are permanent and always count. Moderation hides or restores a review's text only." />
      <div className="filters">
        <Select
          value={values.status}
          onChange={(v) => set('status', v)}
          placeholder="Any review status"
          options={[
            ['FLAGGED', 'Waiting for moderation'],
            ['VISIBLE', 'Visible'],
            ['HIDDEN', 'Hidden'],
          ]}
          ariaLabel="Review status"
        />
        <Select
          value={values.target}
          onChange={(v) => set('target', v)}
          placeholder="Shops, products and riders"
          options={[
            ['SHOP', 'Shops'],
            ['PRODUCT', 'Products'],
            ['RIDER', 'Riders'],
          ]}
          ariaLabel="About"
        />
        <Select
          value={values.stars}
          onChange={(v) => set('stars', v)}
          placeholder="Any stars"
          options={['5', '4', '3', '2', '1'].map((s) => [s, `${s} star${s === '1' ? '' : 's'}`] as [string, string])}
          ariaLabel="Stars"
        />
        <Select
          value={values.withReview}
          onChange={(v) => set('withReview', v)}
          placeholder="With or without text"
          options={[
            ['true', 'With a written review'],
            ['false', 'Stars only'],
          ]}
          ariaLabel="Review text"
        />
      </div>
      <DataTable
        rows={q.data?.data}
        meta={q.data?.meta}
        loading={q.isFetching}
        error={q.error}
        onRetry={() => q.refetch()}
        onPage={(p) => set('page', p)}
        rowKey={(r) => r.ratingId}
        columns={[
          { key: 'stars', header: 'Rating', render: (r) => <Stars n={r.stars} /> },
          {
            key: 'target',
            header: 'About',
            render: (r) =>
              r.target.type === 'PRODUCT' ? (
                <Link to={`/products?q=${encodeURIComponent(r.target.name)}`}>Product: {r.target.name}</Link>
              ) : (
                <Link to={r.target.type === 'SHOP' ? `/products?shopId=${r.target.id}` : `/riders/${r.target.id}`}>{r.target.name}</Link>
              ),
          },
          {
            key: 'review',
            header: 'Review',
            render: (r) =>
              r.review ? (
                <div className="review">
                  <p>{r.review}</p>
                  {r.flag && r.reviewStatus === 'FLAGGED' && (
                    <div className="muted small">
                      ⚑ {r.flag.automatic ? 'Held automatically' : 'Reported'}: {r.flag.reason}
                    </div>
                  )}
                  {r.moderation && <div className="muted small">Moderated: {r.moderation.reason}</div>}
                </div>
              ) : (
                <span className="muted">Stars only</span>
              ),
          },
          { key: 'status', header: 'Status', render: (r) => (r.reviewStatus ? <StatusBadge status={r.reviewStatus} /> : null) },
          { key: 'by', header: 'Customer', render: (r) => <Link to={`/users/${r.customer.id}`}>{r.customer.name}</Link> },
          {
            key: 'order',
            header: 'Order',
            render: (r) => (
              <Link className="mono" to={`/orders/${r.orderId}`}>
                {r.orderNumber}
              </Link>
            ),
          },
          { key: 'when', header: 'Date', render: (r) => dateTime(r.createdAt) },
          {
            key: 'act',
            header: '',
            align: 'right',
            render: (r) =>
              r.reviewId && (
                <span className="row-actions">
                  {r.reviewStatus !== 'HIDDEN' && (
                    <Button variant="ghost" onClick={() => setActing({ r, action: 'hide' })}>
                      Hide
                    </Button>
                  )}
                  {r.reviewStatus !== 'VISIBLE' && (
                    <Button variant="primary" onClick={() => setActing({ r, action: 'restore' })}>
                      {r.reviewStatus === 'FLAGGED' ? 'Allow' : 'Restore'}
                    </Button>
                  )}
                </span>
              ),
          },
        ]}
      />
      {acting && (
        <ActionDialog
          title={acting.action === 'hide' ? 'Hide this review' : 'Show this review'}
          danger={acting.action === 'hide'}
          confirmText={acting.action === 'hide' ? 'Hide review' : 'Show review'}
          description={
            acting.action === 'hide'
              ? 'The text is hidden from everyone; the stars still count. The customer is told why.'
              : 'The review becomes visible to customers again.'
          }
          reasonLabel={acting.action === 'hide' ? 'Reason (the customer sees it)' : 'Reason (saved in the audit log)'}
          onConfirm={(reason) =>
            api.post(`/admin/reviews/${acting.r.reviewId}/${acting.action}`, { reason }).then(() => qc.invalidateQueries({ queryKey: ['ratings'] }))
          }
          onClose={() => setActing(null)}
        />
      )}
    </>
  );
}
