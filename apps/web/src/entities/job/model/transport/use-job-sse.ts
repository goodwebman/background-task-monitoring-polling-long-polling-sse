import { useEffect, useState } from 'react';

import { utf8ByteLength } from '@/shared/lib';
import { type ConnectionState } from '@/shared/transport';

import { buildStreamUrl } from '../../api/endpoints';
import { isTerminalStatus, jobEventSchema, jobSnapshotSchema } from '../../api/schemas';
import { applyEvents, applySnapshot } from '../job-state';
import { useTransportRuntime } from './runtime';
import type { IJobTransportOptions, IJobTransportResult } from './types';

/**
 * Сколько молчания считаем обрывом. Сервер шлёт heartbeat раз в 5 секунд, так что
 * 12 — это два пропущенных подряд плюс запас на паузу вкладки.
 */
const STALE_TIMEOUT_MS = 12_000;

/**
 * Оценка размера кадра на проводе.
 *
 * EventSource принципиально не отдаёт байты: `PerformanceResourceTiming` появляется
 * только у завершённых ответов, а поток не завершается. Поэтому реконструируем кадр
 * из того, что известно — это оценка, и в UI она помечена как оценка. Заголовки
 * ответа сюда не входят: их платят один раз за соединение, а не за событие.
 */
function estimateFrameBytes(type: string, id: string, data: string): number {
  return utf8ByteLength(`id: ${id}\nevent: ${type}\ndata: ${data}\n\n`);
}

/**
 * SSE через EventSource.
 *
 * Что даёт браузер бесплатно: одно соединение на всю задачу, автоматический
 * реконнект и `Last-Event-ID` при нём — сервер по этому курсору доигрывает
 * пропущенное, а клиент отбрасывает уже применённое по `seq`.
 *
 * Чего браузер не умеет — заметить, что канал мёртв, пока сокет формально открыт.
 * Ровно так ведёт себя любой прокси между клиентом и сервером (dev-сервер Vite тут
 * ничем не лучше nginx): апстрим умер, а соединение с браузером висит открытым, и
 * поток просто замолкает навсегда. Поэтому есть watchdog: нет ни события, ни
 * heartbeat дольше `STALE_TIMEOUT_MS` — рвём сами и переподключаемся с курсором.
 *
 * Закрывать поток после терминального события тоже приходится руками: иначе
 * закрытое сервером соединение браузер воспримет как обрыв и начнёт ходить по
 * кругу за уже завершённой задачей.
 */
export function useJobSse(
  jobId: string | null,
  { enabled = true, onSettled }: IJobTransportOptions = {},
): IJobTransportResult {
  const runtime = useTransportRuntime(jobId, { onSettled });
  // Стартовое состояние выводится из props, а не выставляется эффектом: хук
  // пересоздаётся вместе с виджетом при смене задачи или транспорта.
  const [connection, setConnection] = useState<ConnectionState>(() =>
    jobId && enabled ? 'connecting' : 'idle',
  );
  const [error, setError] = useState<string | null>(null);

  const { collector, commit, jobRef, queueLatency } = runtime;

  useEffect(() => {
    if (!jobId || !enabled) return undefined;

    // Локальная копия: внутри объявлений функций TS теряет сужение типа, а вместе
    // с ним и гарантию, что задача выбрана.
    const id = jobId;
    let source: EventSource | null = null;
    let staleTimer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;

    const armWatchdog = (): void => {
      clearTimeout(staleTimer);
      staleTimer = setTimeout(onStale, STALE_TIMEOUT_MS);
    };

    const closeSource = (): void => {
      if (!source) return;
      detachListeners(source);
      source.close();
      source = null;
    };

    const finish = (): void => {
      clearTimeout(staleTimer);
      closeSource();
      setConnection('idle');
    };

    function onStale(): void {
      if (disposed) return;

      collector.recordError();
      collector.recordReconnect();
      setConnection('reconnecting');
      setError('Поток замолчал — переподключаюсь');
      closeSource();
      connect(jobRef.current?.cursor ?? null);
    }

    const onOpen = (): void => {
      setConnection('live');
      setError(null);
      armWatchdog();
    };

    // Heartbeat — единственное доказательство, что канал жив, когда событий нет.
    const onHeartbeat = (): void => {
      armWatchdog();
      setConnection('live');
    };

    const onSnapshot = (event: MessageEvent<string>): void => {
      armWatchdog();
      collector.recordBytes(estimateFrameBytes('snapshot', event.lastEventId, event.data));

      try {
        const snapshot = jobSnapshotSchema.parse(JSON.parse(event.data));
        const { state, applied, skipped } = applySnapshot(jobRef.current, snapshot);
        if (applied > 0) {
          commit(state);
          collector.recordEvents(applied, skipped);
          queueLatency(snapshot.lastEventTs);
        }
        if (isTerminalStatus(state.status)) finish();
      } catch {
        collector.recordError();
        setError('Не удалось разобрать снимок состояния');
      }
    };

    const onJobEvent = (event: MessageEvent<string>): void => {
      armWatchdog();
      collector.recordBytes(estimateFrameBytes(event.type, event.lastEventId, event.data));

      const current = jobRef.current;
      if (!current) return;

      try {
        const jobEvent = jobEventSchema.parse(JSON.parse(event.data));
        const { state, applied, skipped } = applyEvents(current, [jobEvent]);
        if (applied > 0) {
          commit(state);
          collector.recordEvents(applied, skipped);
          queueLatency(jobEvent.ts);
        }
        if (isTerminalStatus(state.status)) finish();
      } catch {
        collector.recordError();
        setError('Не удалось разобрать событие');
      }
    };

    const onError = (): void => {
      if (disposed || !source) return;

      // CONNECTING после ошибки — браузер уже планирует повтор с Last-Event-ID.
      if (source.readyState === EventSource.CONNECTING) {
        collector.recordError();
        collector.recordReconnect();
        // Браузер сейчас пошлёт новый GET с Last-Event-ID — это ещё один запрос.
        collector.recordRequestSent();
        setConnection('reconnecting');
        setError('Соединение потеряно, переподключаюсь');
        armWatchdog();
        return;
      }
      if (source.readyState === EventSource.CLOSED) {
        clearTimeout(staleTimer);
        collector.recordError();
        setConnection('error');
        setError('Поток закрыт сервером');
      }
    };

    const LISTENERS: ReadonlyArray<[string, EventListener]> = [
      ['open', onOpen],
      ['heartbeat', onHeartbeat],
      ['snapshot', onSnapshot as EventListener],
      ['progress', onJobEvent as EventListener],
      ['log', onJobEvent as EventListener],
      ['done', onJobEvent as EventListener],
      ['error', onError],
    ];

    function attachListeners(target: EventSource): void {
      for (const [type, listener] of LISTENERS) target.addEventListener(type, listener);
    }

    function detachListeners(target: EventSource): void {
      for (const [type, listener] of LISTENERS) target.removeEventListener(type, listener);
    }

    function connect(cursor: number | null): void {
      const next = new EventSource(buildStreamUrl(id, cursor));
      source = next;
      attachListeners(next);
      collector.recordRequestSent();
      armWatchdog();
    }

    collector.markBytesEstimated();
    connect(null);

    return () => {
      disposed = true;
      clearTimeout(staleTimer);
      closeSource();
    };
  }, [jobId, enabled, collector, commit, jobRef, queueLatency]);

  return { job: runtime.job, connection, stats: runtime.stats, error };
}
