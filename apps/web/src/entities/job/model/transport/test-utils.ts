import { vi, type Mock } from 'vitest';

import type { IJobEvent, IJobSnapshot, IUpdatesResponse } from '../../api/schemas';

export function makeSnapshot(overrides: Partial<IJobSnapshot> = {}): IJobSnapshot {
  return {
    id: 'job-1',
    name: 'Отчёт',
    status: 'running',
    progress: 10,
    step: 1,
    totalSteps: 10,
    logs: [],
    result: null,
    error: null,
    createdAt: 1_000,
    finishedAt: null,
    cursor: 1,
    lastEventTs: 1_100,
    serverTs: 1_200,
    ...overrides,
  };
}

export function progressEvent(seq: number, progress: number): IJobEvent {
  return {
    seq,
    ts: 1_000 + seq,
    type: 'progress',
    payload: { progress, step: seq, totalSteps: 10 },
  };
}

export function doneEvent(seq: number): IJobEvent {
  return {
    seq,
    ts: 1_000 + seq,
    type: 'done',
    payload: { status: 'done', result: 'готово', error: null },
  };
}

export function makeUpdates(overrides: Partial<IUpdatesResponse> = {}): IUpdatesResponse {
  return {
    snapshot: null,
    events: [],
    cursor: 1,
    serverTs: 1_500,
    timedOut: false,
    ...overrides,
  };
}

export interface IFakeResponseInit {
  readonly status?: number;
  readonly etag?: string;
  readonly body?: unknown;
}

/** Ответ, достаточный для `requestJson`: статус, ETag и тело текстом. */
export function fakeResponse({ status = 200, etag, body }: IFakeResponseInit = {}): Response {
  const headers = new Headers();
  if (etag) headers.set('ETag', etag);
  const text = body === undefined ? '' : JSON.stringify(body);

  return {
    status,
    ok: status >= 200 && status < 300,
    statusText: `status ${status}`,
    headers,
    text: () => Promise.resolve(text),
  } as unknown as Response;
}

export type FetchMock = Mock<(url: string, init?: RequestInit) => Promise<Response>>;

/** Подменяет глобальный fetch и возвращает мок для настройки в тесте. */
export function stubFetch(): FetchMock {
  const mock: FetchMock = vi.fn();
  vi.stubGlobal('fetch', mock);
  return mock;
}

type Listener = (event: MessageEvent<string> | Event) => void;

/**
 * Двойник EventSource: jsdom его не реализует, а мокать сеть нам и не нужно —
 * нужен контроль над тем, какие кадры и в каком порядке «пришли».
 */
export class FakeEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;

  static instances: FakeEventSource[] = [];

  readonly url: string;
  readyState: number = FakeEventSource.CONNECTING;
  closed = false;

  readonly #listeners = new Map<string, Set<Listener>>();

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  static reset(): void {
    FakeEventSource.instances = [];
  }

  static get last(): FakeEventSource {
    const instance = FakeEventSource.instances.at(-1);
    if (!instance) throw new Error('EventSource ещё не создавался');
    return instance;
  }

  addEventListener(type: string, listener: Listener): void {
    const set = this.#listeners.get(type) ?? new Set<Listener>();
    set.add(listener);
    this.#listeners.set(type, set);
  }

  removeEventListener(type: string, listener: Listener): void {
    this.#listeners.get(type)?.delete(listener);
  }

  close(): void {
    this.closed = true;
    this.readyState = FakeEventSource.CLOSED;
  }

  listenerCount(type?: string): number {
    if (type !== undefined) return this.#listeners.get(type)?.size ?? 0;
    let total = 0;
    for (const set of this.#listeners.values()) total += set.size;
    return total;
  }

  emitOpen(): void {
    this.readyState = FakeEventSource.OPEN;
    this.#dispatch('open', new Event('open'));
  }

  emitMessage(type: string, data: unknown, lastEventId = ''): void {
    const event = new MessageEvent(type, { data: JSON.stringify(data), lastEventId });
    this.#dispatch(type, event);
  }

  /** `nextState` имитирует поведение браузера: CONNECTING — будет повтор. */
  emitError(nextState: number = FakeEventSource.CONNECTING): void {
    this.readyState = nextState;
    this.#dispatch('error', new Event('error'));
  }

  #dispatch(type: string, event: Event): void {
    for (const listener of [...(this.#listeners.get(type) ?? [])]) {
      listener(event);
    }
  }
}
