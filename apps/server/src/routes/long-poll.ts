import type { FastifyInstance } from 'fastify';

import { LONG_POLL_TIMEOUT_MS, type JobService } from '../core/job-service.js';
import { isAbortError } from '../core/waiter.js';

interface ILongPollRoute {
  readonly Params: { readonly id: string };
  readonly Querystring: { readonly since?: number; readonly timeoutMs?: number };
}

const schema = {
  params: {
    type: 'object',
    required: ['id'],
    properties: { id: { type: 'string', minLength: 1 } },
  },
  querystring: {
    type: 'object',
    additionalProperties: false,
    properties: {
      since: { type: 'integer', minimum: 0, default: 0 },
      // Управляемый таймаут нужен тестам и демонстрации «пустого» ответа.
      timeoutMs: { type: 'integer', minimum: 100, maximum: LONG_POLL_TIMEOUT_MS },
    },
  },
} as const;

/**
 * Long polling: сервер держит запрос до появления события или до таймаута.
 *
 * Таймаут заметно меньше 30с не просто так — балансировщики и прокси рвут
 * «зависшие» запросы по своим лимитам, и лучше закрыть соединение самому,
 * отдав честный пустой ответ, чем ловить обрыв на стороне клиента.
 */
export function registerLongPollRoutes(app: FastifyInstance, service: JobService): void {
  app.get<ILongPollRoute>('/api/jobs/:id/updates', { schema }, async (request, reply) => {
    const { id } = request.params;
    const since = request.query.since ?? 0;

    // Клиент отвалился — надо снять подписку, иначе слушатели копятся на каждом разрыве.
    const controller = new AbortController();
    const onClose = (): void => controller.abort();
    request.raw.on('close', onClose);

    reply.header('Cache-Control', 'no-store');

    try {
      const timeoutMs = request.query.timeoutMs;
      return await service.getUpdates(id, since, {
        signal: controller.signal,
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      });
    } catch (error) {
      if (isAbortError(error)) {
        // Соединения уже нет — отвечать некому и незачем.
        reply.hijack();
        return undefined;
      }
      throw error;
    } finally {
      request.raw.removeListener('close', onClose);
    }
  });
}
