import { useQuery } from '@tanstack/react-query';
import api from '@/utils/api';

// 503 UNAVAILABLE when the feature is off: callers treat an error as "not available".
export function useLipilaConfig(enabled = true) {
  return useQuery({
    queryKey: ['lipila-config'],
    queryFn: () => api.get('/billing/lipila/config').then((res) => res.data.data),
    retry: false,
    enabled,
  });
}
