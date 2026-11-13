import { useQuery } from '@tanstack/react-query';
import { api } from './api';

export interface AdvisorStatus {
  available: boolean;
  enabled: boolean;
  provider: 'openrouter' | 'fake' | null;
  defaultModel: string | null;
  /** The model this workspace uses. */
  model: string | null;
  disclaimer: string;
}

export interface Advice {
  summary: string;
  risk: 'low' | 'medium' | 'high';
  whyItMatters: string;
  checks: string[];
  howTuliaHandlesIt: string;
  caveats: string[];
}

export function useAdvisor() {
  return useQuery({
    queryKey: ['advisor'],
    queryFn: () => api<AdvisorStatus>('/advisor'),
    staleTime: 60_000,
  });
}
