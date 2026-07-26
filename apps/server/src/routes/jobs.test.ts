import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildApp } from '../app.js';
import type { JobService } from '../core/job-service.js';
import type { IJobSnapshot } from '../core/types.js';

describe('маршруты задач', () => {
  let app: FastifyInstance;
  let service: JobService;

  beforeEach(() => {
    ({ app, service } = buildApp());
  });

  afterEach(async () => {
    await app.close();
  });

  async function createJob(body: Record<string, unknown> = {}): Promise<IJobSnapshot> {
    const response = await app.inject({
      method: 'POST',
      url: '/api/jobs',
      payload: { totalSteps: 5, tickMs: 5_000, ...body },
    });
    return response.json<IJobSnapshot>();
  }

  describe('POST /api/jobs', () => {
    it('создаёт задачу и возвращает 201 со снимком', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/api/jobs',
        payload: { name: 'Отчёт за март', totalSteps: 5, tickMs: 1_000 },
      });

      expect(response.statusCode).toBe(201);
      expect(response.json()).toMatchObject({
        name: 'Отчёт за март',
        status: 'queued',
        totalSteps: 5,
        progress: 0,
      });
    });

    it('работает с пустым телом — все параметры по умолчанию', async () => {
      const response = await app.inject({ method: 'POST', url: '/api/jobs' });

      expect(response.statusCode).toBe(201);
    });

    it('отбивает параметры вне допустимых границ', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/api/jobs',
        payload: { totalSteps: 100_000 },
      });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: 'ValidationError' });
    });

    it('молча выбрасывает неизвестные поля (ajv в Fastify по умолчанию removeAdditional)', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/api/jobs',
        payload: { totallySteps: 5 },
      });

      expect(response.statusCode).toBe(201);
      expect(response.json()).toMatchObject({ totalSteps: 40 });
    });
  });

  describe('GET /api/jobs/:id', () => {
    it('отдаёт снимок и слабый ETag', async () => {
      const job = await createJob();

      const response = await app.inject({ url: `/api/jobs/${job.id}` });

      expect(response.statusCode).toBe(200);
      expect(response.headers.etag).toMatch(/^W\/"/);
      expect(response.headers['cache-control']).toBe('no-cache');
      expect(response.json()).toMatchObject({ id: job.id, status: 'queued' });
    });

    it('на If-None-Match с актуальным тегом отвечает 304 без тела', async () => {
      const job = await createJob();
      const first = await app.inject({ url: `/api/jobs/${job.id}` });

      const second = await app.inject({
        url: `/api/jobs/${job.id}`,
        headers: { 'if-none-match': first.headers.etag as string },
      });

      expect(second.statusCode).toBe(304);
      expect(second.body).toBe('');
      expect(second.headers.etag).toBe(first.headers.etag);
    });

    it('после нового события тег меняется и снова приходит 200', async () => {
      const job = await createJob();
      const first = await app.inject({ url: `/api/jobs/${job.id}` });

      service.store.append(job.id, {
        type: 'progress',
        payload: { progress: 20, step: 1, totalSteps: 5 },
      });
      const second = await app.inject({
        url: `/api/jobs/${job.id}`,
        headers: { 'if-none-match': first.headers.etag as string },
      });

      expect(second.statusCode).toBe(200);
      expect(second.headers.etag).not.toBe(first.headers.etag);
      expect(second.json()).toMatchObject({ progress: 20 });
    });

    it('на неизвестной задаче отвечает 404', async () => {
      const response = await app.inject({ url: '/api/jobs/нет-такой' });

      expect(response.statusCode).toBe(404);
      expect(response.json()).toMatchObject({ error: 'JobNotFound' });
    });
  });

  describe('POST /api/jobs/:id/cancel', () => {
    it('переводит задачу в cancelled', async () => {
      const job = await createJob();

      await app.inject({ method: 'POST', url: `/api/jobs/${job.id}/cancel` });

      expect(service.getSnapshot(job.id).status).toBe('cancelled');
    });

    it('повторная отмена не ломает состояние', async () => {
      const job = await createJob();
      await app.inject({ method: 'POST', url: `/api/jobs/${job.id}/cancel` });

      const response = await app.inject({ method: 'POST', url: `/api/jobs/${job.id}/cancel` });

      expect(response.statusCode).toBe(200);
      expect(service.getSnapshot(job.id).status).toBe('cancelled');
    });

    it('на неизвестной задаче отвечает 404', async () => {
      const response = await app.inject({ method: 'POST', url: '/api/jobs/нет-такой/cancel' });

      expect(response.statusCode).toBe(404);
    });
  });

  describe('GET /api/jobs', () => {
    it('отдаёт список от новых к старым', async () => {
      const first = await createJob({ name: 'Первая' });
      const second = await createJob({ name: 'Вторая' });

      const response = await app.inject({ url: '/api/jobs' });

      expect(response.json().map((job: { id: string }) => job.id)).toEqual([second.id, first.id]);
    });
  });

  describe('GET /api/debug/subscribers', () => {
    it('показывает нулевые счётчики, пока никто не подписан', async () => {
      await createJob();

      const response = await app.inject({ url: '/api/debug/subscribers' });

      expect(response.json()).toMatchObject({ total: 0 });
    });
  });
});
