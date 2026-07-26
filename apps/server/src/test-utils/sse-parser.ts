/**
 * Минимальный парсер text/event-stream для тестов.
 *
 * Отдельная реализация, а не переиспользование сериализатора: тест должен ловить
 * ошибку в формате, а не повторять её вслед за проверяемым кодом.
 */

export interface IParsedSseEvent {
  readonly id: string | null;
  readonly event: string;
  readonly data: string;
}

export function parseSseChunk(chunk: string): {
  events: IParsedSseEvent[];
  comments: string[];
  rest: string;
} {
  const events: IParsedSseEvent[] = [];
  const comments: string[] = [];

  const blocks = chunk.split('\n\n');
  const rest = blocks.pop() ?? '';

  for (const block of blocks) {
    let id: string | null = null;
    let event = 'message';
    const dataLines: string[] = [];

    for (const line of block.split('\n')) {
      if (line === '') continue;
      if (line.startsWith(':')) {
        comments.push(line.slice(1).trim());
        continue;
      }

      const separator = line.indexOf(':');
      const field = separator === -1 ? line : line.slice(0, separator);
      const value = separator === -1 ? '' : line.slice(separator + 1).trimStart();

      if (field === 'id') id = value;
      else if (field === 'event') event = value;
      else if (field === 'data') dataLines.push(value);
    }

    if (dataLines.length > 0) events.push({ id, event, data: dataLines.join('\n') });
  }

  return { events, comments, rest };
}

/**
 * Читает поток, пока предикат не скажет «хватит», и отдаёт разобранные события.
 * Без таймаута полагаемся на общий таймаут теста.
 */
export async function readSseEvents(
  body: ReadableStream<Uint8Array>,
  isEnough: (events: IParsedSseEvent[]) => boolean,
): Promise<{ events: IParsedSseEvent[]; comments: string[] }> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const events: IParsedSseEvent[] = [];
  const comments: string[] = [];
  let buffer = '';

  try {
    while (!isEnough(events)) {
      const { value, done } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const parsed = parseSseChunk(buffer);
      buffer = parsed.rest;
      events.push(...parsed.events);
      comments.push(...parsed.comments);
    }
  } finally {
    await reader.cancel();
  }

  return { events, comments };
}
