/**
 * Детерминированный журнал событий задачи.
 *
 * Это замена `job-runner.ts` + `job-store.ts` из версии под долгоживущий процесс.
 * Там события *производил* таймер и складывал в память; здесь их никто не
 * производит — они **выводятся** из записи задачи и текущего времени.
 *
 * Почему так: на serverless-платформе нет процесса, который переживёт ответ.
 * `setTimeout` на 40 тиков по 200 мс не доживёт до второго тика, а разделяемой
 * памяти между инстансами не существует. Зато сама задача здесь — имитация: её
 * поведение полностью описано спецификацией и моментом старта. Значит journal —
 * чистая функция `f(row, now)`, и любой инстанс в любой момент восстановит
 * одинаковый журнал с одинаковыми `seq`. Именно на этом держатся `?since=`,
 * `Last-Event-ID` и ETag: курсор остаётся осмысленным между разными инстансами.
 *
 * Ограничение честное и его важно понимать: приём работает ровно потому, что
 * задача детерминирована. Реальная фоновая работа (обход API, конвертация видео)
 * так не выводится — ей нужен настоящий воркер и очередь, а таблица `jobs`
 * превратилась бы в лог, который пишет воркер.
 */

import type { IJobEvent, IJobRow, JobEventInput } from './types.js';

const LOG_MESSAGES = [
  'Читаю входные данные',
  'Нормализую записи',
  'Считаю агрегаты',
  'Собираю сводную таблицу',
  'Проверяю целостность',
  'Рендерю страницы отчёта',
] as const;

/** Запланированное событие: то же, что `IJobEvent`, но `seq` ещё не присвоен. */
type IPlannedEvent = JobEventInput & { readonly ts: number };

export interface ISchedule {
  /** События, чей момент уже наступил, по возрастанию `seq`. */
  readonly events: readonly IJobEvent[];
  /** `seq` последнего наступившего события. Основа ETag. */
  readonly version: number;
  /** Задача дошла до терминального состояния — новых событий не будет никогда. */
  readonly finished: boolean;
  /**
   * Когда наступит следующее событие, или null для завершённой задачи.
   *
   * Ради этого поля всё и затевалось: long polling и SSE не опрашивают БД в
   * ожидании события, а спят ровно до его момента.
   */
  readonly nextEventTs: number | null;
}

export interface IEventsSinceResult {
  readonly events: readonly IJobEvent[];
  /**
   * true — курсор клиента недостижим (пришёл из будущего: например, состояние
   * осталось от другой задачи или от другого набора спецификаций). Дельтой не
   * обойтись, клиенту нужен снимок.
   */
  readonly hasGap: boolean;
}

/**
 * Естественный ход задачи — без учёта отмены.
 *
 * Порядок и содержимое событий один в один повторяют старый `startJobRunner`:
 * приёмный лог в момент создания, дальше по одному тику каждые `tickMs`, лог
 * каждый `logEvery`-й шаг, терминальное событие на падении или на последнем шаге.
 */
function planNaturalRun({ spec, createdAt }: IJobRow): IPlannedEvent[] {
  const { totalSteps, tickMs, logEvery, failAtStep } = spec;
  const planned: IPlannedEvent[] = [
    {
      ts: createdAt,
      type: 'log',
      payload: { level: 'info', message: `Задача принята: ${totalSteps} шагов по ${tickMs} мс` },
    },
  ];

  for (let step = 1; step <= totalSteps; step += 1) {
    const ts = createdAt + step * tickMs;
    const progress = Math.min(100, Math.round((step / totalSteps) * 100));

    planned.push({ ts, type: 'progress', payload: { progress, step, totalSteps } });

    if (step % logEvery === 0) {
      const message = LOG_MESSAGES[(step / logEvery - 1) % LOG_MESSAGES.length] ?? 'Работаю';
      planned.push({
        ts,
        type: 'log',
        payload: { level: 'info', message: `${message} (${step}/${totalSteps})` },
      });
    }

    if (failAtStep !== null && step >= failAtStep) {
      planned.push({
        ts,
        type: 'log',
        payload: { level: 'error', message: `Шаг ${step} упал: источник данных недоступен` },
      });
      planned.push({
        ts,
        type: 'done',
        payload: { status: 'failed', result: null, error: `Задача упала на шаге ${step}` },
      });
      return planned;
    }

    if (step >= totalSteps) {
      planned.push({
        ts,
        type: 'done',
        payload: {
          status: 'done',
          result: `Отчёт готов: обработано шагов — ${totalSteps}`,
          error: null,
        },
      });
      return planned;
    }
  }

  /* c8 ignore next -- недостижимо: цикл всегда доходит до терминального события */
  return planned;
}

/**
 * План с учётом отмены.
 *
 * Отмена, пришедшая позже естественного финала, игнорируется — задача успела
 * завершиться сама. Это делает `POST /cancel` идемпотентным и безопасным при
 * гонке с последним тиком: запись `cancelledAt` в БД произойдёт, но на журнал не
 * повлияет, как раньше не влиял `cancel()` у уже остановленного раннера.
 */
function planRun(row: IJobRow): IPlannedEvent[] {
  const natural = planNaturalRun(row);
  const { cancelledAt } = row;
  if (cancelledAt === null) return natural;

  const naturalEnd = natural[natural.length - 1]?.ts ?? row.createdAt;
  if (cancelledAt >= naturalEnd) return natural;

  const kept = natural.filter((event) => event.ts <= cancelledAt);
  kept.push({
    ts: cancelledAt,
    type: 'done',
    payload: { status: 'cancelled', result: null, error: 'Задача отменена пользователем' },
  });
  return kept;
}

/** Журнал задачи на момент `now`. */
export function buildSchedule(row: IJobRow, now: number = Date.now()): ISchedule {
  const planned = planRun(row);
  const events: IJobEvent[] = [];

  for (const [index, event] of planned.entries()) {
    if (event.ts > now) {
      return { events, version: events.length, finished: false, nextEventTs: event.ts };
    }
    events.push({ ...event, seq: index + 1 });
  }

  return { events, version: events.length, finished: true, nextEventTs: null };
}

/** Дельта от курсора. `hasGap` — курсор из будущего, нужен снимок. */
export function eventsSince(schedule: ISchedule, cursor: number): IEventsSinceResult {
  if (cursor > schedule.version) return { events: [], hasGap: true };
  return { events: schedule.events.filter((event) => event.seq > cursor), hasGap: false };
}
