import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { doneEvent, fakeResponse, makeSnapshot, makeUpdates, stubFetch, type FetchMock } from './test-utils';
import { useJobLongPolling } from './use-job-long-polling';
import { useJobPolling } from './use-job-polling';

/**
 * Контракт `onSettled` — общий для всех транспортов, поэтому и тест общий.
 *
 * Он нужен ради одной вещи в UI: пока задача идёт, форма запуска заблокирована.
 * Разблокировать её по «состояние стало терминальным» через эффект было бы
 * лишним рендером и кадром рассинхрона — вместо этого транспорт сообщает о
 * переходе один раз, в момент применения события.
 */
describe('onSettled', () => {
  let fetchMock: FetchMock;

  beforeEach(() => {
    fetchMock = stubFetch();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('не вызывается, пока задача выполняется', async () => {
    const onSettled = vi.fn();
    fetchMock.mockResolvedValue(fakeResponse({ body: makeSnapshot({ status: 'running' }) }));

    const { result } = renderHook(() => useJobPolling('job-1', { onSettled }));

    await waitFor(() => expect(result.current.job).not.toBeNull());
    expect(onSettled).not.toHaveBeenCalled();
  });

  it('срабатывает на терминальном снимке в polling', async () => {
    const onSettled = vi.fn();
    fetchMock.mockResolvedValue(
      fakeResponse({ body: makeSnapshot({ status: 'done', progress: 100, finishedAt: 2_000 }) }),
    );

    renderHook(() => useJobPolling('job-1', { onSettled }));

    await waitFor(() => expect(onSettled).toHaveBeenCalledWith('done'));
  });

  it('срабатывает на отменённой задаче', async () => {
    const onSettled = vi.fn();
    fetchMock.mockResolvedValue(
      fakeResponse({ body: makeSnapshot({ status: 'cancelled', finishedAt: 2_000 }) }),
    );

    renderHook(() => useJobPolling('job-1', { onSettled }));

    await waitFor(() => expect(onSettled).toHaveBeenCalledWith('cancelled'));
  });

  it('срабатывает на событии done в long polling и ровно один раз', async () => {
    const onSettled = vi.fn();
    fetchMock
      .mockResolvedValueOnce(fakeResponse({ body: makeSnapshot({ status: 'running' }) }))
      .mockResolvedValue(
        fakeResponse({ body: makeUpdates({ events: [doneEvent(2)], cursor: 2 }) }),
      );

    renderHook(() => useJobLongPolling('job-1', { onSettled }));

    await waitFor(() => expect(onSettled).toHaveBeenCalledWith('done'));
    // Транспорт мог бы доставить терминальное состояние повторно — подписчик
    // обязан узнать о переходе один раз, иначе форма будет мигать.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(onSettled).toHaveBeenCalledTimes(1);
  });

  it('отсутствие колбэка не ломает транспорт', async () => {
    fetchMock.mockResolvedValue(fakeResponse({ body: makeSnapshot({ status: 'done' }) }));

    const { result } = renderHook(() => useJobPolling('job-1'));

    await waitFor(() => expect(result.current.job?.status).toBe('done'));
  });
});
