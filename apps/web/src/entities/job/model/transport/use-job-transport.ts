import type { TransportKind } from '@/shared/transport';

import type { IJobTransportOptions, IJobTransportResult } from './types';
import { useJobLongPolling } from './use-job-long-polling';
import { useJobPolling } from './use-job-polling';
import { useJobSse } from './use-job-sse';

/**
 * Переключатель транспорта.
 *
 * Все три хука вызываются безусловно — правила хуков не допускают вызов по
 * условию, — но живым остаётся ровно один: остальные получают `enabled: false`
 * и не открывают ни одного соединения.
 *
 * Ради этого и был нужен единый контракт: смена транспорта не меняет ни строчки
 * в UI, а панель метрик сравнивает режимы по одним и тем же счётчикам.
 */
export function useJobTransport(
  transport: TransportKind,
  jobId: string | null,
  options: IJobTransportOptions = {},
): IJobTransportResult {
  const polling = useJobPolling(jobId, { ...options, enabled: transport === 'polling' });
  const longPolling = useJobLongPolling(jobId, {
    ...options,
    enabled: transport === 'long-polling',
  });
  const sse = useJobSse(jobId, { ...options, enabled: transport === 'sse' });

  switch (transport) {
    case 'polling':
      return polling;
    case 'long-polling':
      return longPolling;
    case 'sse':
      return sse;
  }
}
