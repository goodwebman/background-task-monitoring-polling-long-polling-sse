import { describe, expect, it } from 'vitest';

import { formatBytes, utf8ByteLength } from './byte-size';

describe('utf8ByteLength', () => {
  it('латиница — байт на символ', () => {
    expect(utf8ByteLength('abc')).toBe(3);
  });

  it('кириллица — два байта на символ', () => {
    expect(utf8ByteLength('ок')).toBe(4);
  });

  it('пустая строка — ноль', () => {
    expect(utf8ByteLength('')).toBe(0);
  });
});

describe('formatBytes', () => {
  it('до килобайта показывает байты', () => {
    expect(formatBytes(0)).toBe('0 Б');
    expect(formatBytes(1_023)).toBe('1023 Б');
  });

  it('переводит в килобайты с одним знаком', () => {
    expect(formatBytes(1_024)).toBe('1.0 КБ');
    expect(formatBytes(1_536)).toBe('1.5 КБ');
  });

  it('крупные значения показывает без дробей', () => {
    expect(formatBytes(20 * 1_024)).toBe('20 КБ');
  });

  it('переходит в мегабайты', () => {
    expect(formatBytes(3 * 1_024 * 1_024)).toBe('3.0 МБ');
  });
});
