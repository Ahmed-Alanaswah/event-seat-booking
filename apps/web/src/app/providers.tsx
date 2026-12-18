'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { ApiNetworkError, ApiRequestError } from '@/lib/api-client';

/** Reads are retried after network errors and 5xx answers; a 4xx answer will not change. */
function retryRead(failureCount: number, error: unknown): boolean {
  if (failureCount >= 3) return false;
  if (error instanceof ApiNetworkError) return true;
  return error instanceof ApiRequestError && error.status >= 500;
}

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { retry: retryRead, staleTime: 0, refetchOnWindowFocus: true },
          // Writes are never retried by default; the booking actions opt in with their own rule.
          mutations: { retry: false },
        },
      }),
  );
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
