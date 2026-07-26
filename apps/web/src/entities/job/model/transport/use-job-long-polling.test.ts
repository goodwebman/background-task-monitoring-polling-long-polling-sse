import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  doneEvent,
  fakeResponse,
  makeSnapshot,
  makeUpdates,
  progressEvent,
  stubFetch,
  type FetchMock,
} from './test-utils';
import { useJobLongPolling } from './use-job-long-polling';

function urlOf(mock: FetchMock, callIndex: number): string {
  return String(mock.mock.calls[callIndex]?.[0] ?? '');
}

describe('useJobLongPolling', () => {
  let fetchMock: FetchMock;

  beforeEach(() => {
    fetchMock = stubFetch();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('стартует со снимка, а не с доигрывания всего журнала', async () => {
    fetchMock
      .mockResolvedValueOnce(fakeResponse({ body: makeSnapshot({ cursor: 3 }) }))
      .mockImplementation(() => new Promise(() => undefined));

    const { result } = renderHook(() => useJobLongPolling('job-1'));

    await waitFor(() => expect(result.current.job).not.toBeNull());
    expect(urlOf(fetchMock, 0)).toBe('/api/jobs/job-1');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(urlOf(fetchMock, 1)).toBe('/api/jobs/job-1/updates?since=3');
  });

  it('применяет события поштучно и без пропусков', async () => {
    fetchMock
      .mockResolvedValueOnce(fakeResponse({ body: makeSnapshot({ cursor: 1 }) }))
      .mockResolvedValueOnce(
        fakeResponse({
          body: makeUpdates({ events: [progressEvent(2, 20), progressEvent(3, 30)], cursor: 3 }),
        }),
      )
      .mockImplementation(() => new Promise(() => undefined));

    const { result } = renderHook(() => useJobLongPolling('job-1'));

    await waitFor(() => expect(result.current.job?.progress).toBe(30));
    expect(result.current.stats.skippedEvents).toBe(0);
    expect(result.current.stats.events).toBe(3);
  });

  it('следующий запрос уходит с новым курсором', async () => {
    fetchMock
      .mockResolvedValueOnce(fakeResponse({ body: makeSnapshot({ cursor: 1 }) }))
      .mockResolvedValueOnce(
        fakeResponse({ body: makeUpdates({ events: [progressEvent(2, 20)], cursor: 2 }) }),
      )
      .mockImplementation(() => new Promise(() => undefined));

    renderHook(() => useJobLongPolling('job-1'));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    expect(urlOf(fetchMock, 2)).toBe('/api/jobs/job-1/updates?since=2');
  });

  it('пустой ответ по таймауту не меняет состояние, но стоит запроса', async () => {
    fetchMock
      .mockResolvedValueOnce(fakeResponse({ body: makeSnapshot({ cursor: 1 }) }))
      .mockResolvedValueOnce(fakeResponse({ body: makeUpdates({ timedOut: true, cursor: 1 }) }))
      .mockImplementation(() => new Promise(() => undefined));

    const { result } = renderHook(() => useJobLongPolling('job-1'));

    // Третий запрос уже отправлен и висит на сервере — он считается сразу.
    await waitFor(() => expect(result.current.stats.requests).toBe(3));
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(result.current.job?.progress).toBe(10);
    expect(result.current.stats.events).toBe(1);
  });

  it('догоняет снимком, если сервер сообщил о недостижимом курсоре', async () => {
    fetchMock
      .mockResolvedValueOnce(fakeResponse({ body: makeSnapshot({ cursor: 1 }) }))
      .mockResolvedValueOnce(
        fakeResponse({
          body: makeUpdates({
            snapshot: makeSnapshot({ cursor: 40, progress: 90 }),
            cursor: 40,
          }),
        }),
      )
      .mockImplementation(() => new Promise(() => undefined));

    const { result } = renderHook(() => useJobLongPolling('job-1'));

    await waitFor(() => expect(result.current.job?.progress).toBe(90));
    expect(result.current.stats.skippedEvents).toBe(38);
  });

  it('останавливает цикл на терминальном событии', async () => {
    fetchMock
      .mockResolvedValueOnce(fakeResponse({ body: makeSnapshot({ cursor: 1 }) }))
      .mockResolvedValueOnce(
        fakeResponse({ body: makeUpdates({ events: [doneEvent(2)], cursor: 2 }) }),
      )
      .mockImplementation(() => new Promise(() => undefined));

    const { result } = renderHook(() => useJobLongPolling('job-1'));

    await waitFor(() => expect(result.current.job?.status).toBe('done'));
    await waitFor(() => expect(result.current.connection).toBe('idle'));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('не опрашивает уже завершённую задачу', async () => {
    fetchMock.mockResolvedValue(
      fakeResponse({ body: makeSnapshot({ status: 'done', cursor: 9 }) }),
    );

    const { result } = renderHook(() => useJobLongPolling('job-1'));

    await waitFor(() => expect(result.current.connection).toBe('idle'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('на обрыве считает реконнект и выдерживает паузу backoff', async () => {
    vi.useFakeTimers();
    fetchMock
      .mockResolvedValueOnce(fakeResponse({ body: makeSnapshot({ cursor: 1 }) }))
      .mockRejectedValue(new Error('соединение сброшено'));

    const { result } = renderHook(() => useJobLongPolling('job-1'));

    await vi.waitFor(() => expect(result.current.stats.reconnects).toBe(1));
    expect(result.current.connection).toBe('reconnecting');
    expect(result.current.error).toBe('соединение сброшено');

    const callsBeforePause = fetchMock.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(fetchMock.mock.calls.length).toBe(callsBeforePause);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500);
    });
    expect(fetchMock.mock.calls.length).toBeGreaterThan(callsBeforePause);
  });

  it('размонтирование прерывает висящий запрос и цикл', async () => {
    fetchMock
      .mockResolvedValueOnce(fakeResponse({ body: makeSnapshot({ cursor: 1 }) }))
      .mockImplementation(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              const error = new Error('Aborted');
              error.name = 'AbortError';
              reject(error);
            });
          }),
      );

    const { unmount } = renderHook(() => useJobLongPolling('job-1'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    unmount();

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('с enabled: false не делает запросов', () => {
    renderHook(() => useJobLongPolling('job-1', { enabled: false }));

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('меряет задержку по времени события, а не ответа', async () => {
    const now = Date.now();
    fetchMock
      .mockResolvedValueOnce(fakeResponse({ body: makeSnapshot({ cursor: 1, serverTs: now }) }))
      .mockResolvedValueOnce(
        fakeResponse({
          body: makeUpdates({
            events: [{ ...progressEvent(2, 20), ts: now - 150 }],
            cursor: 2,
            serverTs: now,
          }),
        }),
      )
      .mockImplementation(() => new Promise(() => undefined));

    const { result } = renderHook(() => useJobLongPolling('job-1'));

    await waitFor(() => expect(result.current.stats.latency.samples).toBe(1));
    expect(result.current.stats.latency.last).toBeGreaterThanOrEqual(100);
  });
});
