import { describe, expect, it } from 'vitest';

import { Backoff, computeBackoffDelay, DEFAULT_BACKOFF } from './backoff';

/** Детерминированный «рандом»: середина диапазона — джиттер обнуляется. */
const noJitter = (): number => 0.5;

describe('computeBackoffDelay', () => {
  it('растёт экспоненциально от базовой задержки', () => {
    const delays = [0, 1, 2, 3].map((attempt) =>
      computeBackoffDelay(attempt, DEFAULT_BACKOFF, noJitter),
    );

    expect(delays).toEqual([1_000, 2_000, 4_000, 8_000]);
  });

  it('упирается в потолок и не растёт дальше', () => {
    expect(computeBackoffDelay(10, DEFAULT_BACKOFF, noJitter)).toBe(DEFAULT_BACKOFF.maxMs);
    expect(computeBackoffDelay(100, DEFAULT_BACKOFF, noJitter)).toBe(DEFAULT_BACKOFF.maxMs);
  });

  it('джиттер держится в заданном коридоре', () => {
    const lowest = computeBackoffDelay(1, DEFAULT_BACKOFF, () => 0);
    const highest = computeBackoffDelay(1, DEFAULT_BACKOFF, () => 1);

    expect(lowest).toBe(1_500);
    expect(highest).toBe(2_500);
  });

  it('джиттер не выносит задержку за потолок', () => {
    expect(computeBackoffDelay(20, DEFAULT_BACKOFF, () => 1)).toBe(DEFAULT_BACKOFF.maxMs);
  });

  it('отрицательная попытка трактуется как первая', () => {
    expect(computeBackoffDelay(-5, DEFAULT_BACKOFF, noJitter)).toBe(DEFAULT_BACKOFF.baseMs);
  });

  it('на тысяче прогонов остаётся в границах ±jitterRatio', () => {
    const expected = 2_000;
    const spread = expected * DEFAULT_BACKOFF.jitterRatio;

    for (let i = 0; i < 1_000; i += 1) {
      const delay = computeBackoffDelay(1);
      expect(delay).toBeGreaterThanOrEqual(expected - spread);
      expect(delay).toBeLessThanOrEqual(expected + spread);
    }
  });
});

describe('Backoff', () => {
  it('на каждом вызове увеличивает попытку', () => {
    const backoff = new Backoff(DEFAULT_BACKOFF, noJitter);

    expect([backoff.next(), backoff.next(), backoff.next()]).toEqual([1_000, 2_000, 4_000]);
    expect(backoff.attempt).toBe(3);
  });

  it('reset возвращает счётчик к началу', () => {
    const backoff = new Backoff(DEFAULT_BACKOFF, noJitter);
    backoff.next();
    backoff.next();

    backoff.reset();

    expect(backoff.attempt).toBe(0);
    expect(backoff.next()).toBe(1_000);
  });
});
