import type { FastifyInstance } from 'fastify';

import { ifNoneMatchSatisfied, makeETag } from '../core/etag.js';
import { JOB_LIMITS, type ICreateJobInput, type JobService } from '../core/job-service.js';

interface IJobParams {
  readonly id: string;
}

const createJobSchema = {
  body: {
    // null допустим: POST без тела — это «создай задачу с дефолтами».
    type: ['object', 'null'],
    additionalProperties: false,
    properties: {
      name: { type: 'string', maxLength: 120 },
      totalSteps: {
        type: 'integer',
        minimum: JOB_LIMITS.totalSteps.min,
        maximum: JOB_LIMITS.totalSteps.max,
      },
      tickMs: { type: 'integer', minimum: JOB_LIMITS.tickMs.min, maximum: JOB_LIMITS.tickMs.max },
      logEvery: {
        type: 'integer',
        minimum: JOB_LIMITS.logEvery.min,
        maximum: JOB_LIMITS.logEvery.max,
      },
      failAtStep: { type: ['integer', 'null'], minimum: 1 },
    },
  },
} as const;

const jobParamsSchema = {
  params: {
    type: 'object',
    required: ['id'],
    properties: { id: { type: 'string', minLength: 1 } },
  },
} as const;

/** CRUD задач + polling-эндпоинт с условными запросами. */
export function registerJobRoutes(app: FastifyInstance, service: JobService): void {
  app.get('/api/jobs', () => service.list());

  app.post<{ Body: ICreateJobInput }>('/api/jobs', { schema: createJobSchema }, (request, reply) => {
    const snapshot = service.createJob(request.body ?? {});
    return reply.code(201).send(snapshot);
  });

  app.post<{ Params: IJobParams }>(
    '/api/jobs/:id/cancel',
    { schema: jobParamsSchema },
    (request) => service.cancelJob(request.params.id),
  );

  /**
   * Обычный polling. Условный запрос здесь — половина смысла упражнения: без
   * ETag/304 клиент качает один и тот же снимок десятки раз подряд.
   *
   * `Cache-Control: no-cache` означает «кэшируй, но всегда ревалидируй»: браузер
   * обязан сходить на сервер и получить 304, а не молча отдать копию из кэша —
   * иначе счётчики запросов на клиенте будут врать.
   */
  app.get<{ Params: IJobParams }>(
    '/api/jobs/:id',
    { schema: jobParamsSchema },
    (request, reply) => {
      const { id } = request.params;
      const etag = makeETag(id, service.getVersion(id));

      reply.header('Cache-Control', 'no-cache');
      reply.header('ETag', etag);

      if (ifNoneMatchSatisfied(request.headers['if-none-match'], etag)) {
        return reply.code(304).send();
      }

      return reply.send(service.getSnapshot(id));
    },
  );
}
