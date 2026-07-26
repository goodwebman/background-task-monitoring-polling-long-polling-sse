/**
 * Байты с провода из Performance API.
 *
 * `transferSize` — единственный доступный из JS честный размер ответа: тело после
 * сжатия плюс заголовки. Тонкости, из-за которых это не универсальный счётчик:
 *
 * - запись появляется только когда ответ **завершён**, поэтому живой SSE-поток в
 *   неё не попадает никогда;
 * - для кросс-оригинных ответов без `Timing-Allow-Origin` браузер отдаёт 0
 *   (у нас всё через прокси на своём origin, так что цифры настоящие);
 * - в jsdom `PerformanceObserver` отсутствует — код обязан это переживать.
 */
export function observeApiTransferSize(
  urlPattern: string,
  onBytes: (bytes: number) => void,
): () => void {
  if (typeof PerformanceObserver === 'undefined') return () => undefined;

  const observer = new PerformanceObserver((list) => {
    let total = 0;
    for (const entry of list.getEntries()) {
      if (!entry.name.includes(urlPattern)) continue;
      const { transferSize } = entry as PerformanceResourceTiming;
      if (typeof transferSize === 'number') total += transferSize;
    }
    if (total > 0) onBytes(total);
  });

  try {
    observer.observe({ type: 'resource', buffered: false });
  } catch {
    // Старый браузер без поддержки типа 'resource' — счётчик просто останется пустым.
    return () => undefined;
  }

  return () => observer.disconnect();
}
