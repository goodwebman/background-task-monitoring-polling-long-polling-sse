import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { startJobRunner } from './job-runner.js';
import { JobStore } from './job-store.js';
import type { IJobEvent, IJobSpec } from './types.js';

const SPEC: IJobSpec = {
  name: 'Тестовая задача',
  totalSteps: 4,
  tickMs: 100,
  logEvery: 2,
  failAtStep: null,
};

function typesOf(events: readonly IJobEvent[]): string[] {
  return events.map((event) => event.type);
}

describe('startJobRunner', () => {
  let store: JobStore;

  beforeEach(() => {
    vi.useFakeTimers();
    store = new JobStore();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('сразу пишет в лог, что задача принята, но прогресса ещё нет', () => {
    const { id } = store.create(SPEC);

    startJobRunner(store, id);

    const record = store.require(id);
    expect(typesOf(record.events)).toEqual(['log']);
    expect(record.status).toBe('queued');
  });

  it('на каждом тике двигает прогресс', () => {
    const { id } = store.create(SPEC);
    startJobRunner(store, id);

    vi.advanceTimersByTime(100);

    const record = store.require(id);
    expect(record.status).toBe('running');
    expect(record.step).toBe(1);
    expect(record.progress).toBe(25);
  });

  it('пишет в лог каждый logEvery-й шаг', () => {
    const { id } = store.create(SPEC);
    startJobRunner(store, id);

    vi.advanceTimersByTime(200);

    // log(принята) + progress + progress + log(шаг 2)
    expect(typesOf(store.require(id).events)).toEqual(['log', 'progress', 'progress', 'log']);
  });

  it('доводит задачу до done и проставляет результат', () => {
    const { id } = store.create(SPEC);
    const handle = startJobRunner(store, id);

    vi.advanceTimersByTime(400);

    const record = store.require(id);
    expect(record.status).toBe('done');
    expect(record.progress).toBe(100);
    expect(record.result).toContain('4');
    expect(handle.isRunning).toBe(false);
  });

  it('не оставляет висящих таймеров после завершения', () => {
    const { id } = store.create(SPEC);
    startJobRunner(store, id);

    vi.advanceTimersByTime(400);
    const versionAtFinish = store.require(id).version;
    vi.advanceTimersByTime(10_000);

    expect(store.require(id).version).toBe(versionAtFinish);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('падает на заданном шаге и пишет причину', () => {
    const { id } = store.create({ ...SPEC, failAtStep: 2 });
    startJobRunner(store, id);

    vi.advanceTimersByTime(200);

    const record = store.require(id);
    expect(record.status).toBe('failed');
    expect(record.error).toContain('2');
    expect(record.logs.at(-1)?.level).toBe('error');
  });

  it('cancel останавливает задачу и снимает таймер', () => {
    const { id } = store.create(SPEC);
    const handle = startJobRunner(store, id);
    vi.advanceTimersByTime(100);

    handle.cancel();

    const record = store.require(id);
    expect(record.status).toBe('cancelled');
    expect(record.progress).toBe(25);
    expect(vi.getTimerCount()).toBe(0);
    expect(handle.isRunning).toBe(false);
  });

  it('повторный cancel — no-op', () => {
    const { id } = store.create(SPEC);
    const handle = startJobRunner(store, id);

    handle.cancel();
    const versionAfterCancel = store.require(id).version;
    handle.cancel();

    expect(store.require(id).version).toBe(versionAfterCancel);
  });

  it('cancel после завершения не ломает состояние', () => {
    const { id } = store.create(SPEC);
    const handle = startJobRunner(store, id);
    vi.advanceTimersByTime(400);

    expect(() => handle.cancel()).not.toThrow();
    expect(store.require(id).status).toBe('done');
  });
});
