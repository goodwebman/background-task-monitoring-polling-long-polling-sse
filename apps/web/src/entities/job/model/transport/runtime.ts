import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { useLazyValue } from '@/shared/lib';
import {
  observeApiTransferSize,
  sharedClockSkew,
  TransportStatsCollector,
  type ITransportStats,
} from '@/shared/transport';

import { isTerminalStatus } from '../../api/schemas';
import type { IJobState } from '../job-state';

export interface ITransportRuntimeOptions {
  /**
   * Задача дошла до терминального состояния. Именно событие, а не производное
   * состояние: потребителю нужен момент перехода, и приходит он из обработчика
   * транспорта, а не из рендера.
   */
  readonly onSettled?: ((status: IJobState['status']) => void) | undefined;
}

export interface ITransportRuntime {
  readonly collector: TransportStatsCollector;
  readonly stats: ITransportStats;
  readonly job: IJobState | null;
  /** Актуальное состояние для чтения из асинхронных циклов — без stale closure. */
  readonly jobRef: { current: IJobState | null };
  readonly commit: (next: IJobState) => void;
  /**
   * Кладёт серверную метку времени события в очередь замера. Реальная задержка
   * считается после коммита, а не в момент получения: меряем путь «событие на
   * сервере → пиксели на экране», а не «событие → парсинг JSON».
   */
  readonly queueLatency: (serverTs: number) => void;
}

/**
 * Общая обвязка для всех трёх транспортов: состояние задачи, счётчики и замер
 * задержки. Хуки отличаются только способом добычи событий.
 *
 * Сброса состояния тут нет намеренно. Смена задачи или транспорта — это не «почини
 * состояние эффектом», а другая жизнь: потребитель монтирует виджет с новым `key`,
 * и хук стартует с чистого листа. Так не бывает кадра, где новый транспорт показывает
 * чужие счётчики.
 */
export function useTransportRuntime(
  jobId: string | null,
  { onSettled }: ITransportRuntimeOptions = {},
): ITransportRuntime {
  const collector = useLazyValue(() => new TransportStatsCollector());
  const [job, setJob] = useState<IJobState | null>(null);
  const jobRef = useRef<IJobState | null>(null);
  const pendingLatency = useRef<number[]>([]);
  const settledRef = useRef(false);

  const stats = useSyncExternalStore(collector.subscribe, collector.getSnapshot);

  // Колбэк читается через ref, а не через deps: он приходит из пропсов
  // потребителя, а `commit` обязан остаться стабильным — он сидит в deps
  // эффектов всех трёх транспортов, и его пересоздание переоткрывало бы
  // соединение на каждый рендер родителя.
  const onSettledRef = useRef(onSettled);
  useEffect(() => {
    onSettledRef.current = onSettled;
  });

  const commit = useCallback((next: IJobState) => {
    jobRef.current = next;
    setJob(next);

    // Ровно один раз за жизнь хука: смена задачи или транспорта — это ремоунт,
    // и флаг вместе с остальным состоянием стартует заново.
    if (!settledRef.current && isTerminalStatus(next.status)) {
      settledRef.current = true;
      onSettledRef.current?.(next.status);
    }
  }, []);

  const queueLatency = useCallback((serverTs: number) => {
    pendingLatency.current.push(serverTs);
  }, []);

  // Без deps: эффект должен отработать после каждого коммита, иначе замер
  // «до отрисовки» превратится в замер «до следующего рендера».
  useEffect(() => {
    if (pendingLatency.current.length === 0) return;

    const now = Date.now();
    for (const serverTs of pendingLatency.current) {
      collector.recordLatency(now - sharedClockSkew.toClientTime(serverTs));
    }
    pendingLatency.current = [];
    collector.setClockSkew(sharedClockSkew.skewMs);
  });

  // Байты с провода прилетают из Performance API асинхронно и только по
  // завершённым ответам — для SSE записей не будет вовсе.
  useEffect(() => {
    if (!jobId) return undefined;
    return observeApiTransferSize(`/api/jobs/${jobId}`, (bytes) => collector.recordWireBytes(bytes));
  }, [jobId, collector]);

  return { collector, stats, job, jobRef, commit, queueLatency };
}
