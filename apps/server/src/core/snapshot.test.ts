import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { JobStore } from './job-store.js';
import { SNAPSHOT_LOG_LIMIT, toSnapshot } from './snapshot.js';
import type { IJobSpec } from './types.js';

const SPEC: IJobSpec = {
  name: 'Генерация отчёта',
  totalSteps: 10,
  tickMs: 100,
  logEvery: 1,
  failAtStep: null,
};

describe('toSnapshot', () => {
  let store: JobStore;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    store = new JobStore();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('собирает состояние задачи с курсором последней версии', () => {
    const record = store.create(SPEC);
    store.append(record.id, {
      type: 'progress',
      payload: { progress: 30, step: 3, totalSteps: 10 },
    });

    const snapshot = toSnapshot(record);

    expect(snapshot).toMatchObject({
      id: record.id,
      name: 'Генерация отчёта',
      status: 'running',
      progress: 30,
      step: 3,
      totalSteps: 10,
      cursor: 1,
      serverTs: 1_700_000_000_000,
    });
  });

  it('обрезает лог до последних записей — снимок не таскает всю историю', () => {
    const record = store.create(SPEC);
    for (let i = 1; i <= SNAPSHOT_LOG_LIMIT + 20; i += 1) {
      store.append(record.id, { type: 'log', payload: { level: 'info', message: `строка ${i}` } });
    }

    const snapshot = toSnapshot(record);

    expect(snapshot.logs).toHaveLength(SNAPSHOT_LOG_LIMIT);
    expect(snapshot.logs.at(-1)?.message).toBe(`строка ${SNAPSHOT_LOG_LIMIT + 20}`);
  });

  it('lastEventTs — время последнего события', () => {
    const record = store.create(SPEC);
    store.append(record.id, { type: 'log', payload: { level: 'info', message: 'старт' } });
    vi.setSystemTime(1_700_000_003_000);
    store.append(record.id, {
      type: 'progress',
      payload: { progress: 10, step: 1, totalSteps: 10 },
    });

    expect(toSnapshot(record).lastEventTs).toBe(1_700_000_003_000);
  });

  it('без событий lastEventTs равен времени создания задачи', () => {
    const record = store.create(SPEC);

    expect(toSnapshot(record).lastEventTs).toBe(record.createdAt);
  });

  it('serverTs берётся на момент формирования ответа, а не события', () => {
    const record = store.create(SPEC);
    store.append(record.id, { type: 'log', payload: { level: 'info', message: 'старт' } });
    vi.setSystemTime(1_700_000_005_000);

    const snapshot = toSnapshot(record);

    expect(snapshot.logs[0]?.ts).toBe(1_700_000_000_000);
    expect(snapshot.serverTs).toBe(1_700_000_005_000);
  });
});
