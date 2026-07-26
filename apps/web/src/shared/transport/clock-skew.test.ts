import { describe, expect, it } from 'vitest';

import { ClockSkewEstimator, estimateSkew } from './clock-skew';

describe('estimateSkew', () => {
  it('при совпадающих часах сдвиг нулевой', () => {
    expect(estimateSkew({ startedAt: 1_000, finishedAt: 1_100, serverTs: 1_050 })).toBe(0);
  });

  it('часы сервера впереди — сдвиг положительный', () => {
    expect(estimateSkew({ startedAt: 1_000, finishedAt: 1_100, serverTs: 2_050 })).toBe(1_000);
  });

  it('часы сервера отстают — сдвиг отрицательный', () => {
    expect(estimateSkew({ startedAt: 1_000, finishedAt: 1_100, serverTs: 550 })).toBe(-500);
  });

  it('серверная метка в середине окна запроса — оценка точна независимо от RTT', () => {
    expect(estimateSkew({ startedAt: 0, finishedAt: 2_000, serverTs: 1_000 })).toBe(0);
  });
});

describe('ClockSkewEstimator', () => {
  it('без сэмплов считает часы синхронными', () => {
    const estimator = new ClockSkewEstimator();

    expect(estimator.skewMs).toBe(0);
    expect(estimator.toClientTime(5_000)).toBe(5_000);
  });

  it('держит оценку по сэмплу с наименьшим RTT', () => {
    const estimator = new ClockSkewEstimator();

    // Долгий запрос: серверная метка смещена шумом сети.
    estimator.add({ startedAt: 0, finishedAt: 2_000, serverTs: 1_900 });
    // Быстрый запрос: ему верим больше.
    estimator.add({ startedAt: 3_000, finishedAt: 3_020, serverTs: 3_110 });

    expect(estimator.skewMs).toBe(100);
    expect(estimator.samples).toBe(2);
  });

  it('не ухудшает оценку из-за более медленного сэмпла', () => {
    const estimator = new ClockSkewEstimator();
    estimator.add({ startedAt: 0, finishedAt: 20, serverTs: 110 });

    estimator.add({ startedAt: 1_000, finishedAt: 3_000, serverTs: 2_900 });

    expect(estimator.skewMs).toBe(100);
  });

  it('переводит серверное время в клиентское', () => {
    const estimator = new ClockSkewEstimator();
    estimator.add({ startedAt: 0, finishedAt: 20, serverTs: 1_010 });

    expect(estimator.skewMs).toBe(1_000);
    expect(estimator.toClientTime(5_000)).toBe(4_000);
  });

  it('reset обнуляет накопленное', () => {
    const estimator = new ClockSkewEstimator();
    estimator.add({ startedAt: 0, finishedAt: 20, serverTs: 1_010 });

    estimator.reset();

    expect(estimator.skewMs).toBe(0);
    expect(estimator.samples).toBe(0);
  });
});
