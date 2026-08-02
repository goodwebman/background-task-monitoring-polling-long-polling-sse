import { beforeEach, describe, expect, it } from 'vitest';

import { createMemoryJobsRepo, type IJobsRepo } from '../db/jobs-repo.js';
import { readSseEvents } from '../test-utils/sse-parser.js';
import type { IJobSnapshot, IJobSummary, IUpdatesResponse } from '../core/types.js';
import {
  handleCancelJob,
  handleCreateJob,
  handleGetJob,
  handleJobStream,
  handleJobUpdates,
  handleListJobs,
} from './handlers.js';

const ORIGIN = 'http://localhost';

let repo: IJobsRepo;

beforeEach(() => {
  repo = createMemoryJobsRepo();
});

function post(path: string, body?: unknown): Request {
  return new Request(`${ORIGIN}${path}`, {
    method: 'POST',
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function createJob(body?: unknown): Promise<IJobSnapshot> {
  const response = await handleCreateJob(post('/api/jobs', body), repo);
  expect(response.status).toBe(201);
  return (await response.json()) as IJobSnapshot;
}

describe('POST /api/jobs', () => {
  it('пустое тело создаёт задачу с дефолтами', async () => {
    const snapshot = await createJob();

    expect(snapshot.totalSteps).toBe(40);
    expect(snapshot.cursor).toBe(1);
    expect(snapshot.status).toBe('queued');
    expect(snapshot.logs).toHaveLength(1);
  });

  it('лишние поля отвергаются, а не молча игнорируются', async () => {
    const response = await handleCreateJob(post('/api/jobs', { nope: 1 }), repo);

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: 'ValidationError' });
  });

  it('выход за лимиты — 400', async () => {
    const response = await handleCreateJob(post('/api/jobs', { tickMs: 5 }), repo);

    expect(response.status).toBe(400);
  });

  it('битый JSON — 400, а не 500', async () => {
    const request = new Request(`${ORIGIN}/api/jobs`, { method: 'POST', body: '{' });

    expect((await handleCreateJob(request, repo)).status).toBe(400);
  });

  it('failAtStep подрезается по числу шагов', async () => {
    const snapshot = await createJob({ totalSteps: 3, tickMs: 50, failAtStep: 500 });
    await new Promise((resolve) => setTimeout(resolve, 250));

    const response = await handleGetJob(new Request(`${ORIGIN}/api/jobs/${snapshot.id}`), repo);
    const finished = (await response.json()) as IJobSnapshot;

    expect(finished.status).toBe('failed');
  });
});

describe('GET /api/jobs', () => {
  it('отдаёт сводки от новых к старым', async () => {
    const first = await createJob({ name: 'Первая' });
    const second = await createJob({ name: 'Вторая' });

    const list = (await (await handleListJobs(repo)).json()) as IJobSummary[];

    expect(list.map((job) => job.id)).toEqual([second.id, first.id]);
    expect(list[0]).toMatchObject({ name: 'Вторая', status: 'queued' });
  });
});

describe('GET /api/jobs/:id', () => {
  it('неизвестная задача — 404', async () => {
    const response = await handleGetJob(new Request(`${ORIGIN}/api/jobs/нет-такой`), repo);

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: 'JobNotFound' });
  });

  it('условный запрос по неизменной версии отвечает 304 без тела', async () => {
    // Медленный тик: за время теста версия задачи гарантированно не сдвинется.
    const snapshot = await createJob({ tickMs: 5000 });
    const url = `${ORIGIN}/api/jobs/${snapshot.id}`;

    const first = await handleGetJob(new Request(url), repo);
    const etag = first.headers.get('ETag');
    expect(etag).toBeTruthy();

    const second = await handleGetJob(
      new Request(url, { headers: { 'If-None-Match': etag ?? '' } }),
      repo,
    );

    expect(second.status).toBe(304);
    expect(second.headers.get('ETag')).toBe(etag);
    expect(await second.text()).toBe('');
  });

  it('новая версия — новый ETag и полное тело', async () => {
    const snapshot = await createJob({ tickMs: 50 });
    const url = `${ORIGIN}/api/jobs/${snapshot.id}`;

    const first = await handleGetJob(new Request(url), repo);
    await new Promise((resolve) => setTimeout(resolve, 120));
    const second = await handleGetJob(
      new Request(url, { headers: { 'If-None-Match': first.headers.get('ETag') ?? '' } }),
      repo,
    );

    expect(second.status).toBe(200);
    expect(second.headers.get('ETag')).not.toBe(first.headers.get('ETag'));
  });
});

describe('POST /api/jobs/:id/cancel', () => {
  it('переводит задачу в cancelled', async () => {
    const snapshot = await createJob({ tickMs: 5000 });
    const response = await handleCancelJob(post(`/api/jobs/${snapshot.id}/cancel`), repo);
    const cancelled = (await response.json()) as IJobSnapshot;

    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.finishedAt).not.toBeNull();
  });

  it('повторная отмена идемпотентна', async () => {
    const snapshot = await createJob({ tickMs: 5000 });
    const first = (await (
      await handleCancelJob(post(`/api/jobs/${snapshot.id}/cancel`), repo)
    ).json()) as IJobSnapshot;
    const second = (await (
      await handleCancelJob(post(`/api/jobs/${snapshot.id}/cancel`), repo)
    ).json()) as IJobSnapshot;

    expect(second.finishedAt).toBe(first.finishedAt);
    expect(second.cursor).toBe(first.cursor);
  });

  it('неизвестная задача — 404', async () => {
    expect((await handleCancelJob(post('/api/jobs/нет/cancel'), repo)).status).toBe(404);
  });
});

