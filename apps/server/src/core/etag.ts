/**
 * ETag поверх версии задачи.
 *
 * Считаем не от тела ответа, а от `version`: тело содержит `serverTs`, который
 * меняется на каждый запрос, и хэш от тела никогда бы не совпал — 304 не случился
 * бы ни разу. Тег слабый (`W/`): семантически ресурс тот же, побайтовой
 * идентичности мы не обещаем.
 */
export function makeETag(jobId: string, version: number): string {
  return `W/"${jobId}-${version}"`;
}

/** Нормализует тег к opaque-части: `W/"abc"` → `"abc"`. */
function toOpaque(tag: string): string {
  const trimmed = tag.trim();
  return trimmed.startsWith('W/') ? trimmed.slice(2) : trimmed;
}

/**
 * Слабое сравнение по RFC 9110 §13.1.2: заголовок может содержать список тегов
 * или `*`, а `W/`-префикс при сравнении для `If-None-Match` игнорируется.
 */
export function ifNoneMatchSatisfied(header: string | undefined, etag: string): boolean {
  if (!header) return false;

  const value = header.trim();
  if (value === '*') return true;

  const target = toOpaque(etag);
  return value.split(',').some((candidate) => toOpaque(candidate) === target);
}
