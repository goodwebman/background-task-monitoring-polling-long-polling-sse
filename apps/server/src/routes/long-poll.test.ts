import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildApp } from '../app.js';
import type { JobService } from '../core/job-service.js';
import { MAX_RETAINED_EVENTS } from '../core/job-store.js';
import type { IJobSnapshot, IUpdatesResponse } from '../core/types.js';

/** Даёт обработчику дойти до подписки, прежде чем продюсер дописывает события. */
const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe('GET /api/jobs/:id/updates', () => {
  let app: FastifyInstance;
  let service: JobService;

  beforeEach(() => {
    ({ app, service } = buildApp());
  });

  afterEach(async () => {
    await app.close();
  });

  /** tickMs заведомо больше времени теста: события появляются только по нашей воле. */
  async function createIdleJob(): Promise<IJobSnapshot> {
    const response = await app.inject({
      method: 'POST',
      url: '/api/jobs',
      payload: { totalSteps: 10, tickMs: 5_000 },
    });
    return response.json<IJobSnapshot>();
  }

  it('отдаёт накопленную дельту сразу', async () => {
    const job = await createIdleJob();
    service.store.append(job.id, {
      type: 'progress',
      payload: { progress: 10, step: 1, totalSteps: 10 },
    });

    const response = await app.inject({ url: `/api/jobs/${job.id}/updates?since=1` });
    const body = response.json<IUpdatesResponse>();

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(body.events.map((event) => event.type)).toEqual(['progress']);
    expect(body.cursor).toBe(2);
    expect(body.timedOut).toBe(false);
  });

  it('держит запрос до появления события', async () => {
    const job = await createIdleJob();

    const pending = app.inject({ url: `/api/jobs/${job.id}/updates?since=1` });
    await tick();
    expect(service.store.listenerCount(job.id)).toBe(1);
    service.store.append(job.id, { type: 'log', payload: { level: 'info', message: 'привет' } });
    const body = (await pending).json<IUpdatesResponse>();

    expect(body.events).toHaveLength(1);
    expect(body.timedOut).toBe(false);
  });

  it('склеивает события одного тика в один ответ', async () => {
    const job = await createIdleJob();

    const pending = app.inject({ url: `/api/jobs/${job.id}/updates?since=1` });
    await tick();
    service.store.append(job.id, {
      type: 'progress',
      payload: { progress: 10, step: 1, totalSteps: 10 },
    });
    service.store.append(job.id, { type: 'log', payload: { level: 'info', message: 'шаг 1' } });
    const body = (await pending).json<IUpdatesResponse>();

    expect(body.events.map((event) => event.type)).toEqual(['progress', 'log']);
  });

  it('по таймауту отдаёт пустой ответ с прежним курсором', async () => {
    const job = await createIdleJob();

    const response = await app.inject({
      url: `/api/jobs/${job.id}/updates?since=1&timeoutMs=150`,
    });
    const body = response.json<IUpdatesResponse>();

    expect(response.statusCode).toBe(200);
    expect(body).toMatchObject({ events: [], cursor: 1, timedOut: true, snapshot: null });
  });

  it('после ответа не остаётся подписчиков', async () => {
    const job = await createIdleJob();

    await app.inject({ url: `/api/jobs/${job.id}/updates?since=1&timeoutMs=100` });

    expect(service.store.listenerCount()).toBe(0);
  });

  it('при недостижимом курсоре отдаёт снимок вместо дельты', async () => {
    const job = await createIdleJob();
    for (let i = 0; i < MAX_RETAINED_EVENTS + 10; i += 1) {
      service.store.append(job.id, { type: 'log', payload: { level: 'info', message: `${i}` } });
    }

    const body = (
      await app.inject({ url: `/api/jobs/${job.id}/updates?since=2` })
    ).json<IUpdatesResponse>();

    expect(body.snapshot).not.toBeNull();
    expect(body.events).toEqual([]);
    expect(body.cursor).toBe(body.snapshot?.cursor);
  });

  it('без since считает курсор нулевым и доигрывает журнал с начала', async () => {
    const job = await createIdleJob();

    const body = (
      await app.inject({ url: `/api/jobs/${job.id}/updates` })
    ).json<IUpdatesResponse>();

    expect(body.events.map((event) => event.seq)).toEqual([1]);
  });

  it('отбивает отрицательный курсор', async () => {
    const job = await createIdleJob();

    const response = await app.inject({ url: `/api/jobs/${job.id}/updates?since=-1` });

    expect(response.statusCode).toBe(400);
  });

  it('отбивает нечисловой курсор', async () => {
    const job = await createIdleJob();

    const response = await app.inject({ url: `/api/jobs/${job.id}/updates?since=абв` });

    expect(response.statusCode).toBe(400);
  });

  it('на неизвестной задаче отвечает 404', async () => {
    const response = await app.inject({ url: '/api/jobs/нет-такой/updates?since=0' });

    expect(response.statusCode).toBe(404);
  });
});

/**
 * Отдельный блок на живом сокете: обрыв соединения `inject` не воспроизводит,
 * а именно на нём и текут подписки в самописном long polling.
 */
describe('GET /api/jobs/:id/updates на живом сокете', () => {
  let app: FastifyInstance;
  let service: JobService;
  let baseUrl: string;

  beforeEach(async () => {
    ({ app, service } = buildApp());
    await app.listen({ port: 0, host: '127.0.0.1' });
    const address = app.server.address();
    if (address === null || typeof address === 'string') throw new Error('нет адреса сервера');
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    await app.close();
  });

  async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error('условие не выполнилось за отведённое время');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  it('оборванный клиентом запрос снимает подписку', async () => {
    const job = service.createJob({ totalSteps: 10, tickMs: 60_000 });
    const controller = new AbortController();

    const request = fetch(`${baseUrl}/api/jobs/${job.id}/updates?since=1`, {
      signal: controller.signal,
    }).catch(() => undefined);
    await waitFor(() => service.store.listenerCount(job.id) === 1);
    controller.abort();
    await request;

    await waitFor(() => service.store.listenerCount() === 0);
    expect(service.store.listenerCount()).toBe(0);
  });

  it('двадцать оборванных запросов подряд не накапливают слушателей', async () => {
    const job = service.createJob({ totalSteps: 10, tickMs: 60_000 });

    for (let i = 0; i < 20; i += 1) {
      const controller = new AbortController();
      const request = fetch(`${baseUrl}/api/jobs/${job.id}/updates?since=1`, {
        signal: controller.signal,
      }).catch(() => undefined);
      await waitFor(() => service.store.listenerCount(job.id) === 1);
      controller.abort();
      await request;
      await waitFor(() => service.store.listenerCount(job.id) === 0);
    }

    expect(service.store.listenerCount()).toBe(0);
  });
});
