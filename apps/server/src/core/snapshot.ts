import type { IJobRecord, IJobSnapshot } from './types.js';

/** Сколько последних записей лога уезжает в снимок. */
export const SNAPSHOT_LOG_LIMIT = 50;

/**
 * Снимок состояния задачи — то, что видит polling.
 *
 * Лог обрезан сознательно: снимок отдаётся на каждый опрос, и полная история
 * превратила бы «дешёвый» polling в качалку мегабайт. Это же и показывает предел
 * подхода «отдать текущее состояние» — промежуточные события в него не помещаются.
 */
export function toSnapshot(record: IJobRecord, logLimit = SNAPSHOT_LOG_LIMIT): IJobSnapshot {
  return {
    id: record.id,
    name: record.spec.name,
    status: record.status,
    progress: record.progress,
    step: record.step,
    totalSteps: record.spec.totalSteps,
    logs: record.logs.slice(-logLimit),
    result: record.result,
    error: record.error,
    createdAt: record.createdAt,
    finishedAt: record.finishedAt,
    cursor: record.version,
    lastEventTs: record.events.at(-1)?.ts ?? record.createdAt,
    serverTs: Date.now(),
  };
}
