import { ifNoneMatchSatisfied, makeETag } from '../core/etag.js';
import {
  createJobBodySchema,
  LONG_POLL_TIMEOUT_MS,
  newJobRow,
  toJobSpec,
} from '../core/job-spec.js';
import { buildSchedule, eventsSince, type ISchedule } from '../core/schedule.js';
import {
  serializeSseComment,
  serializeSseFrame,
  serializeSseRetry,
  SSE_HEADERS,
} from '../core/sse.js';
import { toSnapshot, toSummary } from '../core/snapshot.js';
import type { IJobRow, IUpdatesResponse } from '../core/types.js';
import type { IJobsRepo } from '../db/jobs-repo.js';
import {
  extractJobId,
  jobNotFound,
  json,
  jsonError,
  parseNonNegativeInt,
  readJsonBody,
  sleep,
} from './respond.js';

/** Пауза перед автореконнектом EventSource. */
export const SSE_RETRY_MS = 3_000;

/**
 * Период heartbeat. Шлём именно событие, а не только комментарий: комментарий
 * держит соединение живым, но клиенту его не видно — EventSource не отдаёт
 * комментарии в JS. А клиенту нужно чем-то отличать «тишину, потому что нет
 * событий» от «тишины, потому что канал давно мёртв».
 */
export const SSE_HEARTBEAT_MS = 5_000;

/**
 * Сколько живёт одно SSE-соединение до планового закрытия.
 *
 * На долгоживущем сервере поток висел, пока клиент его не закроет. В serverless
 * так нельзя: у функции есть `maxDuration`, по достижении которого платформа
 * убивает выполнение — клиент получит обрыв на полукадре. Поэтому закрываемся
 * сами, заметно раньше платформенного потолка. Для EventSource это штатный конец
 * ответа: он переподключится с `Last-Event-ID`, и сервер доиграет пропущенное.
 * Ровно тот механизм, который транспорт и обещает — просто теперь он работает не
 * только на аварии.
 */
export const SSE_MAX_STREAM_MS = 110_000;

/**
 * Как часто перечитываем строку задачи из Neon.
 *
 * События генерируются локально и в БД за ними ходить незачем. Единственное, чего
 * инстанс не может узнать сам, — что кто-то нажал «отменить» на другом инстансе.
 * Отсюда цена: отмена доезжает до открытого потока с задержкой до этого интервала.
 * Сделать быстрее — значит платить лишними запросами к БД на каждое соединение.
 */
export const CANCEL_POLL_MS = 1_500;

/** Нижняя граница шага цикла ожидания — страховка от busy-loop. */
const MIN_SLEEP_MS = 20;

function withJob(
  request: Request,
  repo: IJobsRepo,
): Promise<{ id: string; row: IJobRow } | Response> {
  const id = extractJobId(request.url);
  if (!id) return Promise.resolve(jsonError(400, 'ValidationError', 'Не указан id задачи'));

  return repo.get(id).then((row) => (row ? { id, row } : jobNotFound(id)));
}

export async function handleListJobs(repo: IJobsRepo): Promise<Response> {
  const now = Date.now();
  const rows = await repo.list();

  return json(
    rows.map((row) => toSummary(row, buildSchedule(row, now))),
    { headers: { 'Cache-Control': 'no-store' } },
  );
}

export async function handleCreateJob(request: Request, repo: IJobsRepo): Promise<Response> {
  const body = await readJsonBody(request);
  if (!body.ok) return jsonError(400, 'ValidationError', 'Тело запроса не является JSON');

  const parsed = createJobBodySchema.safeParse(body.value);
  if (!parsed.success) {
    return jsonError(400, 'ValidationError', parsed.error.issues.map((i) => i.message).join('; '));
  }

  const row = newJobRow(toJobSpec(parsed.data));
  await repo.create(row);

  const schedule = buildSchedule(row, row.createdAt);
  return json(toSnapshot(row, schedule, row.createdAt), {
    status: 201,
    headers: { 'Cache-Control': 'no-store' },
  });
}

/**
 * Обычный polling. Условный запрос здесь — половина смысла упражнения: без
 * ETag/304 клиент качает один и тот же снимок десятки раз подряд.
 *
 * `Cache-Control: no-cache` означает «кэшируй, но всегда ревалидируй»: браузер
 * обязан сходить на сервер и получить 304, а не молча отдать копию из кэша —
 * иначе счётчики запросов на клиенте будут врать.
 */
