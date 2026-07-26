import { describe, expect, it } from 'vitest';

import type { IJobEvent, IJobSnapshot } from '../api/schemas';
import {
  applyEvents,
  applySnapshot,
  jobStateFromSnapshot,
  MAX_CLIENT_LOGS,
  type IJobState,
} from './job-state';

function makeSnapshot(overrides: Partial<IJobSnapshot> = {}): IJobSnapshot {
  return {
    id: 'job-1',
    name: 'Отчёт',
    status: 'running',
    progress: 20,
    step: 2,
    totalSteps: 10,
    logs: [],
    result: null,
    error: null,
    createdAt: 1_000,
    finishedAt: null,
    cursor: 4,
    lastEventTs: 1_900,
    serverTs: 2_000,
    ...overrides,
  };
}

function progressEvent(seq: number, progress: number): IJobEvent {
  return { seq, ts: 1_000 + seq, type: 'progress', payload: { progress, step: seq, totalSteps: 10 } };
}

function logEvent(seq: number, message: string): IJobEvent {
  return { seq, ts: 1_000 + seq, type: 'log', payload: { level: 'info', message } };
}

describe('applySnapshot', () => {
  it('строит состояние с нуля', () => {
    const { state, skipped } = applySnapshot(null, makeSnapshot());

    expect(state).toMatchObject({ id: 'job-1', progress: 20, cursor: 4 });
    expect(skipped).toBe(0);
  });

  it('считает пропущенными все события между снимками, кроме показанного', () => {
    const first = applySnapshot(null, makeSnapshot({ cursor: 4 })).state;

    const { skipped, applied } = applySnapshot(first, makeSnapshot({ cursor: 11, progress: 70 }));

    // Курсор прыгнул на 7 событий, а UI показал одно состояние.
    expect(skipped).toBe(6);
    expect(applied).toBe(1);
  });

  it('не откатывает состояние на устаревшем ответе', () => {
    const current = applySnapshot(null, makeSnapshot({ cursor: 10, progress: 60 })).state;

    const { state, applied } = applySnapshot(current, makeSnapshot({ cursor: 6, progress: 30 }));

    expect(state).toBe(current);
    expect(applied).toBe(0);
  });

  it('склеивает логи: снимок несёт только хвост', () => {
    const withHistory: IJobState = {
      ...jobStateFromSnapshot(makeSnapshot({ cursor: 2 })),
      logs: [{ seq: 1, ts: 1, level: 'info', message: 'старая строка' }],
    };

    const { state } = applySnapshot(
      withHistory,
      makeSnapshot({ cursor: 5, logs: [{ seq: 5, ts: 5, level: 'info', message: 'новая строка' }] }),
    );

    expect(state.logs.map((entry) => entry.message)).toEqual(['старая строка', 'новая строка']);
  });

  it('не дублирует строки лога, пришедшие повторно', () => {
    const entry = { seq: 3, ts: 3, level: 'info' as const, message: 'одна строка' };
    const first = applySnapshot(null, makeSnapshot({ cursor: 3, logs: [entry] })).state;

    const { state } = applySnapshot(first, makeSnapshot({ cursor: 4, logs: [entry] }));

    expect(state.logs).toHaveLength(1);
  });

  it('смена задачи полностью заменяет состояние', () => {
    const first = applySnapshot(null, makeSnapshot({ id: 'job-1', cursor: 9 })).state;

    const { state, skipped } = applySnapshot(first, makeSnapshot({ id: 'job-2', cursor: 2 }));

    expect(state.id).toBe('job-2');
    expect(state.cursor).toBe(2);
    expect(skipped).toBe(0);
  });
});

describe('applyEvents', () => {
  const base = applySnapshot(null, makeSnapshot({ cursor: 1, progress: 0, status: 'queued' })).state;

  it('применяет события по порядку и двигает курсор', () => {
    const { state, applied } = applyEvents(base, [progressEvent(2, 20), progressEvent(3, 30)]);

    expect(state).toMatchObject({ status: 'running', progress: 30, step: 3, cursor: 3 });
    expect(applied).toBe(2);
  });

  it('игнорирует события, которые уже применены', () => {
    const once = applyEvents(base, [progressEvent(2, 20)]).state;

    const { state, applied } = applyEvents(once, [progressEvent(2, 20), progressEvent(3, 30)]);

    expect(applied).toBe(1);
    expect(state.cursor).toBe(3);
  });

  it('при доигрывании после реконнекта лог не задваивается', () => {
    const withLog = applyEvents(base, [logEvent(2, 'шаг 1')]).state;

    const { state } = applyEvents(withLog, [logEvent(2, 'шаг 1'), logEvent(3, 'шаг 2')]);

    expect(state.logs.map((entry) => entry.message)).toEqual(['шаг 1', 'шаг 2']);
  });

  it('видит дыру в нумерации и считает пропуски', () => {
    const { state, skipped, applied } = applyEvents(base, [progressEvent(6, 60)]);

    expect(skipped).toBe(4);
    expect(applied).toBe(1);
    expect(state.cursor).toBe(6);
  });

  it('done переводит в терминальное состояние и добивает прогресс', () => {
    const { state } = applyEvents(base, [
      progressEvent(2, 90),
      { seq: 3, ts: 3, type: 'done', payload: { status: 'done', result: 'готово', error: null } },
    ]);

    expect(state).toMatchObject({ status: 'done', progress: 100, result: 'готово', finishedAt: 3 });
  });

  it('failed не добивает прогресс до 100', () => {
    const { state } = applyEvents(base, [
      progressEvent(2, 40),
      { seq: 3, ts: 3, type: 'done', payload: { status: 'failed', result: null, error: 'упало' } },
    ]);

    expect(state).toMatchObject({ status: 'failed', progress: 40, error: 'упало' });
  });

  it('пустой список событий возвращает то же состояние', () => {
    const { state, applied } = applyEvents(base, []);

    expect(state).toBe(base);
    expect(applied).toBe(0);
  });

  it('обрезает лог до лимита', () => {
    const events = Array.from({ length: MAX_CLIENT_LOGS + 20 }, (_, index) =>
      logEvent(index + 2, `строка ${index}`),
    );

    const { state } = applyEvents(base, events);

    expect(state.logs).toHaveLength(MAX_CLIENT_LOGS);
    expect(state.logs.at(-1)?.message).toBe(`строка ${MAX_CLIENT_LOGS + 19}`);
  });
});
