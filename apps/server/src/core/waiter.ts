import type { JobStore } from './job-store.js';
import type { IJobEvent } from './types.js';

export interface IWaitResult {
  readonly events: readonly IJobEvent[];
  /** Курсор клиента недостижим — вместо дельты нужно отдать снимок. */
  readonly hasGap: boolean;
  /** Событий не появилось за отведённое время: обычный «пустой» ответ long polling. */
  readonly timedOut: boolean;
}

export interface IWaitOptions {
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function createAbortError(): Error {
  const error = new Error('Long poll aborted');
  error.name = 'AbortError';
  return error;
}

/**
 * Ядро long polling: держит запрос, пока не появятся события или не выйдет таймаут.
 *
 * Три обязательства, на которых обычно и горят самописные реализации:
 * 1. Готовые события отдаём сразу, не дожидаясь следующего — иначе клиент отстаёт
 *    на одно событие навсегда.
 * 2. Резолв откладываем на микротаск: продюсер часто дописывает несколько событий
 *    в одном тике (progress + log), и так они уедут одним ответом без задержки.
 * 3. Подписка, таймер и обработчик abort снимаются ровно один раз в любом исходе.
 *    Без этого каждое оборванное соединение оставляет висеть слушателя.
 */
export function waitForEvents(
  store: JobStore,
  jobId: string,
  cursor: number,
  { timeoutMs, signal }: IWaitOptions,
): Promise<IWaitResult> {
  const pending = store.getEventsSince(jobId, cursor);
  if (pending.hasGap || pending.events.length > 0) {
    return Promise.resolve({ ...pending, timedOut: false });
  }

  if (signal?.aborted) return Promise.reject(createAbortError());

  return new Promise<IWaitResult>((resolve, reject) => {
    let settled = false;
    let timer: NodeJS.Timeout | null = null;
    let unsubscribe: (() => void) | null = null;

    const cleanup = (): void => {
      settled = true;
      if (timer !== null) clearTimeout(timer);
      unsubscribe?.();
      signal?.removeEventListener('abort', onAbort);
    };

    function onAbort(): void {
      if (settled) return;
      cleanup();
      reject(createAbortError());
    }

    const onEvent = (): void => {
      if (settled) return;
      settled = true;
      // Микротаск: даём продюсеру дописать все события текущего тика.
      queueMicrotask(() => {
        const batch = store.getEventsSince(jobId, cursor);
        cleanup();
        resolve({ ...batch, timedOut: false });
      });
    };

    unsubscribe = store.subscribe(jobId, onEvent);
    signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => {
      if (settled) return;
      cleanup();
      resolve({ events: [], hasGap: false, timedOut: true });
    }, timeoutMs);
  });
}
