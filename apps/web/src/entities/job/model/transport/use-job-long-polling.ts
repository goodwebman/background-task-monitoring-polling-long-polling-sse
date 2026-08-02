import { useEffect, useState } from 'react';

import { createLinkedTimeoutSignal, delay, isAbortError } from '@/shared/lib';
import { Backoff, sharedClockSkew, type ConnectionState } from '@/shared/transport';

import { fetchJobSnapshot, fetchJobUpdates } from '../../api/endpoints';
import { isTerminalStatus } from '../../api/schemas';
import { applyEvents, applySnapshot, type IJobState } from '../job-state';
import { useTransportRuntime } from './runtime';
import type { IJobTransportOptions, IJobTransportResult } from './types';

/**
 * Свой потолок ожидания. Сервер обещает ответить за 25 секунд; если за 30 ответа
 * нет — между нами что-то сломалось (прокси, который не заметил смерть апстрима,
 * например) и запрос надо рвать самим, иначе цикл встанет навсегда.
 */
const REQUEST_TIMEOUT_MS = 30_000;

/**
 * Long polling: запрос висит на сервере до события или до таймаута.
 *
 * Стартуем со снимка: `?since=0` доиграл бы весь журнал, а нам нужно текущее
 * состояние и курсор. Дальше — цикл «запрос → события → следующий запрос», где
 * каждое событие доезжает поштучно, поэтому пропусков у транспорта нет.
 *
 * Реконнект тут полностью на нас: EventSource умеет переподключаться сам, а fetch
 * просто отдаёт ошибку. Без backoff с джиттером упавший сервер получил бы шквал
 * повторов от всех вкладок разом.
 */
export function useJobLongPolling(
  jobId: string | null,
  { enabled = true, onSettled }: IJobTransportOptions = {},
): IJobTransportResult {
  const runtime = useTransportRuntime(jobId, { onSettled });
  const [connection, setConnection] = useState<ConnectionState>('idle');
  const [error, setError] = useState<string | null>(null);

  const { collector, commit, jobRef, queueLatency } = runtime;

  useEffect(() => {
    if (!jobId || !enabled) return undefined;

    const controller = new AbortController();
    const backoff = new Backoff();
    let cursor = 0;

    const loadSnapshot = async (): Promise<IJobState | null> => {
      collector.recordRequestSent();
      const response = await fetchJobSnapshot(jobId, { signal: controller.signal });
      collector.recordResponse({ bodyBytes: response.bodyBytes });
      if (!response.data) return null;

      sharedClockSkew.add({
        startedAt: response.startedAt,
        finishedAt: response.finishedAt,
        serverTs: response.data.serverTs,
      });

      const { state, applied, skipped } = applySnapshot(jobRef.current, response.data);
      if (applied > 0) {
        commit(state);
        collector.recordEvents(applied, skipped);
      }
      cursor = response.data.cursor;
      return state;
    };

    const loop = async (): Promise<void> => {
      setConnection('connecting');

      try {
        const initial = await loadSnapshot();
        if (initial && isTerminalStatus(initial.status)) {
          setConnection('idle');
          return;
        }
      } catch (cause) {
        if (isAbortError(cause) || controller.signal.aborted) return;
        collector.recordError();
        setError(cause instanceof Error ? cause.message : 'Не удалось получить состояние задачи');
      }

      while (!controller.signal.aborted) {
        const attempt = createLinkedTimeoutSignal(controller.signal, REQUEST_TIMEOUT_MS);

        try {
          setConnection('live');
          collector.recordRequestSent();
          const response = await fetchJobUpdates(jobId, cursor, attempt.signal);
          collector.recordResponse({ bodyBytes: response.bodyBytes });

          const data = response.data;
          if (!data) continue;

          sharedClockSkew.add({
            startedAt: response.startedAt,
            finishedAt: response.finishedAt,
            serverTs: data.serverTs,
          });

          if (data.snapshot) {
            // Сервер сообщил, что наш курсор недостижим: события уже вытеснены
            // из журнала. Догоняем снимком, иначе останемся с дырой в состоянии.
            const { state, applied, skipped } = applySnapshot(jobRef.current, data.snapshot);
            if (applied > 0) {
              commit(state);
              collector.recordEvents(applied, skipped);
              queueLatency(data.snapshot.lastEventTs);
            }
          } else if (data.events.length > 0 && jobRef.current) {
            const { state, applied, skipped } = applyEvents(jobRef.current, data.events);
            if (applied > 0) {
              commit(state);
              collector.recordEvents(applied, skipped);
              for (const event of data.events) queueLatency(event.ts);
            }
          }

          cursor = data.cursor;
          backoff.reset();
          setError(null);

          if (jobRef.current && isTerminalStatus(jobRef.current.status)) {
            setConnection('idle');
            return;
          }
        } catch (cause) {
          if (controller.signal.aborted) return;

          collector.recordError();
          collector.recordReconnect();
          setError(
            isAbortError(cause)
              ? 'Сервер не ответил вовремя'
              : cause instanceof Error
                ? cause.message
                : 'Соединение потеряно',
          );
          setConnection('reconnecting');

          try {
            await delay(backoff.next(), controller.signal);
          } catch {
            return;
          }
        } finally {
          attempt.cancel();
        }
      }
    };

    void loop();

    return () => {
      controller.abort();
    };
  }, [jobId, enabled, collector, commit, jobRef, queueLatency]);

  return { job: runtime.job, connection, stats: runtime.stats, error };
}
