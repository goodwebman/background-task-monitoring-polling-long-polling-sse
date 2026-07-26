/**
 * Сериализация формата text/event-stream (WHATWG HTML §server-sent events).
 *
 * Чистые функции без Node-зависимостей: тестируются построчно, а не через сокет.
 */

export interface ISseFrame {
  /** Попадает в `Last-Event-ID` браузера при реконнекте. */
  readonly id?: number | string;
  /** Имя события: без него браузер шлёт всё в `onmessage`. */
  readonly event?: string;
  readonly data: unknown;
  /** Подсказка браузеру, через сколько мс переподключаться. */
  readonly retry?: number;
}

export const SSE_HEADERS: Readonly<Record<string, string>> = {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-cache, no-transform',
  Connection: 'keep-alive',
  // Без этого nginx с дефолтным proxy_buffering копит ответ в буфере,
  // и поток «оживает» только после закрытия соединения.
  'X-Accel-Buffering': 'no',
};

/**
 * Многострочный `data` разбивается на несколько `data:` строк — иначе перевод
 * строки внутри значения оборвёт кадр. Кадр всегда заканчивается пустой строкой.
 */
export function serializeSseFrame(frame: ISseFrame): string {
  const lines: string[] = [];

  if (frame.id !== undefined) lines.push(`id: ${frame.id}`);
  if (frame.event !== undefined) lines.push(`event: ${frame.event}`);
  if (frame.retry !== undefined) lines.push(`retry: ${frame.retry}`);

  const raw = typeof frame.data === 'string' ? frame.data : JSON.stringify(frame.data);
  for (const line of (raw ?? '').split(/\r\n|\r|\n/)) lines.push(`data: ${line}`);

  return `${lines.join('\n')}\n\n`;
}

/** Комментарий-heartbeat: держит соединение живым и пробивает буферы прокси. */
export function serializeSseComment(text = 'ping'): string {
  return `: ${text}\n\n`;
}

/**
 * Отдельный кадр только с `retry` — задаёт браузеру паузу перед автореконнектом
 * EventSource (по умолчанию она порядка секунды и зависит от реализации).
 */
export function serializeSseRetry(ms: number): string {
  return `retry: ${ms}\n\n`;
}

/** Размер кадра на проводе (без HTTP-заголовков) — для честного счётчика байт. */
export function frameByteLength(frame: string): number {
  return Buffer.byteLength(frame, 'utf8');
}
