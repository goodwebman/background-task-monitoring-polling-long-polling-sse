import { startJobRunner, type IJobRunnerHandle } from './job-runner.js';
import { JobStore } from './job-store.js';
import { toSnapshot } from './snapshot.js';
import type {
  IJobEvent,
  IJobSnapshot,
  IJobSpec,
  IJobSummary,
  IUpdatesResponse,
  JobEventListener,
} from './types.js';
import { waitForEvents } from './waiter.js';

export interface ICreateJobInput {
  readonly name?: string;
  readonly totalSteps?: number;
  readonly tickMs?: number;
  readonly logEvery?: number;
  readonly failAtStep?: number | null;
}

export interface IReplay {
  readonly snapshot: IJobSnapshot | null;
  readonly events: readonly IJobEvent[];
  readonly cursor: number;
}

export const JOB_DEFAULTS = {
  name: 'Генерация отчёта',
  totalSteps: 40,
  tickMs: 200,
  logEvery: 5,
} as const;

export const JOB_LIMITS = {
  totalSteps: { min: 1, max: 500 },
  tickMs: { min: 50, max: 5000 },
  logEvery: { min: 1, max: 100 },
} as const;

/** Таймаут удержания long polling запроса: меньше типичных 30с у прокси и балансеров. */
export const LONG_POLL_TIMEOUT_MS = 25_000;

function clamp(value: number, { min, max }: { min: number; max: number }): number {
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

/**
 * Прикладной фасад над стором и раннерами: маршруты не знают ни про таймеры,
 * ни про журнал событий — только про снимки и дельты.
 */
export class JobService {
  readonly store = new JobStore();
  readonly #runners = new Map<string, IJobRunnerHandle>();

  createJob(input: ICreateJobInput = {}): IJobSnapshot {
    const totalSteps = clamp(input.totalSteps ?? JOB_DEFAULTS.totalSteps, JOB_LIMITS.totalSteps);
    const spec: IJobSpec = {
      name: input.name?.trim() || JOB_DEFAULTS.name,
      totalSteps,
      tickMs: clamp(input.tickMs ?? JOB_DEFAULTS.tickMs, JOB_LIMITS.tickMs),
      logEvery: clamp(input.logEvery ?? JOB_DEFAULTS.logEvery, JOB_LIMITS.logEvery),
      failAtStep:
        input.failAtStep === null || input.failAtStep === undefined
          ? null
          : clamp(input.failAtStep, { min: 1, max: totalSteps }),
    };

    const record = this.store.create(spec);
    this.#runners.set(record.id, startJobRunner(this.store, record.id));

    return toSnapshot(record);
  }

  cancelJob(id: string): IJobSnapshot {
    const record = this.store.require(id);
    this.#runners.get(id)?.cancel();
    return toSnapshot(record);
  }

  getSnapshot(id: string): IJobSnapshot {
    return toSnapshot(this.store.require(id));
  }

  /** Версия задачи — из неё считается ETag. */
  getVersion(id: string): number {
    return this.store.require(id).version;
  }

  list(): IJobSummary[] {
    return this.store.list();
  }

  getEventsSince(id: string, cursor: number): readonly IJobEvent[] {
    return this.store.getEventsSince(id, cursor).events;
  }

  /**
   * Что отдать клиенту в момент подключения к потоку.
   *
   * `cursor === null` — холодный старт (нет `Last-Event-ID`): нужен снимок,
   * иначе клиент не узнает состояние задачи до подключения. Курсор есть, но
   * недостижим — снимок вместо дельты. Иначе — доигрывание пропущенного.
   */
  getReplay(id: string, cursor: number | null): IReplay {
    const record = this.store.require(id);

    if (cursor === null) {
      const snapshot = toSnapshot(record);
      return { snapshot, events: [], cursor: snapshot.cursor };
    }

    const { events, hasGap } = this.store.getEventsSince(id, cursor);
    if (hasGap) {
      const snapshot = toSnapshot(record);
      return { snapshot, events: [], cursor: snapshot.cursor };
    }

    return { snapshot: null, events, cursor: events.at(-1)?.seq ?? cursor };
  }

  subscribe(id: string, listener: JobEventListener): () => void {
    this.store.require(id);
    return this.store.subscribe(id, listener);
  }

  /**
   * Long polling: ждём события. Если курсор клиента недостижим (события вытеснены
   * из журнала или курсор из будущего) — вместо дельты отдаём снимок, иначе клиент
   * молча останется с дырой в состоянии.
   */
  async getUpdates(
    id: string,
    cursor: number,
    options: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<IUpdatesResponse> {
    const record = this.store.require(id);
    const result = await waitForEvents(this.store, id, cursor, {
      timeoutMs: options.timeoutMs ?? LONG_POLL_TIMEOUT_MS,
      ...(options.signal ? { signal: options.signal } : {}),
    });

    if (result.hasGap) {
      const snapshot = toSnapshot(record);
      return {
        snapshot,
        events: [],
        cursor: snapshot.cursor,
        serverTs: snapshot.serverTs,
        timedOut: false,
      };
    }

    const lastSeq = result.events.at(-1)?.seq ?? cursor;
    return {
      snapshot: null,
      events: result.events,
      cursor: lastSeq,
      serverTs: Date.now(),
      timedOut: result.timedOut,
    };
  }

  /** Останавливает все таймеры — нужно для graceful shutdown и изоляции тестов. */
  shutdown(): void {
    for (const runner of this.#runners.values()) runner.cancel();
    this.#runners.clear();
    this.store.clear();
  }
}
