import { describe, expect, it } from 'vitest';

import {
  frameByteLength,
  serializeSseComment,
  serializeSseFrame,
  serializeSseRetry,
  SSE_HEADERS,
} from './sse.js';

describe('serializeSseFrame', () => {
  it('сериализует объект в data и закрывает кадр пустой строкой', () => {
    expect(serializeSseFrame({ data: { progress: 10 } })).toBe('data: {"progress":10}\n\n');
  });

  it('пишет id и event, когда они заданы', () => {
    const frame = serializeSseFrame({ id: 42, event: 'progress', data: { step: 4 } });

    expect(frame).toBe('id: 42\nevent: progress\ndata: {"step":4}\n\n');
  });

  it('разбивает многострочный data на несколько строк data:', () => {
    const frame = serializeSseFrame({ data: 'первая\nвторая' });

    expect(frame).toBe('data: первая\ndata: вторая\n\n');
  });

  it('нормализует CRLF и одиночный CR', () => {
    expect(serializeSseFrame({ data: 'a\r\nb\rc' })).toBe('data: a\ndata: b\ndata: c\n\n');
  });

  it('пишет retry, когда он задан', () => {
    expect(serializeSseFrame({ data: 'x', retry: 3000 })).toBe('retry: 3000\ndata: x\n\n');
  });

  it('порядок полей — id, event, retry, data', () => {
    const frame = serializeSseFrame({ id: 'a', event: 'log', retry: 1000, data: 'x' });

    expect(frame).toBe('id: a\nevent: log\nretry: 1000\ndata: x\n\n');
  });
});

describe('serializeSseComment', () => {
  it('heartbeat — это комментарий, который парсер клиента игнорирует', () => {
    expect(serializeSseComment()).toBe(': ping\n\n');
    expect(serializeSseComment('keep-alive')).toBe(': keep-alive\n\n');
  });
});

describe('serializeSseRetry', () => {
  it('отдаёт кадр только с паузой реконнекта', () => {
    expect(serializeSseRetry(3000)).toBe('retry: 3000\n\n');
  });
});

describe('frameByteLength', () => {
  it('считает байты, а не символы (кириллица — по два байта)', () => {
    expect(frameByteLength('data: ок\n\n')).toBe(12);
  });
});

describe('SSE_HEADERS', () => {
  it('содержит защиту от буферизации прокси', () => {
    expect(SSE_HEADERS['X-Accel-Buffering']).toBe('no');
    expect(SSE_HEADERS['Content-Type']).toContain('text/event-stream');
    expect(SSE_HEADERS['Cache-Control']).toContain('no-cache');
  });
});
