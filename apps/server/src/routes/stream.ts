import type { FastifyInstance } from 'fastify';

import type { JobService } from '../core/job-service.js';
import {
  serializeSseComment,
  serializeSseFrame,
  serializeSseRetry,
  SSE_HEADERS,
} from '../core/sse.js';
import type { StreamRegistry } from '../core/stream-registry.js';
import type { IJobEvent } from '../core/types.js';

interface IStreamRoute {
  readonly Params: { readonly id: string };
  readonly Querystring: { readonly lastEventId?: number };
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
    // Запасной путь для курсора: заголовок Last-Event-ID браузер проставляет сам
    // только при своём автореконнекте, а при ручном переподключении его нет.
    properties: { lastEventId: { type: 'integer', minimum: 0 } },
  },
} as const;

/** Пауза перед автореконнектом EventSource. */
export const SSE_RETRY_MS = 3_000;
/**
 * Период heartbeat. Шлём именно событие, а не только комментарий: комментарий
 * держит соединение живым, но клиенту его не видно — EventSource не отдаёт
 * комментарии в JS. А клиенту нужно чем-то отличать «тишину, потому что нет
 * событий» от «тишину, потому что канал давно мёртв».
 */
export const SSE_HEARTBEAT_MS = 5_000;

function parseCursor(header: string | string[] | undefined, query: number | undefined): number | null {
  const raw = Array.isArray(header) ? header[0] : header;
  if (raw !== undefined && raw !== '') {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return query ?? null;
}

/**
 * SSE-поток задачи.
 *
 * Поток намеренно не закрывается после терминального события: закрытие заставило
 * бы EventSource переподключиться (он реконнектится на любой обрыв), и мы получили
 * бы цикл «подключился — узнал, что задача завершена — переподключился». Закрывает
 * соединение клиент, получив `done`.
 */
export function registerStreamRoutes(
  app: FastifyInstance,
  service: JobService,
  registry: StreamRegistry,
): void {
  app.get<IStreamRoute>('/api/jobs/:id/stream', { schema }, (request, reply) => {
    const { id } = request.params;
    // Проверяем задачу до hijack: после него отдать нормальный 404 уже нельзя.
    service.getVersion(id);

    const cursor = parseCursor(request.headers['last-event-id'], request.query.lastEventId);

    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, SSE_HEADERS);
    // Первые байты сразу: подсказка о паузе реконнекта плюс комментарий-заполнитель,
    // который пробивает буферы прокси, копящие ответ до «достаточного» объёма.
    res.write(serializeSseRetry(SSE_RETRY_MS));
    res.write(serializeSseComment('stream open'));

    const write = (chunk: string): void => {
      if (res.writableEnded || res.destroyed) return;
      res.write(chunk);
    };

    const writeEvent = (event: IJobEvent): void => {
      write(serializeSseFrame({ id: event.seq, event: event.type, data: event }));
    };

    const replay = service.getReplay(id, cursor);
    if (replay.snapshot) {
      write(
        serializeSseFrame({ id: replay.cursor, event: 'snapshot', data: replay.snapshot }),
      );
    }
    for (const event of replay.events) writeEvent(event);

    const unsubscribe = service.subscribe(id, writeEvent);
    const heartbeat = setInterval(() => {
      write(serializeSseFrame({ event: 'heartbeat', data: { serverTs: Date.now() } }));
    }, SSE_HEARTBEAT_MS);

    const unregister = registry.add(res);

    let closed = false;
    const cleanup = (): void => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      unsubscribe();
      unregister();
    };

    // Оба события обязательны: 'close' — нормальный уход клиента, 'error' —
    // оборванный сокет. Пропустишь любое — подписка и таймер останутся висеть.
    request.raw.on('close', cleanup);
    res.on('error', cleanup);
  });
}
