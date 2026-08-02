import type { ISchedule } from './schedule.js';
import type { IJobRow, IJobSnapshot, IJobSummary, ILogEntry, JobStatus } from './types.js';

/** Сколько последних записей лога уезжает в снимок. */
export const SNAPSHOT_LOG_LIMIT = 50;

interface IFoldedState {
  status: JobStatus;
  progress: number;
  step: number;
  result: string | null;
  error: string | null;
  finishedAt: number | null;
  logs: ILogEntry[];
  lastEventTs: number | null;
}

/**
 * Свёртка журнала в состояние.
 *
 * Ровно эту логику повторяет клиентский reducer (`applyEvents` в web) — она и
 * должна читаться как спецификация транспортного контракта: снимок из polling и
 * состояние, набранное из событий SSE, обязаны совпасть.
 */
function fold(schedule: ISchedule): IFoldedState {
  const state: IFoldedState = {
    status: 'queued',
    progress: 0,
    step: 0,
    result: null,
    error: null,
    finishedAt: null,
    logs: [],
    lastEventTs: null,
  };

  for (const event of schedule.events) {
    state.lastEventTs = event.ts;

    switch (event.type) {
      case 'progress': {
        state.status = 'running';
        state.progress = event.payload.progress;
        state.step = event.payload.step;
        break;
      }
      case 'log': {
        state.logs.push({
          seq: event.seq,
          ts: event.ts,
          level: event.payload.level,
          message: event.payload.message,
        });
        break;
      }
      case 'done': {
        state.status = event.payload.status;
        state.result = event.payload.result;
        state.error = event.payload.error;
        state.finishedAt = event.ts;
        if (event.payload.status === 'done') state.progress = 100;
        break;
      }
    }
  }

  return state;
}

/**
 * Снимок состояния задачи — то, что видит polling.
 *
 * Лог обрезан сознательно: снимок отдаётся на каждый опрос, и полная история
 * превратила бы «дешёвый» polling в качалку мегабайт. Это же и показывает предел
 * подхода «отдать текущее состояние» — промежуточные события в него не помещаются.
 */
export function toSnapshot(
  row: IJobRow,
  schedule: ISchedule,
  now: number = Date.now(),
  logLimit: number = SNAPSHOT_LOG_LIMIT,
): IJobSnapshot {
  const state = fold(schedule);

  return {
    id: row.id,
    name: row.spec.name,
    status: state.status,
    progress: state.progress,
    step: state.step,
    totalSteps: row.spec.totalSteps,
    logs: state.logs.slice(-logLimit),
    result: state.result,
    error: state.error,
    createdAt: row.createdAt,
    finishedAt: state.finishedAt,
    cursor: schedule.version,
    lastEventTs: state.lastEventTs ?? row.createdAt,
    serverTs: now,
  };
}

/** Короткая карточка для списка задач — без журнала и без логов. */
export function toSummary(row: IJobRow, schedule: ISchedule): IJobSummary {
  const state = fold(schedule);

  return {
    id: row.id,
    name: row.spec.name,
    status: state.status,
    progress: state.progress,
    createdAt: row.createdAt,
  };
}
