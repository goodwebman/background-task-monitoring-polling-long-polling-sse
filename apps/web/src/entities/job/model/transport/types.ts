import type { ConnectionState, ITransportStats } from '@/shared/transport';

import type { IJobState } from '../job-state';

export interface IJobTransportOptions {
  /** Пауза между опросами. Имеет смысл только для polling. */
  readonly intervalMs?: number;
  readonly enabled?: boolean;
  /**
   * Задача дошла до терминального состояния. Вызывается один раз за сеанс —
   * из обработчика транспорта, в момент применения события.
   */
  readonly onSettled?: (status: IJobState['status']) => void;
}

/**
 * Единый контракт трёх хуков. Именно он делает переключатель транспорта одной
 * строкой, а панель метрик — общей для всех режимов.
 */
export interface IJobTransportResult {
  readonly job: IJobState | null;
  readonly connection: ConnectionState;
  readonly stats: ITransportStats;
  readonly error: string | null;
}

export type UseJobTransport = (
  jobId: string | null,
  options?: IJobTransportOptions,
) => IJobTransportResult;

export const DEFAULT_POLL_INTERVAL_MS = 1_000;
