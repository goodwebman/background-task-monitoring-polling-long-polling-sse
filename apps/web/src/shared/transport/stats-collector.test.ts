import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TransportStatsCollector } from './stats-collector';

describe('TransportStatsCollector', () => {
  let collector: TransportStatsCollector;

  beforeEach(() => {
    collector = new TransportStatsCollector();
  });

  it('стартует с нулевыми счётчиками', () => {
    expect(collector.getSnapshot()).toMatchObject({
      requests: 0,
      notModified: 0,
      bodyBytes: 0,
      wireBytes: null,
      events: 0,
      skippedEvents: 0,
      latency: { p50: null, p95: null, last: null, samples: 0 },
    });
  });

  it('считает запросы, 304 и байты тел', () => {
    collector.recordRequestSent();
    collector.recordResponse({ bodyBytes: 400 });
    collector.recordRequestSent();
    collector.recordResponse({ notModified: true });
    collector.recordRequestSent();
    collector.recordResponse({ notModified: true });

    expect(collector.getSnapshot()).toMatchObject({
      requests: 3,
      notModified: 2,
      bodyBytes: 400,
    });
  });

  it('запрос считается сразу при отправке, ещё до ответа', () => {
    collector.recordRequestSent();

    expect(collector.getSnapshot()).toMatchObject({ requests: 1, bodyBytes: 0 });
  });

  it('recordBytes добавляет байты, не увеличивая счётчик запросов', () => {
    collector.recordRequestSent();
    collector.recordBytes(150);
    collector.recordBytes(90);

    expect(collector.getSnapshot()).toMatchObject({ requests: 1, bodyBytes: 240 });
  });

  it('копит байты с провода отдельно от тел', () => {
    collector.recordWireBytes(120);
    collector.recordWireBytes(80);

    expect(collector.getSnapshot().wireBytes).toBe(200);
  });

  it('считает события и пропуски', () => {
    collector.recordEvents(3);
    collector.recordEvents(1, 6);

    expect(collector.getSnapshot()).toMatchObject({ events: 4, skippedEvents: 6 });
  });

  it('считает перцентили задержки, а не среднее', () => {
    for (const value of [10, 20, 30, 40, 1_000]) collector.recordLatency(value);

    expect(collector.getSnapshot().latency).toEqual({
      p50: 30,
      p95: 1_000,
      last: 1_000,
      samples: 5,
    });
  });

  it('прижимает отрицательную задержку к нулю', () => {
    collector.recordLatency(-250);

    expect(collector.getSnapshot().latency.last).toBe(0);
  });

  it('округляет дробные замеры', () => {
    collector.recordLatency(12.4);

    expect(collector.getSnapshot().latency.last).toBe(12);
  });

  it('не копит замеры сверх лимита', () => {
    for (let i = 0; i < 700; i += 1) collector.recordLatency(i);

    expect(collector.getSnapshot().latency.samples).toBe(500);
  });

  it('отдаёт ту же ссылку, пока ничего не менялось', () => {
    collector.recordRequestSent();
    const first = collector.getSnapshot();

    expect(collector.getSnapshot()).toBe(first);

    collector.recordRequestSent();
    expect(collector.getSnapshot()).not.toBe(first);
  });

  it('уведомляет подписчиков о каждом изменении', () => {
    const listener = vi.fn();
    collector.subscribe(listener);

    collector.recordRequestSent();
    collector.recordError();
    collector.recordReconnect();

    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('после отписки не уведомляет', () => {
    const listener = vi.fn();
    const unsubscribe = collector.subscribe(listener);

    unsubscribe();
    collector.recordRequestSent();

    expect(listener).not.toHaveBeenCalled();
  });

  it('setClockSkew не дёргает подписчиков на том же значении', () => {
    const listener = vi.fn();
    collector.subscribe(listener);

    collector.setClockSkew(120);
    collector.setClockSkew(120);

    expect(listener).toHaveBeenCalledTimes(1);
    expect(collector.getSnapshot().clockSkewMs).toBe(120);
  });

  it('помечает байты оценочными только один раз', () => {
    const listener = vi.fn();
    collector.subscribe(listener);

    collector.markBytesEstimated();
    collector.markBytesEstimated();

    expect(listener).toHaveBeenCalledTimes(1);
    expect(collector.getSnapshot().bytesAreEstimated).toBe(true);
  });

  it('reset обнуляет всё и уведомляет подписчиков', () => {
    const listener = vi.fn();
    collector.recordRequestSent();
    collector.recordResponse({ bodyBytes: 100 });
    collector.recordLatency(50);
    collector.subscribe(listener);

    collector.reset();

    expect(collector.getSnapshot()).toMatchObject({
      requests: 0,
      bodyBytes: 0,
      latency: { p50: null, samples: 0 },
    });
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
