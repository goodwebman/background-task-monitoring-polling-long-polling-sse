/**
 * Доменные типы задачи и потока её событий.
 *
 * Единственный источник правды — журнал событий (`IJobEvent[]`). Снимок состояния
 * (`IJobSnapshot`) выводится из него: и сервер, и клиент применяют одни и те же
 * события одним и тем же способом. Отсюда `seq` — монотонный курсор внутри задачи,
 * по которому работают и `?since=`, и `Last-Event-ID`.
 */

export type JobStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';

export type JobTerminalStatus = Extract<JobStatus, 'done' | 'failed' | 'cancelled'>;

export type LogLevel = 'info' | 'warn' | 'error';

export interface ILogEntry {
  /** `seq` события, породившего запись — нужен клиенту для дедупликации при смене транспорта. */
  readonly seq: number;
  readonly ts: number;
  readonly level: LogLevel;
  readonly message: string;
}

export interface IProgressPayload {
  readonly progress: number;
  readonly step: number;
  readonly totalSteps: number;
}

export interface ILogPayload {
  readonly level: LogLevel;
  readonly message: string;
}

export interface IDonePayload {
  readonly status: JobTerminalStatus;
  readonly result: string | null;
  readonly error: string | null;
}

interface IJobEventBase {
  /** Монотонный номер события внутри задачи, начиная с 1. Он же id для SSE. */
  readonly seq: number;
  /** Серверное время появления события — из него клиент считает latency. */
  readonly ts: number;
}

export type IJobEvent =
  | (IJobEventBase & { readonly type: 'progress'; readonly payload: IProgressPayload })
  | (IJobEventBase & { readonly type: 'log'; readonly payload: ILogPayload })
  | (IJobEventBase & { readonly type: 'done'; readonly payload: IDonePayload });

export type JobEventType = IJobEvent['type'];

/** Событие без служебных полей — их проставляет стор при добавлении в журнал. */
export type JobEventInput =
  | { readonly type: 'progress'; readonly payload: IProgressPayload }
  | { readonly type: 'log'; readonly payload: ILogPayload }
  | { readonly type: 'done'; readonly payload: IDonePayload };

export interface IJobSpec {
  readonly name: string;
  readonly totalSteps: number;
  /** Интервал между шагами в мс — им регулируется частота потока событий. */
  readonly tickMs: number;
  /** Каждый N-й шаг сопровождается записью в лог. */
  readonly logEvery: number;
  /** Шаг, на котором задача упадёт (для проверки терминальных состояний). */
  readonly failAtStep: number | null;
}

export interface IJobRecord {
  readonly id: string;
  readonly spec: IJobSpec;
  readonly createdAt: number;
  status: JobStatus;
  progress: number;
  step: number;
  finishedAt: number | null;
  result: string | null;
  error: string | null;
  /** ++ на каждое событие. Основа ETag: версия меняется — ресурс изменился. */
  version: number;
  logs: ILogEntry[];
  events: IJobEvent[];
}

export interface IJobSnapshot {
  readonly id: string;
  readonly name: string;
  readonly status: JobStatus;
  readonly progress: number;
  readonly step: number;
  readonly totalSteps: number;
  readonly logs: readonly ILogEntry[];
  readonly result: string | null;
  readonly error: string | null;
  readonly createdAt: number;
  readonly finishedAt: number | null;
  /** `seq` последнего события, учтённого в снимке. */
  readonly cursor: number;
  /**
   * Серверное время последнего события. По нему polling считает возраст показанного
   * состояния: снимок не несёт самих событий, и без этой метки задержку доставки
   * у опроса измерить нечем.
   */
  readonly lastEventTs: number;
  /** Серверное время формирования ответа — используется для оценки сдвига часов. */
  readonly serverTs: number;
}

export interface IJobSummary {
  readonly id: string;
  readonly name: string;
  readonly status: JobStatus;
  readonly progress: number;
  readonly createdAt: number;
}

/** Ответ long polling: либо дельта событий, либо снимок, если курсор устарел. */
export interface IUpdatesResponse {
  readonly snapshot: IJobSnapshot | null;
  readonly events: readonly IJobEvent[];
  readonly cursor: number;
  readonly serverTs: number;
  /** true — сервер отпустил запрос по таймауту, событий не появилось. */
  readonly timedOut: boolean;
}

export type JobEventListener = (event: IJobEvent) => void;
