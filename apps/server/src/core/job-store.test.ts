import { beforeEach, describe, expect, it, vi } from 'vitest';

import { JobAlreadyFinishedError, JobNotFoundError } from './errors.js';
import { JobStore, MAX_RETAINED_EVENTS, MAX_RETAINED_LOGS } from './job-store.js';
import type { IJobSpec } from './types.js';

const SPEC: IJobSpec = {
  name: 'Тестовая задача',
  totalSteps: 10,
  tickMs: 100,
  logEvery: 2,
  failAtStep: null,
};

describe('JobStore', () => {
  let store: JobStore;

  beforeEach(() => {
    store = new JobStore();
  });

  it('создаёт задачу в состоянии queued с нулевой версией', () => {
    const record = store.create(SPEC);

    expect(record.status).toBe('queued');
    expect(record.version).toBe(0);
    expect(record.events).toHaveLength(0);
    expect(store.get(record.id)).toBe(record);
  });

  it('бросает JobNotFoundError на неизвестном id', () => {
    expect(() => store.require('нет-такого')).toThrow(JobNotFoundError);
  });

  describe('append', () => {
    it('нумерует события монотонно и двигает version', () => {
      const { id } = store.create(SPEC);

      const first = store.append(id, {
        type: 'progress',
        payload: { progress: 10, step: 1, totalSteps: 10 },
      });
      const second = store.append(id, { type: 'log', payload: { level: 'info', message: 'ок' } });

      expect(first.seq).toBe(1);
      expect(second.seq).toBe(2);
      expect(store.require(id).version).toBe(2);
    });

    it('проставляет серверное время события', () => {
      vi.useFakeTimers();
      vi.setSystemTime(1_700_000_000_000);
      const { id } = store.create(SPEC);

      const event = store.append(id, {
        type: 'progress',
        payload: { progress: 5, step: 1, totalSteps: 10 },
      });

      expect(event.ts).toBe(1_700_000_000_000);
      vi.useRealTimers();
    });

    it('применяет progress к состоянию и переводит задачу в running', () => {
      const { id } = store.create(SPEC);

      store.append(id, { type: 'progress', payload: { progress: 30, step: 3, totalSteps: 10 } });

      const record = store.require(id);
      expect(record.status).toBe('running');
      expect(record.progress).toBe(30);
      expect(record.step).toBe(3);
    });

    it('накапливает лог с seq события', () => {
      const { id } = store.create(SPEC);

      store.append(id, { type: 'log', payload: { level: 'warn', message: 'что-то не так' } });

      expect(store.require(id).logs).toEqual([
        expect.objectContaining({ seq: 1, level: 'warn', message: 'что-то не так' }),
      ]);
    });

    it('done переводит задачу в терминальное состояние и добивает прогресс до 100', () => {
      const { id } = store.create(SPEC);
      store.append(id, { type: 'progress', payload: { progress: 90, step: 9, totalSteps: 10 } });

      store.append(id, {
        type: 'done',
        payload: { status: 'done', result: 'готово', error: null },
      });

      const record = store.require(id);
      expect(record.status).toBe('done');
      expect(record.progress).toBe(100);
      expect(record.result).toBe('готово');
      expect(record.finishedAt).not.toBeNull();
      expect(store.isFinished(id)).toBe(true);
    });

    it('не добивает прогресс до 100 у упавшей задачи', () => {
      const { id } = store.create(SPEC);
      store.append(id, { type: 'progress', payload: { progress: 40, step: 4, totalSteps: 10 } });

      store.append(id, {
        type: 'done',
        payload: { status: 'failed', result: null, error: 'источник недоступен' },
      });

      const record = store.require(id);
      expect(record.progress).toBe(40);
      expect(record.error).toBe('источник недоступен');
    });

    it('запрещает дописывать события в завершённую задачу', () => {
      const { id } = store.create(SPEC);
      store.append(id, {
        type: 'done',
        payload: { status: 'cancelled', result: null, error: 'отменено' },
      });

      expect(() =>
        store.append(id, { type: 'progress', payload: { progress: 1, step: 1, totalSteps: 10 } }),
      ).toThrow(JobAlreadyFinishedError);
    });

    it('обрезает журнал событий и лог до лимитов', () => {
      const { id } = store.create({ ...SPEC, totalSteps: 10_000 });

      for (let i = 0; i < MAX_RETAINED_EVENTS + 50; i += 1) {
        store.append(id, { type: 'log', payload: { level: 'info', message: `строка ${i}` } });
      }

      const record = store.require(id);
      expect(record.events).toHaveLength(MAX_RETAINED_EVENTS);
      expect(record.events[0]?.seq).toBe(51);
      expect(record.logs).toHaveLength(MAX_RETAINED_LOGS);
      expect(record.version).toBe(MAX_RETAINED_EVENTS + 50);
    });
  });

  describe('getEventsSince', () => {
    it('отдаёт только события после курсора', () => {
      const { id } = store.create(SPEC);
      for (let i = 1; i <= 3; i += 1) {
        store.append(id, {
          type: 'progress',
          payload: { progress: i * 10, step: i, totalSteps: 10 },
        });
      }

      const { events, hasGap } = store.getEventsSince(id, 1);

      expect(hasGap).toBe(false);
      expect(events.map((event) => event.seq)).toEqual([2, 3]);
    });

    it('на актуальном курсоре возвращает пустую дельту без дыры', () => {
      const { id } = store.create(SPEC);
      store.append(id, { type: 'progress', payload: { progress: 10, step: 1, totalSteps: 10 } });

      expect(store.getEventsSince(id, 1)).toEqual({ events: [], hasGap: false });
    });

    it('сигналит дыру, если курсор из будущего', () => {
      const { id } = store.create(SPEC);
      store.append(id, { type: 'progress', payload: { progress: 10, step: 1, totalSteps: 10 } });

      expect(store.getEventsSince(id, 99)).toEqual({ events: [], hasGap: true });
    });

    it('сигналит дыру, если часть событий вытеснена из журнала', () => {
      const { id } = store.create({ ...SPEC, totalSteps: 10_000 });
      for (let i = 0; i < MAX_RETAINED_EVENTS + 10; i += 1) {
        store.append(id, { type: 'log', payload: { level: 'info', message: `${i}` } });
      }

      // Журнал начинается с seq=11, клиент стоит на seq=5 — события 6..10 потеряны.
      expect(store.getEventsSince(id, 5).hasGap).toBe(true);
      // А ровно на границе дыры ещё нет.
      expect(store.getEventsSince(id, 10).hasGap).toBe(false);
    });

    it('для новой задачи с курсором 0 отдаёт пустую дельту', () => {
      const { id } = store.create(SPEC);

      expect(store.getEventsSince(id, 0)).toEqual({ events: [], hasGap: false });
    });
  });

  describe('subscribe', () => {
    it('уведомляет подписчиков о каждом событии', () => {
      const { id } = store.create(SPEC);
      const listener = vi.fn();
      store.subscribe(id, listener);

      store.append(id, { type: 'progress', payload: { progress: 10, step: 1, totalSteps: 10 } });

      expect(listener).toHaveBeenCalledTimes(1);
      expect(listener.mock.calls[0]?.[0]).toMatchObject({ seq: 1, type: 'progress' });
    });

    it('после отписки слушатель не остаётся в сторе', () => {
      const { id } = store.create(SPEC);
      const unsubscribe = store.subscribe(id, vi.fn());
      expect(store.listenerCount(id)).toBe(1);

      unsubscribe();

      expect(store.listenerCount(id)).toBe(0);
      expect(store.listenerCount()).toBe(0);
    });

    it('повторная отписка безопасна и не задевает других подписчиков', () => {
      const { id } = store.create(SPEC);
      const unsubscribe = store.subscribe(id, vi.fn());
      store.subscribe(id, vi.fn());

      unsubscribe();
      unsubscribe();

      expect(store.listenerCount(id)).toBe(1);
    });

    it('исключение в одном подписчике не мешает остальным', () => {
      const { id } = store.create(SPEC);
      const healthy = vi.fn();
      store.subscribe(id, () => {
        throw new Error('подписчик сломался');
      });
      store.subscribe(id, healthy);

      expect(() =>
        store.append(id, { type: 'progress', payload: { progress: 10, step: 1, totalSteps: 10 } }),
      ).not.toThrow();
      expect(healthy).toHaveBeenCalledTimes(1);
    });

    it('позволяет отписаться прямо из обработчика', () => {
      const { id } = store.create(SPEC);
      const unsubscribe = store.subscribe(id, () => unsubscribe());

      store.append(id, { type: 'progress', payload: { progress: 10, step: 1, totalSteps: 10 } });

      expect(store.listenerCount(id)).toBe(0);
    });
  });

  it('list сортирует задачи от новых к старым', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const older = store.create(SPEC);
    vi.setSystemTime(2_000);
    const newer = store.create(SPEC);

    expect(store.list().map((job) => job.id)).toEqual([newer.id, older.id]);
    vi.useRealTimers();
  });
});
