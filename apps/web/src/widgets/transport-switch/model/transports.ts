import type { TransportKind } from '@/shared/transport';

export interface ITransportDescription {
  readonly label: string;
  readonly summary: string;
  readonly cost: string;
}

export const TRANSPORTS: Record<TransportKind, ITransportDescription> = {
  polling: {
    label: 'Polling',
    summary:
      'Клиент сам дёргает сервер раз в N секунд и получает снимок состояния. С ETag неизменившийся ответ стоит 304 и пустого тела.',
    cost: 'Много запросов, задержка до интервала опроса, промежуточные события теряются.',
  },
  'long-polling': {
    label: 'Long polling',
    summary:
      'Запрос висит на сервере до появления события или до таймаута 25 с. Ответ — дельта событий начиная с курсора.',
    cost: 'Запрос на каждую порцию событий, задержка близка к RTT, реконнект пишем сами.',
  },
  sse: {
    label: 'SSE',
    summary:
      'Одно соединение на всю задачу, сервер шлёт кадры сам. Браузер переподключается автоматически и присылает Last-Event-ID.',
    cost: 'Один запрос на всё, минимальная задержка, но HTTP/1.1 даёт лишь 6 соединений на домен.',
  },
};

export const POLL_INTERVALS = [500, 1_000, 2_000, 5_000] as const;
