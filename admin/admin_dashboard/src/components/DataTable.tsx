import type { ReactNode } from 'react';
import type { Meta } from '../api/client';
import { Button, Empty, ErrorBox, Loading } from './ui';

export interface Column<T> {
  key: string;
  header: string;
  render: (row: T) => ReactNode;
  align?: 'left' | 'right';
  width?: string;
}

/**
 * The table every list page uses: loading / error / empty states, row clicks,
 * and pagination. Sorting is by the API's default order (newest first).
 */
export function DataTable<T>({
  columns,
  rows,
  rowKey,
  loading,
  error,
  onRetry,
  onRowClick,
  meta,
  onPage,
  empty,
}: {
  columns: Column<T>[];
  rows: T[] | undefined;
  rowKey: (row: T) => string;
  loading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  onRowClick?: (row: T) => void;
  meta?: Meta;
  onPage?: (page: number) => void;
  empty?: ReactNode;
}) {
  if (error) return <ErrorBox error={error} onRetry={onRetry} />;
  if (loading && !rows) return <Loading />;
  if (!rows || rows.length === 0) return <Empty>{empty ?? 'No results match these filters.'}</Empty>;

  return (
    <div className="table-wrap">
      <table className={`table ${loading ? 'table--stale' : ''}`}>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} style={{ textAlign: c.align ?? 'left', width: c.width }}>
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={rowKey(row)}
              className={onRowClick ? 'table__row--link' : undefined}
              onClick={onRowClick ? () => onRowClick(row) : undefined}
              onKeyDown={onRowClick ? (e) => e.key === 'Enter' && onRowClick(row) : undefined}
              tabIndex={onRowClick ? 0 : undefined}
            >
              {columns.map((c) => (
                <td key={c.key} style={{ textAlign: c.align ?? 'left' }}>
                  {c.render(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {meta && onPage && <Pagination meta={meta} onPage={onPage} />}
    </div>
  );
}

export function Pagination({ meta, onPage }: { meta: Meta; onPage: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(Number(meta.total) / meta.limit));
  const from = Number(meta.total) === 0 ? 0 : (meta.page - 1) * meta.limit + 1;
  const to = Math.min(meta.page * meta.limit, Number(meta.total));
  return (
    <nav className="pagination" aria-label="Pagination">
      <span className="muted">
        {from}–{to} of {Number(meta.total).toLocaleString('en-KE')}
      </span>
      <Button variant="ghost" disabled={meta.page <= 1} onClick={() => onPage(meta.page - 1)}>
        ← Previous
      </Button>
      <span>
        Page {meta.page} of {pages}
      </span>
      <Button variant="ghost" disabled={meta.page >= pages} onClick={() => onPage(meta.page + 1)}>
        Next →
      </Button>
    </nav>
  );
}
