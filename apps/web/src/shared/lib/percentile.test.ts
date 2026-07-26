import { describe, expect, it } from 'vitest';

import { percentile } from './percentile';

describe('percentile', () => {
  it('на пустом наборе возвращает null', () => {
    expect(percentile([], 50)).toBeNull();
  });

  it('на одном значении возвращает его для любого перцентиля', () => {
    expect(percentile([42], 50)).toBe(42);
    expect(percentile([42], 95)).toBe(42);
  });

  it('не зависит от порядка входных данных', () => {
    expect(percentile([30, 10, 20, 40], 50)).toBe(percentile([10, 20, 30, 40], 50));
  });

  it('p50 — медиана по ближайшему рангу', () => {
    expect(percentile([10, 20, 30, 40, 50], 50)).toBe(30);
  });

  it('p95 подсвечивает хвост, который среднее прячет', () => {
    const values = [...Array.from({ length: 19 }, () => 10), 5_000];

    expect(percentile(values, 50)).toBe(10);
    expect(percentile(values, 95)).toBe(10);
    expect(percentile(values, 100)).toBe(5_000);
  });

  it('p0 отдаёт минимум', () => {
    expect(percentile([10, 20, 30], 0)).toBe(10);
  });
});
