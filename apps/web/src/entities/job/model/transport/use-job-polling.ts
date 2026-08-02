import { useEffect, useState } from 'react';

import { createLinkedTimeoutSignal, isAbortError } from '@/shared/lib';
import { Backoff, sharedClockSkew, type ConnectionState } from '@/shared/transport';

import { fetchJobSnapshot } from '../../api/endpoints';
import { isTerminalStatus } from '../../api/schemas';
import { applySnapshot } from '../job-state';
import { useTransportRuntime } from './runtime';
import { DEFAULT_POLL_INTERVAL_MS, type IJobTransportOptions, type IJobTransportResult } from './types';

/** Потолок ожидания одного опроса: обычный запрос столько идти не должен. */
const REQUEST_TIMEOUT_MS = 10_000;

/** Прерванный по таймауту запрос должен читаться в UI как обрыв, а не как «Aborted». */
function describeError(cause: unknown): string {
  if (isAbortError(cause)) return 'Ответ не пришёл вовремя';
  return cause instanceof Error ? cause.message : 'Ошибка запроса';
}

/**
 * Обычный polling с условными запросами.
 *
 * Два решения, которые здесь важнее остального:
 *
 * 1. Цепочка `setTimeout`, а не `setInterval`. Интервал не ждёт ответа: стоит
 *    сети подтормозить — и запросы начинают накладываться друг на друга, а после
 *    восстановления прилетают пачкой.
 * 2. `If-None-Match` с сохранённым ETag. Без него каждый опрос тащит одно и то же
 *    тело; с ним неизменившееся состояние стоит 304 и пустого ответа. Разница
 *    видна в счётчике байт немедленно.
 *
 * Чего этот транспорт не умеет в принципе: показать события между опросами. Снимок
 * отдаёт состояние, а не историю, поэтому всё, что случилось внутри интервала,
 * попадает в счётчик пропусков.
 */
export function useJobPolling(
  jobId: string | null,
  { intervalMs = DEFAULT_POLL_INTERVAL_MS, enabled = true, onSettled }: IJobTransportOptions = {},
): IJobTransportResult {
  const runtime = useTransportRuntime(jobId, { onSettled });
  const [connection, setConnection] = useState<ConnectionState>('idle');
  const [error, setError] = useState<string | null>(null);

  const { collector, commit, jobRef, queueLatency } = runtime;

  useEffect(() => {
    if (!jobId || !enabled) return undefined;

    const controller = new AbortController();
    const backoff = new Backoff();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let etag: string | null = null;
    let stopped = false;

    const schedule = (ms: number): void => {
      if (stopped) return;
      timer = setTimeout(() => void poll(), ms);
    };

    const poll = async (): Promise<void> => {
      if (stopped) return;
      setConnection('connecting');

      // Прокси между клиентом и сервером может не заметить смерть апстрима и
      // держать запрос вечно — свой таймаут обязателен, иначе цепочка опросов
      // просто остановится на одном подвисшем запросе.
      const attempt = createLinkedTimeoutSignal(controller.signal, REQUEST_TIMEOUT_MS);

      try {
        collector.recordRequestSent();
        const response = await fetchJobSnapshot(jobId, {
          ifNoneMatch: etag,
          signal: attempt.signal,
        });

        collector.recordResponse({
          notModified: response.notModified,
          bodyBytes: response.bodyBytes,
        });
        if (response.etag) etag = response.etag;

        if (response.data) {
          sharedClockSkew.add({
            startedAt: response.startedAt,
            finishedAt: response.finishedAt,
            serverTs: response.data.serverTs,
          });

          const { state, applied, skipped } = applySnapshot(jobRef.current, response.data);
          if (applied > 0) {
            commit(state);
            collector.recordEvents(applied, skipped);
            queueLatency(response.data.lastEventTs);
          }

          if (isTerminalStatus(state.status)) {
            stopped = true;
            setConnection('idle');
            setError(null);
            return;
          }
        }

        backoff.reset();
        setError(null);
        setConnection('waiting');
        schedule(intervalMs);
      } catch (cause) {
        if (stopped || controller.signal.aborted) return;

        collector.recordError();
        setError(describeError(cause));
        setConnection('reconnecting');
        // Тот же backoff, что и у long polling: сервер лежит — не надо его добивать
        // опросами раз в секунду.
        schedule(backoff.next());
      } finally {
        attempt.cancel();
      }
    };

    void poll();

    return () => {
      stopped = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [jobId, enabled, intervalMs, collector, commit, jobRef, queueLatency]);

  return { job: runtime.job, connection, stats: runtime.stats, error };
}
