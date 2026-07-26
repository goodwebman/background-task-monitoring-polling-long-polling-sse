import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildApp } from '../app.js';
import type { JobService } from '../core/job-service.js';
import { MAX_RETAINED_EVENTS } from '../core/job-store.js';
import type { IJobSnapshot } from '../core/types.js';
import { readSseEvents, type IParsedSseEvent } from '../test-utils/sse-parser.js';

/**
 * SSE проверяем на живом сокете, а не через inject: тут важны и заголовки, и то,
 * что кадры реально уходят по мере появления, а не копятся до конца ответа.
 */
describe('GET /api/jobs/:id/stream', () => {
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

  function createIdleJob(): IJobSnapshot {
    return service.createJob({ totalSteps: 10, tickMs: 60_000 });
  }

  async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error('условие не выполнилось за отведённое время');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  async function openStream(
    path: string,
    init?: RequestInit,
  ): Promise<{ response: Response; controller: AbortController }> {
    const controller = new AbortController();
    const response = await fetch(`${baseUrl}${path}`, { ...init, signal: controller.signal });
    return { response, controller };
  }

  it('отдаёт заголовки потока и защиту от буферизации прокси', async () => {
    const job = createIdleJob();

    const { response, controller } = await openStream(`/api/jobs/${job.id}/stream`);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(response.headers.get('cache-control')).toContain('no-cache');
    expect(response.headers.get('x-accel-buffering')).toBe('no');
    controller.abort();
  });

  it('на холодном подключении первым кадром отдаёт снимок состояния', async () => {
    const job = createIdleJob();

    const { response, controller } = await openStream(`/api/jobs/${job.id}/stream`);
    const { events } = await readSseEvents(response.body!, (list) => list.length >= 1);
    controller.abort();

    const [snapshot] = events;
    expect(snapshot?.event).toBe('snapshot');
    expect(snapshot?.id).toBe(String(service.getVersion(job.id)));
    expect(JSON.parse(snapshot?.data ?? '{}')).toMatchObject({ id: job.id, status: 'queued' });
  });

  it('шлёт события по мере появления, с id и своим типом', async () => {
    const job = createIdleJob();
    const { response, controller } = await openStream(`/api/jobs/${job.id}/stream`);

    const collected = readSseEvents(response.body!, (list) => list.length >= 3);
    await waitFor(() => service.store.listenerCount(job.id) === 1);
    service.store.append(job.id, {
      type: 'progress',
      payload: { progress: 10, step: 1, totalSteps: 10 },
    });
    service.store.append(job.id, { type: 'log', payload: { level: 'info', message: 'шаг 1' } });
    const { events } = await collected;
    controller.abort();

    expect(events.map((event) => event.event)).toEqual(['snapshot', 'progress', 'log']);
    expect(events.at(-1)?.id).toBe('3');
    expect(JSON.parse(events[1]?.data ?? '{}')).toMatchObject({
      type: 'progress',
      seq: 2,
      payload: { progress: 10 },
    });
  });

  it('по Last-Event-ID доигрывает пропущенное и не шлёт снимок', async () => {
    const job = createIdleJob();
    service.store.append(job.id, {
      type: 'progress',
      payload: { progress: 10, step: 1, totalSteps: 10 },
    });
    service.store.append(job.id, { type: 'log', payload: { level: 'info', message: 'шаг 1' } });

    const { response, controller } = await openStream(`/api/jobs/${job.id}/stream`, {
      headers: { 'last-event-id': '1' },
    });
    const { events } = await readSseEvents(response.body!, (list) => list.length >= 2);
    controller.abort();

    expect(events.map((event) => event.event)).toEqual(['progress', 'log']);
    expect(events.map((event) => event.id)).toEqual(['2', '3']);
  });

  it('lastEventId в query работает как запасной путь для курсора', async () => {
    const job = createIdleJob();
    service.store.append(job.id, { type: 'log', payload: { level: 'info', message: 'второй' } });

    const { response, controller } = await openStream(
      `/api/jobs/${job.id}/stream?lastEventId=1`,
    );
    const { events } = await readSseEvents(response.body!, (list) => list.length >= 1);
    controller.abort();

    expect(events[0]).toMatchObject({ event: 'log', id: '2' });
  });

  it('при недостижимом курсоре присылает снимок вместо дельты', async () => {
    const job = createIdleJob();
    for (let i = 0; i < MAX_RETAINED_EVENTS + 10; i += 1) {
      service.store.append(job.id, { type: 'log', payload: { level: 'info', message: `${i}` } });
    }

    const { response, controller } = await openStream(`/api/jobs/${job.id}/stream`, {
      headers: { 'last-event-id': '2' },
    });
    const { events } = await readSseEvents(response.body!, (list) => list.length >= 1);
    controller.abort();

    expect(events[0]?.event).toBe('snapshot');
  });

  it('после обрыва соединения подписчик снимается', async () => {
    const job = createIdleJob();
    const { response, controller } = await openStream(`/api/jobs/${job.id}/stream`);
    await readSseEvents(response.body!, (list) => list.length >= 1);
    await waitFor(() => service.store.listenerCount(job.id) === 1);

    controller.abort();

    await waitFor(() => service.store.listenerCount() === 0);
    expect(service.store.listenerCount()).toBe(0);
  });

  it('десять переоткрытых потоков не оставляют висящих подписчиков', async () => {
    const job = createIdleJob();

    for (let i = 0; i < 10; i += 1) {
      const { response, controller } = await openStream(`/api/jobs/${job.id}/stream`);
      await readSseEvents(response.body!, (list: IParsedSseEvent[]) => list.length >= 1);
      controller.abort();
    }

    await waitFor(() => service.store.listenerCount() === 0);
    expect(service.store.listenerCount()).toBe(0);
  });

  // Тело здесь намеренно не читаем: `readSseEvents` в конце отменяет reader, а
  // это закрывает соединение — проверять было бы нечего.
  it('отладочный обрыв рвёт поток, но оставляет задачу живой', async () => {
    const job = createIdleJob();
    const { controller } = await openStream(`/api/jobs/${job.id}/stream`);
    await waitFor(() => service.store.listenerCount(job.id) === 1);

    const dropped = await fetch(`${baseUrl}/api/debug/drop-streams`, { method: 'POST' });

    expect(await dropped.json()).toEqual({ dropped: 1 });
    await waitFor(() => service.store.listenerCount() === 0);
    // Состояние задачи на месте — клиенту есть куда возвращаться по Last-Event-ID.
    expect(service.getSnapshot(job.id).id).toBe(job.id);
    controller.abort();
  });

  it('после доигрывания счётчик открытых потоков не растёт', async () => {
    const job = createIdleJob();

    const first = await openStream(`/api/jobs/${job.id}/stream`);
    await waitFor(() => service.store.listenerCount(job.id) === 1);
    await fetch(`${baseUrl}/api/debug/drop-streams`, { method: 'POST' });
    await waitFor(() => service.store.listenerCount(job.id) === 0);
    const second = await openStream(`/api/jobs/${job.id}/stream`, {
      headers: { 'last-event-id': '1' },
    });
    await waitFor(() => service.store.listenerCount(job.id) === 1);

    const debug = await (await fetch(`${baseUrl}/api/debug/subscribers`)).json();

    expect(debug).toMatchObject({ total: 1, openStreams: 1 });
    second.controller.abort();
    first.controller.abort();
  });

  it('на неизвестной задаче отвечает 404, а не открывает поток', async () => {
    const response = await fetch(`${baseUrl}/api/jobs/нет-такой/stream`);

    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toContain('application/json');
    await response.body?.cancel();
  });
});
