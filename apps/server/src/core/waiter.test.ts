import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { JobStore, MAX_RETAINED_EVENTS } from './job-store.js';
import type { IJobSpec } from './types.js';
import { isAbortError, waitForEvents } from './waiter.js';

const SPEC: IJobSpec = {
  name: 'Тестовая задача',
  totalSteps: 10,
  tickMs: 100,
  logEvery: 2,
  failAtStep: null,
};

const TIMEOUT_MS = 25_000;

describe('waitForEvents', () => {
  let store: JobStore;
  let jobId: string;

  beforeEach(() => {
    vi.useFakeTimers();
    store = new JobStore();
    jobId = store.create(SPEC).id;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('отдаёт накопленные события сразу, не дожидаясь новых', async () => {
    store.append(jobId, { type: 'progress', payload: { progress: 10, step: 1, totalSteps: 10 } });

    const result = await waitForEvents(store, jobId, 0, { timeoutMs: TIMEOUT_MS });

    expect(result.timedOut).toBe(false);
    expect(result.events.map((event) => event.seq)).toEqual([1]);
    expect(store.listenerCount(jobId)).toBe(0);
  });

  it('держит запрос, пока событие не появится', async () => {
    const pending = waitForEvents(store, jobId, 0, { timeoutMs: TIMEOUT_MS });
    expect(store.listenerCount(jobId)).toBe(1);

    await vi.advanceTimersByTimeAsync(5_000);
    store.append(jobId, { type: 'progress', payload: { progress: 10, step: 1, totalSteps: 10 } });
    const result = await pending;

    expect(result.timedOut).toBe(false);
    expect(result.events).toHaveLength(1);
  });

  it('склеивает события, дописанные в одном тике, в один ответ', async () => {
    const pending = waitForEvents(store, jobId, 0, { timeoutMs: TIMEOUT_MS });

    // Ровно так ведёт себя раннер: progress и log уходят подряд синхронно.
    store.append(jobId, { type: 'progress', payload: { progress: 10, step: 1, totalSteps: 10 } });
    store.append(jobId, { type: 'log', payload: { level: 'info', message: 'шаг 1' } });
    const result = await pending;

    expect(result.events.map((event) => event.type)).toEqual(['progress', 'log']);
  });

  it('по таймауту возвращает пустой ответ, а не ошибку', async () => {
    const pending = waitForEvents(store, jobId, 0, { timeoutMs: TIMEOUT_MS });

    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
    const result = await pending;

    expect(result).toEqual({ events: [], hasGap: false, timedOut: true });
  });

  it('снимает подписку и таймер в любом исходе', async () => {
    const pending = waitForEvents(store, jobId, 0, { timeoutMs: TIMEOUT_MS });

    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
    await pending;

    expect(store.listenerCount()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('на abort отклоняется AbortError и не оставляет слушателей', async () => {
    const controller = new AbortController();
    const pending = waitForEvents(store, jobId, 0, {
      timeoutMs: TIMEOUT_MS,
      signal: controller.signal,
    });

    controller.abort();

    await expect(pending).rejects.toSatisfy(isAbortError);
    expect(store.listenerCount()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('на уже прерванном сигнале не подписывается вовсе', async () => {
    const controller = new AbortController();
    controller.abort();

    const pending = waitForEvents(store, jobId, 0, {
      timeoutMs: TIMEOUT_MS,
      signal: controller.signal,
    });

    await expect(pending).rejects.toSatisfy(isAbortError);
    expect(store.listenerCount()).toBe(0);
  });

  it('сотня оборванных ожиданий не оставляет ни одного слушателя', async () => {
    const controllers = Array.from({ length: 100 }, () => new AbortController());
    const waits = controllers.map((controller) =>
      waitForEvents(store, jobId, 0, {
        timeoutMs: TIMEOUT_MS,
        signal: controller.signal,
      }).catch(() => undefined),
    );
    expect(store.listenerCount(jobId)).toBe(100);

    for (const controller of controllers) controller.abort();
    await Promise.all(waits);

    expect(store.listenerCount()).toBe(0);
  });

  it('сообщает о дыре, если курсор недостижим', async () => {
    for (let i = 0; i < MAX_RETAINED_EVENTS + 10; i += 1) {
      store.append(jobId, { type: 'log', payload: { level: 'info', message: `${i}` } });
    }

    const result = await waitForEvents(store, jobId, 3, { timeoutMs: TIMEOUT_MS });

    expect(result).toEqual({ events: [], hasGap: true, timedOut: false });
  });
});
