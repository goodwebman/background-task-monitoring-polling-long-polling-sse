/**
 * Мелочи HTTP-слоя поверх web-стандартных `Request`/`Response`.
 *
 * Фреймворка здесь намеренно нет: Vercel-функция и так принимает `Request` и
 * возвращает `Response`, а Fastify в serverless-окружении означал бы адаптер,
 * который на каждый холодный старт поднимает роутер ради одного маршрута.
 */

export const JSON_HEADERS: Readonly<Record<string, string>> = {
  'Content-Type': 'application/json; charset=utf-8',
};

export function json(data: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(data), {
    ...init,
    headers: { ...JSON_HEADERS, ...init.headers },
  });
}

export function jsonError(status: number, error: string, message: string): Response {
  return json({ error, message }, { status, headers: { 'Cache-Control': 'no-store' } });
}

export function jobNotFound(id: string): Response {
  return jsonError(404, 'JobNotFound', `Job ${id} not found`);
}

/**
 * Id задачи из пути.
 *
 * Vercel кладёт динамический сегмент в `[id]` в имени файла, но web-хендлеру вне
 * Next.js параметры маршрута не передаются — единственный надёжный источник это
 * сам URL. Заодно хендлеры остаются тестируемыми обычным `new Request(url)`.
 */
export function extractJobId(url: string): string | null {
  const segments = new URL(url).pathname.split('/').filter(Boolean);
  const index = segments.lastIndexOf('jobs');
  const id = index === -1 ? undefined : segments[index + 1];
  return id ? decodeURIComponent(id) : null;
}

export function parseNonNegativeInt(raw: string | null): number | null {
  if (raw === null || raw.trim() === '') return null;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

/**
 * Пауза, которую можно прервать.
 *
 * На abort резолвится, а не реджектится: вызывающие циклы всё равно перепроверяют
 * `signal.aborted` на каждой итерации, и исключение здесь означало бы try/catch
 * вокруг каждого ожидания без единой выгоды.
 */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();

  return new Promise<void>((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

/** Пустое тело трактуем как `null` — «создай задачу с дефолтами». */
export async function readJsonBody(request: Request): Promise<{ ok: true; value: unknown } | { ok: false }> {
  const text = await request.text();
  if (text.trim() === '') return { ok: true, value: null };

  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}
