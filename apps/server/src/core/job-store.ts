import { randomUUID } from 'node:crypto';

import { JobAlreadyFinishedError, JobNotFoundError } from './errors.js';
import type {
  IJobEvent,
  IJobRecord,
  IJobSpec,
  IJobSummary,
  JobEventInput,
  JobEventListener,
} from './types.js';

/** Сколько событий держим для доигрывания по `?since=` / `Last-Event-ID`. */
export const MAX_RETAINED_EVENTS = 500;
/** Сколько записей лога держим в состоянии задачи. */
export const MAX_RETAINED_LOGS = 200;

export interface IEventsSinceResult {
  readonly events: readonly IJobEvent[];
  /**
   * true — запрошенный курсор недостижим: часть событий уже вытеснена из журнала
   * (или курсор из будущего, например после перезапуска сервера). Клиенту нужно
   * отдать снимок, а не дельту.
   */
  readonly hasGap: boolean;
}

const TERMINAL_STATUSES = new Set(['done', 'failed', 'cancelled']);

/**
 * Хранилище задач в памяти: журнал событий + подписки.
 *
 * Подписки держим в обычном `Set`, а не в `EventEmitter`: нужен предсказуемый
 * `listenerCount` для тестов на утечки и никаких предупреждений о >10 слушателях —
 * при десятке открытых вкладок с long polling их будет сильно больше.
 */
export class JobStore {
  readonly #jobs = new Map<string, IJobRecord>();
  readonly #listeners = new Map<string, Set<JobEventListener>>();

  create(spec: IJobSpec, id: string = randomUUID()): IJobRecord {
    const record: IJobRecord = {
      id,
      spec,
      createdAt: Date.now(),
      status: 'queued',
      progress: 0,
      step: 0,
      finishedAt: null,
      result: null,
      error: null,
      version: 0,
      logs: [],
      events: [],
    };

    this.#jobs.set(id, record);
    return record;
  }

  get(id: string): IJobRecord | undefined {
    return this.#jobs.get(id);
  }

  require(id: string): IJobRecord {
    const record = this.#jobs.get(id);
    if (!record) throw new JobNotFoundError(id);
    return record;
  }

  /** От новых к старым. Порядок вставки в Map стабилен — по `createdAt` сортировать
   * нельзя: две задачи, созданные в одну миллисекунду, встали бы произвольно. */
  list(): IJobSummary[] {
    return [...this.#jobs.values()]
      .reverse()
      .map((job) => ({
        id: job.id,
        name: job.spec.name,
        status: job.status,
        progress: job.progress,
        createdAt: job.createdAt,
      }));
  }

  isFinished(id: string): boolean {
    return TERMINAL_STATUSES.has(this.require(id).status);
  }

  /**
   * Добавляет событие в журнал, применяет его к состоянию и синхронно уведомляет
   * подписчиков. Возвращает событие уже с проставленными `seq`/`ts`.
   */
  append(id: string, input: JobEventInput): IJobEvent {
    const record = this.require(id);
    if (TERMINAL_STATUSES.has(record.status)) throw new JobAlreadyFinishedError(id);

    const event = {
      ...input,
      seq: record.version + 1,
      ts: Date.now(),
    } as IJobEvent;

    record.version = event.seq;
    record.events.push(event);
    if (record.events.length > MAX_RETAINED_EVENTS) {
      record.events.splice(0, record.events.length - MAX_RETAINED_EVENTS);
    }

    applyEvent(record, event);
    this.#emit(id, event);

    return event;
  }

  getEventsSince(id: string, cursor: number): IEventsSinceResult {
    const record = this.require(id);
    const oldestRetained = record.events[0]?.seq;

    // Курсор из будущего — состояние клиента несовместимо с нашим журналом
    // (например, клиент пережил перезапуск сервера).
    if (cursor > record.version) return { events: [], hasGap: true };
    // Часть событий уже вытеснена из журнала — дельтой не обойтись.
    if (oldestRetained !== undefined && cursor < oldestRetained - 1) {
      return { events: [], hasGap: true };
    }

    return {
      events: record.events.filter((event) => event.seq > cursor),
      hasGap: false,
    };
  }

  subscribe(id: string, listener: JobEventListener): () => void {
    let listeners = this.#listeners.get(id);
    if (!listeners) {
      listeners = new Set();
      this.#listeners.set(id, listeners);
    }
    listeners.add(listener);

    let unsubscribed = false;
    return () => {
      if (unsubscribed) return;
      unsubscribed = true;

      const current = this.#listeners.get(id);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) this.#listeners.delete(id);
    };
  }

  /** Диагностика утечек: сколько живых подписчиков висит на задаче. */
  listenerCount(id?: string): number {
    if (id !== undefined) return this.#listeners.get(id)?.size ?? 0;
    let total = 0;
    for (const listeners of this.#listeners.values()) total += listeners.size;
    return total;
  }

  clear(): void {
    this.#jobs.clear();
    this.#listeners.clear();
  }

  #emit(id: string, event: IJobEvent): void {
    const listeners = this.#listeners.get(id);
    if (!listeners) return;

    // Копия — подписчик вправе отписаться прямо из обработчика (так делает waiter).
    for (const listener of [...listeners]) {
      try {
        listener(event);
      } catch {
        // Сломанный подписчик не должен ронять продюсера событий.
      }
    }
  }
}

/**
 * Применяет событие к состоянию задачи. Экспортируется отдельно: ровно эту логику
 * повторяет клиентский reducer, поэтому она должна читаться как спецификация.
 */
export function applyEvent(record: IJobRecord, event: IJobEvent): void {
  switch (event.type) {
    case 'progress': {
      record.status = 'running';
      record.progress = event.payload.progress;
      record.step = event.payload.step;
      break;
    }
    case 'log': {
      record.logs.push({
        seq: event.seq,
        ts: event.ts,
        level: event.payload.level,
        message: event.payload.message,
      });
      if (record.logs.length > MAX_RETAINED_LOGS) {
        record.logs.splice(0, record.logs.length - MAX_RETAINED_LOGS);
      }
      break;
    }
    case 'done': {
      record.status = event.payload.status;
      record.result = event.payload.result;
      record.error = event.payload.error;
      record.finishedAt = event.ts;
      if (event.payload.status === 'done') record.progress = 100;
      break;
    }
  }
}
