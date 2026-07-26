import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyServerOptions,
} from 'fastify';

import { JobAlreadyFinishedError, JobNotFoundError } from './core/errors.js';
import { JobService } from './core/job-service.js';
import { StreamRegistry } from './core/stream-registry.js';
import { registerJobRoutes } from './routes/jobs.js';
import { registerLongPollRoutes } from './routes/long-poll.js';
import { registerStreamRoutes } from './routes/stream.js';

export interface IBuildAppOptions {
  readonly service?: JobService;
  readonly fastify?: FastifyServerOptions;
}

export interface IApp {
  readonly app: FastifyInstance;
  readonly service: JobService;
  readonly streams: StreamRegistry;
}

export function buildApp({ service = new JobService(), fastify = {} }: IBuildAppOptions = {}): IApp {
  const app = Fastify({
    logger: false,
    // SSE и long polling живут дольше дефолтных лимитов keep-alive.
    keepAliveTimeout: 72_000,
    ...fastify,
  });

  app.setErrorHandler((error: FastifyError, _request, reply) => {
    if (error instanceof JobNotFoundError) {
      return reply.code(404).send({ error: 'JobNotFound', message: error.message });
    }
    if (error instanceof JobAlreadyFinishedError) {
      return reply.code(409).send({ error: 'JobAlreadyFinished', message: error.message });
    }
    if (error.validation) {
      return reply.code(400).send({ error: 'ValidationError', message: error.message });
    }

    app.log.error(error);
    return reply.code(500).send({ error: 'InternalError', message: 'Internal Server Error' });
  });

  const streams = new StreamRegistry();

  registerJobRoutes(app, service);
  registerLongPollRoutes(app, service);
  registerStreamRoutes(app, service, streams);

  /** Диагностика утечек: сколько подписчиков висит на сторе прямо сейчас. */
  app.get('/api/debug/subscribers', () => ({
    total: service.store.listenerCount(),
    openStreams: streams.size,
    byJob: Object.fromEntries(
      service.list().map((job) => [job.id, service.store.listenerCount(job.id)]),
    ),
  }));

  /**
   * Отладочный обрыв связи: рвёт все открытые SSE-соединения, оставляя задачи в
   * памяти живыми. Так проверяется главное обещание SSE — переподключиться самому
   * и доиграть пропущенное по `Last-Event-ID`. Убийство процесса для этого не
   * годится: вместе с ним исчезнут и задачи.
   */
  app.post('/api/debug/drop-streams', () => ({ dropped: streams.dropAll() }));

  app.addHook('onClose', () => {
    streams.dropAll();
    service.shutdown();
  });

  return { app, service, streams };
}
