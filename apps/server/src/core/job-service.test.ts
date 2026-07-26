import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { JOB_DEFAULTS, JOB_LIMITS, JobService, LONG_POLL_TIMEOUT_MS } from './job-service.js';
import { MAX_RETAINED_EVENTS } from './job-store.js';

describe('JobService', () => {
  let service: JobService;

  beforeEach(() => {
    vi.useFakeTimers();
    service = new JobService();
  });

  afterEach(() => {
    service.shutdown();
    vi.useRealTimers();
  });

  describe('createJob', () => {
    it('подставляет дефолты', () => {
      const snapshot = service.createJob();

      expect(snapshot.name).toBe(JOB_DEFAULTS.name);
      expect(snapshot.totalSteps).toBe(JOB_DEFAULTS.totalSteps);
      expect(snapshot.status).toBe('queued');
    });

    it('зажимает параметры в допустимые границы', () => {
      const snapshot = service.createJob({ totalSteps: 100_000, tickMs: 1 });

      expect(snapshot.totalSteps).toBe(JOB_LIMITS.totalSteps.max);
      expect(service.store.require(snapshot.id).spec.tickMs).toBe(JOB_LIMITS.tickMs.min);
    });

    it('failAtStep не может быть больше числа шагов', () => {
      const snapshot = service.createJob({ totalSteps: 5, failAtStep: 999 });

      expect(service.store.require(snapshot.id).spec.failAtStep).toBe(5);
    });

    it('пустое имя заменяется дефолтным', () => {
      expect(service.createJob({ name: '   ' }).name).toBe(JOB_DEFAULTS.name);
    });

    it('сразу запускает раннер', () => {
      const { id } = service.createJob({ totalSteps: 3, tickMs: 100 });

      vi.advanceTimersByTime(300);

      expect(service.getSnapshot(id).status).toBe('done');
    });
  });

  it('cancelJob останавливает задачу', () => {
    const { id } = service.createJob({ totalSteps: 100, tickMs: 100 });
    vi.advanceTimersByTime(200);

    service.cancelJob(id);

    expect(service.getSnapshot(id).status).toBe('cancelled');
  });

  it('getVersion растёт вместе с событиями', () => {
    const { id } = service.createJob({ totalSteps: 100, tickMs: 100 });
    const before = service.getVersion(id);

    vi.advanceTimersByTime(100);

    expect(service.getVersion(id)).toBeGreaterThan(before);
  });

  describe('getUpdates', () => {
    it('отдаёт дельту событий и новый курсор', async () => {
      const { id, cursor } = service.createJob({ totalSteps: 100, tickMs: 100 });

      const pending = service.getUpdates(id, cursor);
      await vi.advanceTimersByTimeAsync(100);
      const response = await pending;

      expect(response.snapshot).toBeNull();
      expect(response.events.length).toBeGreaterThan(0);
      expect(response.cursor).toBe(response.events.at(-1)?.seq);
      expect(response.timedOut).toBe(false);
    });

    it('по таймауту возвращает пустой ответ с прежним курсором', async () => {
      const { id } = service.createJob({ totalSteps: 1, tickMs: 100 });
      vi.advanceTimersByTime(100);
      const cursor = service.getVersion(id);

      const pending = service.getUpdates(id, cursor, { timeoutMs: LONG_POLL_TIMEOUT_MS });
      await vi.advanceTimersByTimeAsync(LONG_POLL_TIMEOUT_MS);
      const response = await pending;

      expect(response).toMatchObject({ events: [], cursor, timedOut: true, snapshot: null });
    });

    it('при недостижимом курсоре отдаёт снимок вместо дельты', async () => {
      const { id } = service.createJob({ totalSteps: 500, tickMs: 50, logEvery: 1 });
      // Прокручиваем задачу так, чтобы начало журнала вытеснилось.
      vi.advanceTimersByTime(50 * (MAX_RETAINED_EVENTS / 2 + 20));

      const response = await service.getUpdates(id, 1);

      expect(response.snapshot).not.toBeNull();
      expect(response.events).toEqual([]);
      expect(response.cursor).toBe(response.snapshot?.cursor);
    });

    it('прерванный запрос не оставляет подписчиков', async () => {
      const { id, cursor } = service.createJob({ totalSteps: 100, tickMs: 100 });
      const controller = new AbortController();

      const pending = service.getUpdates(id, cursor, { signal: controller.signal });
      controller.abort();

      await expect(pending).rejects.toThrow();
      expect(service.store.listenerCount()).toBe(0);
    });
  });

  it('shutdown гасит все таймеры и чистит стор', () => {
    service.createJob({ totalSteps: 100, tickMs: 100 });
    service.createJob({ totalSteps: 100, tickMs: 100 });

    service.shutdown();

    expect(vi.getTimerCount()).toBe(0);
    expect(service.list()).toEqual([]);
  });
});