describe('GET /api/jobs/:id/updates', () => {
  it('готовые события отдаёт сразу, не дожидаясь следующего', async () => {
    const snapshot = await createJob({ tickMs: 5000 });
    const response = await handleJobUpdates(
      new Request(`${ORIGIN}/api/jobs/${snapshot.id}/updates?since=0`),
      repo,
    );
    const body = (await response.json()) as IUpdatesResponse;

    expect(body.timedOut).toBe(false);
    expect(body.events.map((event) => event.seq)).toEqual([1]);
    expect(body.cursor).toBe(1);
  });

  it('без новых событий отпускает запрос по таймауту честным пустым ответом', async () => {
    const snapshot = await createJob({ tickMs: 5000 });
    const response = await handleJobUpdates(
      new Request(`${ORIGIN}/api/jobs/${snapshot.id}/updates?since=1&timeoutMs=150`),
      repo,
    );
    const body = (await response.json()) as IUpdatesResponse;

    expect(body).toMatchObject({ timedOut: true, cursor: 1, snapshot: null });
    expect(body.events).toEqual([]);
  });

  it('дожидается события, которое наступит внутри окна', async () => {
    const snapshot = await createJob({ tickMs: 100, totalSteps: 10 });
    const started = Date.now();

    const body = (await (
      await handleJobUpdates(
        new Request(`${ORIGIN}/api/jobs/${snapshot.id}/updates?since=1&timeoutMs=2000`),
        repo,
      )
    ).json()) as IUpdatesResponse;

    expect(body.timedOut).toBe(false);
    expect(body.events.length).toBeGreaterThan(0);
    // Ждали именно события, а не таймаута.
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('курсор из будущего отдаётся снимком, а не дельтой', async () => {
    const snapshot = await createJob({ tickMs: 5000 });
    const body = (await (
      await handleJobUpdates(
        new Request(`${ORIGIN}/api/jobs/${snapshot.id}/updates?since=999&timeoutMs=150`),
        repo,
      )
    ).json()) as IUpdatesResponse;

    expect(body.snapshot).not.toBeNull();
    expect(body.timedOut).toBe(false);
  });

  it('неизвестная задача — 404', async () => {
    const response = await handleJobUpdates(new Request(`${ORIGIN}/api/jobs/нет/updates`), repo);

    expect(response.status).toBe(404);
  });
});

describe('GET /api/jobs/:id/stream', () => {
  it('холодный старт начинается со снимка и доигрывает поток до done', async () => {
    const snapshot = await createJob({ totalSteps: 3, tickMs: 60, logEvery: 3 });
    const response = await handleJobStream(
      new Request(`${ORIGIN}/api/jobs/${snapshot.id}/stream`),
      repo,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toContain('text/event-stream');

    const body = response.body;
    expect(body).not.toBeNull();

    const { events, comments } = await readSseEvents(body as ReadableStream<Uint8Array>, (seen) =>
      seen.some((event) => event.event === 'done'),
    );

    expect(comments).toContain('stream open');
    expect(events[0]?.event).toBe('snapshot');
    expect(events.filter((event) => event.event === 'progress')).toHaveLength(3);
    expect(events.at(-1)?.event).toBe('done');
    // id кадра — это seq: по нему клиент дедуплицирует и переподключается.
    expect(Number(events.at(-1)?.id)).toBeGreaterThan(0);
  });

  it('с Last-Event-ID доигрывает пропущенное без снимка', async () => {
    const snapshot = await createJob({ totalSteps: 3, tickMs: 60, logEvery: 3 });
    await new Promise((resolve) => setTimeout(resolve, 300));

    const response = await handleJobStream(
      new Request(`${ORIGIN}/api/jobs/${snapshot.id}/stream`, {
        headers: { 'Last-Event-ID': '2' },
      }),
      repo,
    );
    const { events } = await readSseEvents(
      response.body as ReadableStream<Uint8Array>,
      (seen) => seen.some((event) => event.event === 'done'),
    );

    expect(events.some((event) => event.event === 'snapshot')).toBe(false);
    expect(events[0]?.id).toBe('3');
  });

  it('курсор из будущего откатывает клиента на снимок', async () => {
    const snapshot = await createJob({ totalSteps: 3, tickMs: 60 });
    const response = await handleJobStream(
      new Request(`${ORIGIN}/api/jobs/${snapshot.id}/stream?lastEventId=9999`),
      repo,
    );
    const { events } = await readSseEvents(
      response.body as ReadableStream<Uint8Array>,
      (seen) => seen.length > 0,
    );

    expect(events[0]?.event).toBe('snapshot');
  });

  it('неизвестная задача — 404 до открытия потока', async () => {
    const response = await handleJobStream(new Request(`${ORIGIN}/api/jobs/нет/stream`), repo);

    expect(response.status).toBe(404);
    expect(response.headers.get('Content-Type')).toContain('application/json');
  });
});
