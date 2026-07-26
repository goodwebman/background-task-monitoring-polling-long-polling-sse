import { JobAlreadyFinishedError } from './errors.js';
import type { JobStore } from './job-store.js';
import type { JobTerminalStatus } from './types.js';

export interface IJobRunnerHandle {
  readonly jobId: string;
  /** Досрочно завершает задачу и снимает таймер. Повторный вызов — no-op. */
  cancel: (status?: Extract<JobTerminalStatus, 'cancelled' | 'failed'>) => void;
  readonly isRunning: boolean;
}

const LOG_MESSAGES = [
  'Читаю входные данные',
  'Нормализую записи',
  'Считаю агрегаты',
  'Собираю сводную таблицу',
  'Проверяю целостность',
  'Рендерю страницы отчёта',
] as const;

/**
 * Имитация «тяжёлой» задачи: цепочка `setTimeout`, а не `setInterval`.
 *
 * Разница принципиальна ровно та же, что и на клиенте в polling: `setInterval`
 * при подтормаживании event loop копит вызовы, цепочка — нет.
 */
export function startJobRunner(store: JobStore, jobId: string): IJobRunnerHandle {
  const record = store.require(jobId);
  const { totalSteps, tickMs, logEvery, failAtStep } = record.spec;

  let timer: NodeJS.Timeout | null = null;
  let step = 0;
  let finished = false;

  const stop = (): void => {
    finished = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const finish = (status: JobTerminalStatus, result: string | null, error: string | null): void => {
    stop();
    try {
      store.append(jobId, { type: 'done', payload: { status, result, error } });
    } catch (cause) {
      // Задача уже завершена другим путём (гонка cancel и последнего тика) — это норма.
      if (!(cause instanceof JobAlreadyFinishedError)) throw cause;
    }
  };

  const tick = (): void => {
    if (finished) return;

    step += 1;
    const progress = Math.min(100, Math.round((step / totalSteps) * 100));
    store.append(jobId, { type: 'progress', payload: { progress, step, totalSteps } });

    if (step % logEvery === 0) {
      const message = LOG_MESSAGES[(step / logEvery - 1) % LOG_MESSAGES.length] ?? 'Работаю';
      store.append(jobId, {
        type: 'log',
        payload: { level: 'info', message: `${message} (${step}/${totalSteps})` },
      });
    }

    if (failAtStep !== null && step >= failAtStep) {
      store.append(jobId, {
        type: 'log',
        payload: { level: 'error', message: `Шаг ${step} упал: источник данных недоступен` },
      });
      finish('failed', null, `Задача упала на шаге ${step}`);
      return;
    }

    if (step >= totalSteps) {
      finish('done', `Отчёт готов: обработано шагов — ${totalSteps}`, null);
      return;
    }

    timer = setTimeout(tick, tickMs);
  };

  store.append(jobId, {
    type: 'log',
    payload: { level: 'info', message: `Задача принята: ${totalSteps} шагов по ${tickMs} мс` },
  });
  timer = setTimeout(tick, tickMs);

  return {
    jobId,
    get isRunning() {
      return !finished;
    },
    cancel: (status = 'cancelled') => {
      if (finished) return;
      finish(
        status,
        null,
        status === 'cancelled' ? 'Задача отменена пользователем' : 'Задача остановлена',
      );
    },
  };
}
