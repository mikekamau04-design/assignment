import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';

interface County {
  id: number;
  name: string;
}

/** Kenya's 47 counties as [value, label] options for filters. Cached for the session. */
export function useCounties(): [string, string][] {
  const q = useQuery({
    queryKey: ['counties'],
    queryFn: () => api.get<County[]>('/locations/counties'),
    staleTime: Infinity,
  });
  return (q.data ?? []).map((c) => [String(c.id), c.name]);
}
