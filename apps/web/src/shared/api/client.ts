import type { ZodType } from 'zod';

import { utf8ByteLength } from '../lib/byte-size';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface IJsonRequest<T> {
  readonly url: string;
  readonly schema: ZodType<T>;
  readonly method?: 'GET' | 'POST';
  readonly body?: unknown;
  readonly signal?: AbortSignal;
  /** Условный запрос: с ним сервер может ответить 304 вместо тела. */
  readonly ifNoneMatch?: string | null;
}

export interface IJsonResponse<T> {
  readonly status: number;
  /** 304 — тела нет, состояние на клиенте актуально. */
  readonly notModified: boolean;
  readonly data: T | null;
  readonly etag: string | null;
  /** Байты тела ответа после декодирования — считаем сами, без Content-Length. */
  readonly bodyBytes: number;
  /** Границы запроса по часам клиента: нужны для оценки сдвига часов. */
  readonly startedAt: number;
  readonly finishedAt: number;
}

/**
 * Тонкая обёртка над fetch: валидация ответа схемой, поддержка условных запросов
 * и замер размера тела.
 *
 * Тело читаем текстом и меряем сами: `Content-Length` не приходит при chunked, а
 * `Performance API` даёт байты с провода асинхронно и отдельным механизмом.
 */
export async function requestJson<T>({
  url,
  schema,
  method = 'GET',
  body,
  signal,
  ifNoneMatch,
}: IJsonRequest<T>): Promise<IJsonResponse<T>> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (ifNoneMatch) headers['If-None-Match'] = ifNoneMatch;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const startedAt = Date.now();
  const response = await fetch(url, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    ...(signal ? { signal } : {}),
  });
  const finishedAt = Date.now();

  const etag = response.headers.get('ETag');

  if (response.status === 304) {
    return { status: 304, notModified: true, data: null, etag, bodyBytes: 0, startedAt, finishedAt };
  }

  const text = await response.text();
  const bodyBytes = utf8ByteLength(text);

  if (!response.ok) {
    throw new ApiError(response.status, extractErrorMessage(text) ?? response.statusText);
  }

  return {
    status: response.status,
    notModified: false,
    data: schema.parse(JSON.parse(text)),
    etag,
    bodyBytes,
    startedAt,
    finishedAt,
  };
}

function extractErrorMessage(text: string): string | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && 'message' in parsed) {
      const { message } = parsed as { message?: unknown };
      if (typeof message === 'string') return message;
    }
  } catch {
    // Тело не JSON — вернём статус как есть.
  }
  return null;
}
