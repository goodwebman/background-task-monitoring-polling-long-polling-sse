import { describe, expect, it } from 'vitest';

import { ifNoneMatchSatisfied, makeETag } from './etag.js';

describe('makeETag', () => {
  it('строит слабый тег из id и версии', () => {
    expect(makeETag('job-1', 7)).toBe('W/"job-1-7"');
  });

  it('одна и та же версия даёт один и тот же тег', () => {
    expect(makeETag('job-1', 7)).toBe(makeETag('job-1', 7));
  });

  it('новая версия задачи меняет тег', () => {
    expect(makeETag('job-1', 7)).not.toBe(makeETag('job-1', 8));
  });
});

describe('ifNoneMatchSatisfied', () => {
  const etag = makeETag('job-1', 7);

  it('без заголовка совпадения нет', () => {
    expect(ifNoneMatchSatisfied(undefined, etag)).toBe(false);
    expect(ifNoneMatchSatisfied('', etag)).toBe(false);
  });

  it('совпадает с точно таким же тегом', () => {
    expect(ifNoneMatchSatisfied('W/"job-1-7"', etag)).toBe(true);
  });

  it('слабое сравнение: префикс W/ при сравнении игнорируется', () => {
    expect(ifNoneMatchSatisfied('"job-1-7"', etag)).toBe(true);
  });

  it('понимает список тегов', () => {
    expect(ifNoneMatchSatisfied('W/"job-1-5", W/"job-1-7"', etag)).toBe(true);
    expect(ifNoneMatchSatisfied('W/"job-1-5", W/"job-1-6"', etag)).toBe(false);
  });

  it('звёздочка совпадает с любым тегом', () => {
    expect(ifNoneMatchSatisfied('*', etag)).toBe(true);
  });

  it('чужая версия не совпадает', () => {
    expect(ifNoneMatchSatisfied('W/"job-1-6"', etag)).toBe(false);
  });

  it('чужая задача с той же версией не совпадает', () => {
    expect(ifNoneMatchSatisfied('W/"job-2-7"', etag)).toBe(false);
  });
});
