export type TransportKind = 'polling' | 'long-polling' | 'sse';

export type ConnectionState =
  | 'idle'
  | 'connecting'
  /** Соединение живо: SSE открыт, long polling висит на сервере. */
  | 'live'
  /** Пауза между запросами — состояние, которое бывает только у polling. */
  | 'waiting'
  | 'reconnecting'
  | 'error';

export interface ILatencyStats {
  readonly p50: number | null;
  readonly p95: number | null;
  readonly last: number | null;
  readonly samples: number;
}

export interface ITransportStats {
  /** Сколько HTTP-запросов ушло с момента подключения транспорта. */
  readonly requests: number;
  /** Из них 304 Not Modified — цена «пустых» опросов. */
  readonly notModified: number;
  /** Из них завершились ошибкой сети или сервера. */
  readonly errors: number;
  /** Переподключений: у SSE их считает браузер, у long polling — наш backoff. */
  readonly reconnects: number;
  /** Байты тел ответов, посчитанные на клиенте. */
  readonly bodyBytes: number;
  /**
   * Байты с провода вместе с заголовками (Performance API). `null` — браузер их
   * ещё не отдал: запись появляется только когда ответ завершён. Для живого
   * SSE-потока это значит «никогда, пока он открыт»: цифра прилетит одним куском
   * после закрытия соединения, и до тех пор рядом с ней стоит наша оценка.
   */
  readonly wireBytes: number | null;
  /** Сколько событий транспорт доставил поштучно. */
  readonly events: number;
  /**
   * Сколько событий «схлопнулось» между обновлениями: курсор прыгнул на N, а
   * отрисовали мы одно состояние. Ровно это и теряет наивный polling.
   */
  readonly skippedEvents: number;
  readonly latency: ILatencyStats;
  /** Оценка сдвига часов клиент/сервер, уже вычтенная из latency. */
  readonly clockSkewMs: number;
  /** Точность байтовых счётчиков: у SSE их приходится оценивать. */
  readonly bytesAreEstimated: boolean;
}