export async function handleGetJob(request: Request, repo: IJobsRepo): Promise<Response> {
  const found = await withJob(request, repo);
  if (found instanceof Response) return found;

  const now = Date.now();
  const schedule = buildSchedule(found.row, now);
  const etag = makeETag(found.id, schedule.version);
  const headers = { 'Cache-Control': 'no-cache', ETag: etag };

  if (ifNoneMatchSatisfied(request.headers.get('if-none-match') ?? undefined, etag)) {
    return new Response(null, { status: 304, headers });
  }

  return json(toSnapshot(found.row, schedule, now), { headers });
}

export async function handleCancelJob(request: Request, repo: IJobsRepo): Promise<Response> {
  const id = extractJobId(request.url);
  if (!id) return jsonError(400, 'ValidationError', 'Не указан id задачи');

  const now = Date.now();
  const row = await repo.cancel(id, now);
  if (!row) return jobNotFound(id);

  return json(toSnapshot(row, buildSchedule(row, now), now), {
    headers: { 'Cache-Control': 'no-store' },
  });
}

/**
 * Сколько ждать до следующего витка цикла.
 *
 * Главная экономия обоих ожидающих транспортов: расписание детерминировано, и
 * момент следующего события известен заранее. Значит спать можно ровно до него,
 * а не дёргать БД каждые N миллисекунд в надежде что-то застать.
 */
function nextWakeup(
  schedule: ISchedule,
  now: number,
  { deadline, lastRead, lastBeat }: { deadline: number; lastRead: number; lastBeat?: number },
): number {
  const candidates = [deadline - now];
  if (schedule.nextEventTs !== null) candidates.push(schedule.nextEventTs - now);
  if (!schedule.finished) candidates.push(CANCEL_POLL_MS - (now - lastRead));
  if (lastBeat !== undefined) candidates.push(SSE_HEARTBEAT_MS - (now - lastBeat));

  return Math.max(MIN_SLEEP_MS, Math.min(...candidates));
}

/**
 * Long polling: держим запрос до появления события или до таймаута.
 *
 * Ждать больше нечего — раньше запрос висел на подписке в памяти процесса, теперь
 * он висит на часах. Событий «раньше времени» не бывает, поэтому ожидание точное,
 * а не опрос.
 */
export async function handleJobUpdates(request: Request, repo: IJobsRepo): Promise<Response> {
  const found = await withJob(request, repo);
  if (found instanceof Response) return found;

  const url = new URL(request.url);
  const since = parseNonNegativeInt(url.searchParams.get('since')) ?? 0;
  const requested = parseNonNegativeInt(url.searchParams.get('timeoutMs'));
  const timeoutMs = Math.min(Math.max(requested ?? LONG_POLL_TIMEOUT_MS, 100), LONG_POLL_TIMEOUT_MS);

  const { signal } = request;
  const deadline = Date.now() + timeoutMs;
  let row = found.row;
  let lastRead = Date.now();

  for (;;) {
    const now = Date.now();
    const schedule = buildSchedule(row, now);
    const { events, hasGap } = eventsSince(schedule, since);

    // Курсор недостижим — дельтой не обойтись, иначе клиент молча останется с
    // дырой в состоянии.
    if (hasGap) {
      const response: IUpdatesResponse = {
        snapshot: toSnapshot(row, schedule, now),
        events: [],
        cursor: schedule.version,
        serverTs: now,
        timedOut: false,
      };
      return json(response, { headers: { 'Cache-Control': 'no-store' } });
    }

    if (events.length > 0) {
      const response: IUpdatesResponse = {
        snapshot: null,
        events,
        cursor: events[events.length - 1]?.seq ?? since,
        serverTs: now,
        timedOut: false,
      };
      return json(response, { headers: { 'Cache-Control': 'no-store' } });
    }

    // Соединения уже нет — отвечать некому. Тело всё равно уйдёт в никуда.
    if (signal.aborted) return new Response(null, { status: 204 });
    if (now >= deadline) break;

    await sleep(nextWakeup(schedule, now, { deadline, lastRead }), signal);

    if (!schedule.finished && Date.now() - lastRead >= CANCEL_POLL_MS) {
      const fresh = await repo.get(found.id);
      lastRead = Date.now();
      if (fresh) row = fresh;
    }
  }

  const response: IUpdatesResponse = {
    snapshot: null,
    events: [],
    cursor: since,
    serverTs: Date.now(),
    timedOut: true,
  };
  return json(response, { headers: { 'Cache-Control': 'no-store' } });
}

