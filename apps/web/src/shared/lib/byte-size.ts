const encoder = new TextEncoder();

/** Длина строки в байтах UTF-8 — кириллица и эмодзи весят больше одного байта. */
export function utf8ByteLength(text: string): number {
  return encoder.encode(text).length;
}

const UNITS = ['Б', 'КБ', 'МБ'] as const;

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} ${UNITS[0]}`;

  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < UNITS.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }

  return `${value.toFixed(value < 10 ? 1 : 0)} ${UNITS[unitIndex]}`;
}
