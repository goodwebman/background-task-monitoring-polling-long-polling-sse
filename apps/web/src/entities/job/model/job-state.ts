import type { IJobEvent, IJobSnapshot, ILogEntry, JobStatus } from '../api/schemas';

/** Сколько строк лога держим на клиенте. */
export const MAX_CLIENT_LOGS = 300;

export interface IJobState {
  readonly id: string;
  readonly name: string;
  readonly status: JobStatus;
  readonly progress: number;
  readonly step: number;
  readonly totalSteps: number;
  readonly logs: readonly ILogEntry[];
  readonly result: string | null;
  readonly error: string | null;
  readonly createdAt: number;
  readonly finishedAt: number | null;
  /** `seq` последнего учтённого события. Ключ ко всему: по нему идут и дедуп, и подсчёт пропусков. */
  readonly cursor: number;
}

export interface IApplyResult {
  readonly state: IJobState;
  /** Сколько событий реально изменило состояние. */
  readonly applied: number;
  /**
   * Сколько событий проскочило мимо UI: курсор перепрыгнул через них.
   * У polling это норма (снимок вместо потока), у SSE — признак дыры.
   */
  readonly skipped: number;
}

export function jobStateFromSnapshot(snapshot: IJobSnapshot): IJobState {
  return {
    id: snapshot.id,
    name: snapshot.name,
    status: snapshot.status,
    progress: snapshot.progress,
    step: snapshot.step,
    totalSteps: snapshot.totalSteps,
    logs: snapshot.logs,
    result: snapshot.result,
    error: snapshot.error,
    createdAt: snapshot.createdAt,
    finishedAt: snapshot.finishedAt,
    cursor: snapshot.cursor,
  };
}

/** Логи склеиваем по `seq`: снимок несёт только хвост, а у клиента уже может быть история. */
function mergeLogs(current: readonly ILogEntry[], incoming: readonly ILogEntry[]): ILogEntry[] {
  if (incoming.length === 0) return [...current];

  const bySeq = new Map<number, ILogEntry>();
  for (const entry of current) bySeq.set(entry.seq, entry);
  for (const entry of incoming) bySeq.set(entry.seq, entry);

  const merged = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
  return merged.length > MAX_CLIENT_LOGS ? merged.slice(-MAX_CLIENT_LOGS) : merged;
}

/**
 * Применяет снимок состояния — то, чем живёт polling.
 *
 * Снимок всегда «правее» событий: он и есть текущее состояние сервера. Но по нему
 * видно только результат, поэтому все события между прошлым и новым курсором
 * считаются пропущенными: их UI поштучно не показал.
 */
export function applySnapshot(prev: IJobState | null, snapshot: IJobSnapshot): IApplyResult {
  const next = jobStateFromSnapshot(snapshot);

  if (!prev || prev.id !== snapshot.id) {
    return { state: next, applied: snapshot.cursor > 0 ? 1 : 0, skipped: 0 };
  }

  if (snapshot.cursor <= prev.cursor) {
    // Ответ устарел (гонка запросов) — состояние не откатываем.
    return { state: prev, applied: 0, skipped: 0 };
  }

  return {
    state: { ...next, logs: mergeLogs(prev.logs, snapshot.logs) },
    applied: 1,
    skipped: snapshot.cursor - prev.cursor - 1,
  };
}

function applyOne(state: IJobState, event: IJobEvent): IJobState {
  switch (event.type) {
    case 'progress':
      return {
        ...state,
        status: 'running',
        progress: event.payload.progress,
        step: event.payload.step,
        totalSteps: event.payload.totalSteps,
        cursor: event.seq,
      };
    case 'log': {
      const entry: ILogEntry = {
        seq: event.seq,
        ts: event.ts,
        level: event.payload.level,
        message: event.payload.message,
      };
      const logs = [...state.logs, entry];
      return {
        ...state,
        logs: logs.length > MAX_CLIENT_LOGS ? logs.slice(-MAX_CLIENT_LOGS) : logs,
        cursor: event.seq,
      };
    }
    case 'done':
      return {
        ...state,
        status: event.payload.status,
        progress: event.payload.status === 'done' ? 100 : state.progress,
        result: event.payload.result,
        error: event.payload.error,
        finishedAt: event.ts,
        cursor: event.seq,
      };
  }
}

/**
 * Применяет поток событий — то, чем живут long polling и SSE.
 *
 * События с `seq` не больше текущего курсора отбрасываются: при реконнекте сервер
 * честно доигрывает историю, и без дедупа лог задвоился бы.
 */
export function applyEvents(prev: IJobState, events: readonly IJobEvent[]): IApplyResult {
  let state = prev;
  let applied = 0;
  let skipped = 0;

  for (const event of events) {
    if (event.seq <= state.cursor) continue;
    skipped += event.seq - state.cursor - 1;
    state = applyOne(state, event);
    applied += 1;
  }

  return { state, applied, skipped };
}