function parseCursor(header: string | null, query: string | null): number | null {
  return parseNonNegativeInt(header) ?? parseNonNegativeInt(query);
}

/**
 * SSE-поток задачи.
 *
 * Поток не закрывается сразу после терминального события: закрытие заставило бы
 * EventSource переподключиться (он реконнектится на любой конец ответа), и мы
 * получили бы цикл «подключился — узнал, что задача завершена — переподключился».
 * Закрывает соединение клиент, получив `done`; мы лишь досиживаем до `SSE_MAX_STREAM_MS`.
 */
export async function handleJobStream(request: Request, repo: IJobsRepo): Promise<Response> {
  // Проверяем задачу до начала потока: после отдачи 200 нормальный 404 уже не отдать.
  const found = await withJob(request, repo);
  if (found instanceof Response) return found;
  const { id: jobId, row: initialRow } = found;

  const url = new URL(request.url);
  // Заголовок Last-Event-ID браузер проставляет сам только при своём
  // автореконнекте — при ручном переподключении курсор приезжает в query.
  const cursor = parseCursor(
    request.headers.get('last-event-id'),
    url.searchParams.get('lastEventId'),
  );

  const encoder = new TextEncoder();
  const { signal } = request;
  let closed = false;

  const onAbort = (): void => {
    closed = true;
  };
  signal.addEventListener('abort', onAbort, { once: true });

  async function pump(controller: ReadableStreamDefaultController<Uint8Array>): Promise<void> {
    const write = (chunk: string): void => {
      if (closed) return;
      try {
        controller.enqueue(encoder.encode(chunk));
      } catch {
        // Читатель ушёл — контроллер уже закрыт, писать некуда.
        closed = true;
      }
    };

    // Первые байты сразу: подсказка о паузе реконнекта плюс комментарий-заполнитель,
    // который пробивает буферы прокси, копящие ответ до «достаточного» объёма.
    write(serializeSseRetry(SSE_RETRY_MS));
    write(serializeSseComment('stream open'));

    let row = initialRow;
    let schedule = buildSchedule(row, Date.now());

    // Холодный старт (нет курсора) или курсор из будущего — нужен снимок, иначе
    // клиент не узнает состояние задачи до подключения.
    const replay = cursor === null ? null : eventsSince(schedule, cursor);
    let sent = cursor ?? 0;

    if (replay === null || replay.hasGap) {
      write(
        serializeSseFrame({
          id: schedule.version,
          event: 'snapshot',
          data: toSnapshot(row, schedule),
        }),
      );
      sent = schedule.version;
    } else {
      for (const event of replay.events) {
        write(serializeSseFrame({ id: event.seq, event: event.type, data: event }));
        sent = event.seq;
      }
    }

    const deadline = Date.now() + SSE_MAX_STREAM_MS;
    let lastRead = Date.now();
    let lastBeat = Date.now();

    while (!closed && Date.now() < deadline) {
      const now = Date.now();
      schedule = buildSchedule(row, now);

      for (const event of schedule.events) {
        if (event.seq <= sent) continue;
        write(serializeSseFrame({ id: event.seq, event: event.type, data: event }));
        sent = event.seq;
      }

      if (now - lastBeat >= SSE_HEARTBEAT_MS) {
        write(serializeSseFrame({ event: 'heartbeat', data: { serverTs: now } }));
        lastBeat = now;
      }

      await sleep(nextWakeup(schedule, now, { deadline, lastRead, lastBeat }), signal);

      if (!schedule.finished && Date.now() - lastRead >= CANCEL_POLL_MS) {
        const fresh = await repo.get(jobId);
        lastRead = Date.now();
        if (fresh) row = fresh;
      }
    }

    signal.removeEventListener('abort', onAbort);
    if (!closed) {
      closed = true;
      controller.close();
    }
  }

  const stream = new ReadableStream<Uint8Array>({
    // Без await: платформа должна получить `Response` немедленно, иначе первые
    // байты уедут клиенту только после того, как поток отработает целиком.
    start(controller) {
      void pump(controller);
    },
    cancel() {
      closed = true;
    },
  });

  return new Response(stream, { status: 200, headers: SSE_HEADERS });
}
