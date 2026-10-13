import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router';

/**
 * List filters and the page number live in the URL (?status=ACTIVE&page=2), so a
 * filtered view can be bookmarked, shared with a colleague, or reloaded.
 */
export function useListParams<K extends string>(keys: readonly K[]) {
  const [params, setParams] = useSearchParams();

  const values = useMemo(() => {
    const v = {} as Record<K, string>;
    for (const k of keys) v[k] = params.get(k) ?? '';
    return v;
  }, [params, keys]);
  const page = Number(params.get('page') ?? '1') || 1;

  const set = useCallback(
    (key: K | 'page', value: string | number) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (value === '' || value === undefined) next.delete(key);
          else next.set(key, String(value));
          if (key !== 'page') next.delete('page'); // a new filter starts at page 1
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );

  /** Filters + page, without empty values, ready to send as the API query. */
  const query = useMemo(() => {
    const q: Record<string, string | number> = { page };
    for (const k of keys) if (values[k]) q[k] = values[k];
    return q;
  }, [values, page, keys]);

  return { values, page, set, query };
}
