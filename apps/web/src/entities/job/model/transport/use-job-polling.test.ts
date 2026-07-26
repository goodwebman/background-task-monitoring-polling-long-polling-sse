import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fakeResponse, makeSnapshot, stubFetch, type FetchMock } from './test-utils';
import { useJobPolling } from './use-job-polling';

function headerOf(mock: FetchMock, name: string): string | undefined {
  const init = mock.mock.calls.at(-1)?.[1];
  const headers = init?.headers as Record<string, string> | undefined;
  return headers?.[name];
}

describe('useJobPolling', () => {
  let fetchMock: FetchMock;

  beforeEach(() => {
    fetchMock = stubFetch();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('делает первый запрос сразу и раскладывает снимок в состояние', async () => {
    fetchMock.mockResolvedValue(fakeResponse({ body: makeSnapshot(), etag: 'W/"job-1-1"' }));

    const { result } = renderHook(() => useJobPolling('job-1'));

    await waitFor(() => expect(result.current.job).not.toBeNull());
    expect(result.current.job).toMatchObject({ id: 'job-1', progress: 10, cursor: 1 });
    expect(result.current.stats.requests).toBe(1);
  });

  it('во втором запросе отправляет If-None-Match с полученным ETag', async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValue(fakeResponse({ body: makeSnapshot(), etag: 'W/"job-1-1"' }));

    renderHook(() => useJobPolling('job-1', { intervalMs: 1_000 }));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(headerOf(fetchMock, 'If-None-Match')).toBeUndefined();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(headerOf(fetchMock, 'If-None-Match')).toBe('W/"job-1-1"');
  });

  it('304 считается отдельно и не меняет состояние', async () => {
    vi.useFakeTimers();
    fetchMock
      .mockResolvedValueOnce(fakeResponse({ body: makeSnapshot(), etag: 'W/"job-1-1"' }))
      .mockResolvedValue(fakeResponse({ status: 304, etag: 'W/"job-1-1"' }));

    const { result } = renderHook(() => useJobPolling('job-1', { intervalMs: 1_000 }));
    await vi.waitFor(() => expect(result.current.job).not.toBeNull());
    const stateAfterFirst = result.current.job;

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });

    expect(result.current.job).toBe(stateAfterFirst);
    expect(result.current.stats.requests).toBe(3);
    expect(result.current.stats.notModified).toBe(2);
    expect(result.current.stats.bodyBytes).toBeGreaterThan(0);
  });

  it('считает пропущенными события между опросами', async () => {
    vi.useFakeTimers();
    fetchMock
      .mockResolvedValueOnce(fakeResponse({ body: makeSnapshot({ cursor: 1 }) }))
      .mockResolvedValue(fakeResponse({ body: makeSnapshot({ cursor: 8, progress: 80 }) }));

    const { result } = renderHook(() => useJobPolling('job-1', { intervalMs: 1_000 }));
    await vi.waitFor(() => expect(result.current.job).not.toBeNull());

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });

    expect(result.current.job?.progress).toBe(80);
    expect(result.current.stats.skippedEvents).toBe(6);
  });

  it('останавливается на терминальном статусе', async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValue(
      fakeResponse({ body: makeSnapshot({ status: 'done', progress: 100, cursor: 5 }) }),
    );

    const { result } = renderHook(() => useJobPolling('job-1', { intervalMs: 1_000 }));
    await vi.waitFor(() => expect(result.current.job?.status).toBe('done'));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.connection).toBe('idle');
  });

  it('на ошибке считает её, показывает текст и уходит в backoff', async () => {
    vi.useFakeTimers();
    fetchMock.mockRejectedValue(new Error('сеть недоступна'));

    const { result } = renderHook(() => useJobPolling('job-1', { intervalMs: 1_000 }));

    await vi.waitFor(() => expect(result.current.stats.errors).toBe(1));
    expect(result.current.connection).toBe('reconnecting');
    expect(result.current.error).toBe('сеть недоступна');

    // Интервал опроса прошёл, а повтора нет: backoff начинается с секунды и растёт.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('после восстановления связи возвращается к обычному интервалу', async () => {
    vi.useFakeTimers();
    fetchMock
      .mockRejectedValueOnce(new Error('сеть недоступна'))
      .mockResolvedValue(fakeResponse({ body: makeSnapshot() }));

    const { result } = renderHook(() => useJobPolling('job-1', { intervalMs: 1_000 }));
    await vi.waitFor(() => expect(result.current.stats.errors).toBe(1));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });

    expect(result.current.job).not.toBeNull();
    expect(result.current.connection).toBe('waiting');
  });

  it('размонтирование останавливает опрос', async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValue(fakeResponse({ body: makeSnapshot() }));

    const { unmount } = renderHook(() => useJobPolling('job-1', { intervalMs: 1_000 }));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('без jobId не делает запросов', () => {
    renderHook(() => useJobPolling(null));

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('с enabled: false не делает запросов', () => {
    renderHook(() => useJobPolling('job-1', { enabled: false }));

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('меряет задержку доставки состояния', async () => {
    const now = Date.now();
    fetchMock.mockResolvedValue(
      fakeResponse({ body: makeSnapshot({ serverTs: now, lastEventTs: now - 400 }) }),
    );

    const { result } = renderHook(() => useJobPolling('job-1'));

    await waitFor(() => expect(result.current.stats.latency.samples).toBe(1));
    expect(result.current.stats.latency.last).toBeGreaterThanOrEqual(300);
  });
});
