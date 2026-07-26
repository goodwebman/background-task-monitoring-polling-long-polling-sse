import { percentile } from '../lib/percentile';
import type { ITransportStats } from './types';

/** Сколько замеров задержки держим для перцентилей. */
const MAX_LATENCY_SAMPLES = 500;

const EMPTY_STATS: ITransportStats = {
  requests: 0,
  notModified: 0,
  errors: 0,
  reconnects: 0,
  bodyBytes: 0,
  wireBytes: null,
  events: 0,
  skippedEvents: 0,
  latency: { p50: null, p95: null, last: null, samples: 0 },
  clockSkewMs: 0,
  bytesAreEstimated: false,
};

export interface IResponseRecord {
  readonly notModified?: boolean;
  readonly bodyBytes?: number;
}

/**
 * Счётчики транспорта — обычный observable-объект вне React.
 *
 * Живёт снаружи специально: события идут раз в 200 мс, и складывать их в `useState`
 * значит гонять перерисовку всего дерева на каждый байт. Компонент подписывается
 * через `useSyncExternalStore` и получает согласованный снимок без tearing.
 */
export class TransportStatsCollector {
  #requests = 0;
  #notModified = 0;
  #errors = 0;
  #reconnects = 0;
  #bodyBytes = 0;
  #wireBytes: number | null = null;
  #events = 0;
  #skippedEvents = 0;
  #latencies: number[] = [];
  #lastLatency: number | null = null;
  #clockSkewMs = 0;
  #bytesAreEstimated = false;

  #snapshot: ITransportStats = EMPTY_STATS;
  #dirty = false;
  readonly #listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  /**
   * Ссылка стабильна, пока счётчики не менялись: `useSyncExternalStore` сравнивает
   * снимки по `Object.is` и на новом объекте с теми же числами устроил бы
   * бесконечный цикл рендеров.
   */
  getSnapshot = (): ITransportStats => {
    if (this.#dirty) {
      this.#snapshot = {
        requests: this.#requests,
        notModified: this.#notModified,
        errors: this.#errors,
        reconnects: this.#reconnects,
        bodyBytes: this.#bodyBytes,
        wireBytes: this.#wireBytes,
        events: this.#events,
        skippedEvents: this.#skippedEvents,
        latency: {
          p50: percentile(this.#latencies, 50),
          p95: percentile(this.#latencies, 95),
          last: this.#lastLatency,
          samples: this.#latencies.length,
        },
        clockSkewMs: this.#clockSkewMs,
        bytesAreEstimated: this.#bytesAreEstimated,
      };
      this.#dirty = false;
    }

    return this.#snapshot;
  };

  /**
   * Запрос считается в момент отправки, а не получения ответа: висящий на сервере
   * long polling — это уже потраченное соединение, и в панели он должен быть виден
   * сразу, а не через 25 секунд.
   */
  recordRequestSent(): void {
    this.#requests += 1;
    this.#notify();
  }

  recordResponse({ notModified = false, bodyBytes = 0 }: IResponseRecord = {}): void {
    if (notModified) this.#notModified += 1;
    this.#bodyBytes += bodyBytes;
    this.#notify();
  }

  /**
   * Байты без запроса — так приходят кадры SSE: одно соединение, много данных.
   * Считать их запросами значило бы сломать главную метрику сравнения.
   */
  recordBytes(bytes: number): void {
    this.#bodyBytes += bytes;
    this.#notify();
  }

  recordError(): void {
    this.#errors += 1;
    this.#notify();
  }

  recordReconnect(): void {
    this.#reconnects += 1;
    this.#notify();
  }

  /** `skipped` — события, которые до UI поштучно не дошли (курсор перепрыгнул). */
  recordEvents(count: number, skipped = 0): void {
    this.#events += count;
    this.#skippedEvents += skipped;
    this.#notify();
  }

  recordLatency(ms: number): void {
    // Отрицательная задержка означала бы, что событие пришло раньше, чем возникло:
    // это не измерение, а недооценённый сдвиг часов. Прижимаем к нулю.
    const value = Math.max(0, Math.round(ms));
    this.#lastLatency = value;
    this.#latencies.push(value);
    if (this.#latencies.length > MAX_LATENCY_SAMPLES) this.#latencies.shift();
    this.#notify();
  }

  /** Байты с провода приходят из Performance API асинхронно, отдельным потоком. */
  recordWireBytes(bytes: number): void {
    this.#wireBytes = (this.#wireBytes ?? 0) + bytes;
    this.#notify();
  }

  setClockSkew(ms: number): void {
    if (this.#clockSkewMs === ms) return;
    this.#clockSkewMs = ms;
    this.#notify();
  }

  markBytesEstimated(): void {
    if (this.#bytesAreEstimated) return;
    this.#bytesAreEstimated = true;
    this.#notify();
  }

  reset(): void {
    this.#requests = 0;
    this.#notModified = 0;
    this.#errors = 0;
    this.#reconnects = 0;
    this.#bodyBytes = 0;
    this.#wireBytes = null;
    this.#events = 0;
    this.#skippedEvents = 0;
    this.#latencies = [];
    this.#lastLatency = null;
    this.#clockSkewMs = 0;
    this.#bytesAreEstimated = false;
    this.#snapshot = EMPTY_STATS;
    this.#dirty = false;
    this.#emit();
  }

  #notify(): void {
    this.#dirty = true;
    this.#emit();
  }

  #emit(): void {
    for (const listener of [...this.#listeners]) listener();
  }
}

export { EMPTY_STATS };
