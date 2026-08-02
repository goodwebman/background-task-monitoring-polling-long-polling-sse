import { describe, expect, it } from 'vitest';

import { buildSchedule, eventsSince } from './schedule.js';
import { toSnapshot } from './snapshot.js';
import type { IJobRow } from './types.js';

const T0 = 1_700_000_000_000;

function row(overrides: Partial<IJobRow['spec']> = {}, cancelledAt: number | null = null): IJobRow {
  return {
    id: 'job-1',
    spec: { name: 'Тест', totalSteps: 5, tickMs: 100, logEvery: 2, failAtStep: null, ...overrides },
    createdAt: T0,
    cancelledAt,
  };
}

describe('buildSchedule', () => {
  it('в момент создания есть только приёмный лог', () => {
    const schedule = buildSchedule(row(), T0);

    expect(schedule.version).toBe(1);
    expect(schedule.events[0]).toMatchObject({ seq: 1, type: 'log', ts: T0 });
    expect(schedule.finished).toBe(false);
    expect(schedule.nextEventTs).toBe(T0 + 100);
  });

  it('до первого тика новых событий нет', () => {
    expect(buildSchedule(row(), T0 + 99).version).toBe(1);
    expect(buildSchedule(row(), T0 + 100).version).toBe(2);
  });

  it('одинаков на любом инстансе — это чистая функция от строки и времени', () => {
    const at = T0 + 250;
    expect(buildSchedule(row(), at)).toEqual(buildSchedule(row(), at));
  });

  it('прогресс и логи идут по расписанию спецификации', () => {
    const schedule = buildSchedule(row(), T0 + 200);

    // seq 1 — приём, 2 — progress(1), 3 — progress(2), 4 — лог каждого 2-го шага.
    expect(schedule.events.map((event) => event.type)).toEqual([
      'log',
      'progress',
      'progress',
      'log',
    ]);
    expect(schedule.events[2]).toMatchObject({ type: 'progress', payload: { step: 2, progress: 40 } });
  });

  it('на последнем шаге задача завершается и больше не растёт', () => {
    const finished = buildSchedule(row(), T0 + 500);
    const later = buildSchedule(row(), T0 + 50_000);

    expect(finished.finished).toBe(true);
    expect(finished.nextEventTs).toBeNull();
    expect(finished.events.at(-1)).toMatchObject({ type: 'done', payload: { status: 'done' } });
    expect(later.version).toBe(finished.version);
  });

  it('failAtStep обрывает прогон ошибкой', () => {
    const schedule = buildSchedule(row({ failAtStep: 3 }), T0 + 1_000);
    const last = schedule.events.at(-1);

    expect(last).toMatchObject({ type: 'done', payload: { status: 'failed' } });
    expect(schedule.events.some((event) => event.type === 'log' && event.payload.level === 'error')).toBe(
      true,
    );
    // Шагов 5, но прогон оборвался на третьем — четвёртого прогресса быть не может.
    expect(schedule.events.filter((event) => event.type === 'progress')).toHaveLength(3);
  });

  it('отмена обрезает журнал и добавляет терминальное событие', () => {
    const cancelledAt = T0 + 250;
    const schedule = buildSchedule(row({}, cancelledAt), T0 + 10_000);

    expect(schedule.events.every((event) => event.ts <= cancelledAt)).toBe(true);
    expect(schedule.events.at(-1)).toMatchObject({
      type: 'done',
      payload: { status: 'cancelled' },
      ts: cancelledAt,
    });
  });

  it('отмена после естественного финала игнорируется', () => {
    const late = buildSchedule(row({}, T0 + 9_000), T0 + 10_000);

    expect(late.events.at(-1)).toMatchObject({ payload: { status: 'done' } });
  });

  it('уже отданные события не исчезают при отмене — курсор клиента остаётся валиден', () => {
    const at = T0 + 250;
    const before = buildSchedule(row(), at);
    const after = buildSchedule(row({}, at), at);

    expect(after.version).toBeGreaterThanOrEqual(before.version);
  });
});

describe('eventsSince', () => {
  it('отдаёт только хвост после курсора', () => {
    const schedule = buildSchedule(row(), T0 + 200);
    const { events, hasGap } = eventsSince(schedule, 2);

    expect(hasGap).toBe(false);
    expect(events.map((event) => event.seq)).toEqual([3, 4]);
  });

  it('курсор из будущего помечается разрывом — клиенту нужен снимок', () => {
    expect(eventsSince(buildSchedule(row(), T0), 99)).toEqual({ events: [], hasGap: true });
  });
});

describe('toSnapshot', () => {
  it('свёртка журнала совпадает с состоянием задачи', () => {
    const at = T0 + 300;
    const snapshot = toSnapshot(row(), buildSchedule(row(), at), at);

    expect(snapshot).toMatchObject({
      status: 'running',
      step: 3,
      progress: 60,
      totalSteps: 5,
      cursor: 5,
      serverTs: at,
    });
    expect(snapshot.logs.map((log) => log.seq)).toEqual([1, 4]);
  });

  it('у завершённой задачи прогресс ровно 100 и есть результат', () => {
    const at = T0 + 5_000;
    const snapshot = toSnapshot(row(), buildSchedule(row(), at), at);

    expect(snapshot).toMatchObject({ status: 'done', progress: 100, finishedAt: T0 + 500 });
    expect(snapshot.result).toBeTruthy();
  });

  it('лог в снимке обрезан — снимок не должен расти вместе с историей', () => {
    const long = row({ totalSteps: 400, logEvery: 1 });
    const at = T0 + 400 * 100;
    const snapshot = toSnapshot(long, buildSchedule(long, at), at, 10);

    expect(snapshot.logs).toHaveLength(10);
  });
});
