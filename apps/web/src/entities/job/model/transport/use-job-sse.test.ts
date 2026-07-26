import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { doneEvent, FakeEventSource, makeSnapshot, progressEvent } from './test-utils';
import { useJobSse } from './use-job-sse';

describe('useJobSse', () => {
  beforeEach(() => {
    FakeEventSource.reset();
    vi.stubGlobal('EventSource', FakeEventSource);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('открывает ровно одно соединение на задачу', () => {
    renderHook(() => useJobSse('job-1'));

    expect(FakeEventSource.instances).toHaveLength(1);
    expect(FakeEventSource.last.url).toBe('/api/jobs/job-1/stream');
  });

  it('весь поток стоит одного запроса', async () => {
    const { result } = renderHook(() => useJobSse('job-1'));

    act(() => {
      FakeEventSource.last.emitOpen();
      FakeEventSource.last.emitMessage('snapshot', makeSnapshot({ cursor: 1 }), '1');
      FakeEventSource.last.emitMessage('progress', progressEvent(2, 20), '2');
      FakeEventSource.last.emitMessage('progress', progressEvent(3, 30), '3');
    });

    await waitFor(() => expect(result.current.job?.progress).toBe(30));
    expect(result.current.stats.requests).toBe(1);
    expect(result.current.stats.events).toBe(3);
    expect(result.current.stats.skippedEvents).toBe(0);
  });

  it('после open соединение считается живым', async () => {
    const { result } = renderHook(() => useJobSse('job-1'));
    expect(result.current.connection).toBe('connecting');

    act(() => FakeEventSource.last.emitOpen());

    await waitFor(() => expect(result.current.connection).toBe('live'));
  });

  it('раскладывает снимок в состояние', async () => {
    const { result } = renderHook(() => useJobSse('job-1'));

    act(() => {
      FakeEventSource.last.emitMessage('snapshot', makeSnapshot({ cursor: 4, progress: 40 }), '4');
    });

    await waitFor(() => expect(result.current.job).toMatchObject({ progress: 40, cursor: 4 }));
  });

  it('байты помечены оценочными: EventSource не отдаёт размер с провода', async () => {
    const { result } = renderHook(() => useJobSse('job-1'));

    act(() => FakeEventSource.last.emitMessage('snapshot', makeSnapshot(), '1'));

    await waitFor(() => expect(result.current.stats.bodyBytes).toBeGreaterThan(0));
    expect(result.current.stats.bytesAreEstimated).toBe(true);
    expect(result.current.stats.wireBytes).toBeNull();
  });

  it('не дублирует уже применённые события при доигрывании', async () => {
    const { result } = renderHook(() => useJobSse('job-1'));

    act(() => {
      FakeEventSource.last.emitMessage('snapshot', makeSnapshot({ cursor: 2 }), '2');
      FakeEventSource.last.emitMessage('progress', progressEvent(2, 20), '2');
      FakeEventSource.last.emitMessage('progress', progressEvent(3, 30), '3');
    });

    await waitFor(() => expect(result.current.job?.cursor).toBe(3));
    // Снимок (1) + событие 3. Событие 2 отброшено как уже учтённое.
    expect(result.current.stats.events).toBe(2);
  });

  it('видит дыру в нумерации событий', async () => {
    const { result } = renderHook(() => useJobSse('job-1'));

    act(() => {
      FakeEventSource.last.emitMessage('snapshot', makeSnapshot({ cursor: 1 }), '1');
      FakeEventSource.last.emitMessage('progress', progressEvent(6, 60), '6');
    });

    await waitFor(() => expect(result.current.stats.skippedEvents).toBe(4));
  });

  it('закрывает поток после терминального события', async () => {
    const { result } = renderHook(() => useJobSse('job-1'));

    act(() => {
      FakeEventSource.last.emitMessage('snapshot', makeSnapshot({ cursor: 1 }), '1');
      FakeEventSource.last.emitMessage('done', doneEvent(2), '2');
    });

    await waitFor(() => expect(result.current.job?.status).toBe('done'));
    expect(FakeEventSource.last.closed).toBe(true);
    expect(result.current.connection).toBe('idle');
  });

  it('обрыв с автореконнектом считается реконнектом и новым запросом', async () => {
    const { result } = renderHook(() => useJobSse('job-1'));
    act(() => FakeEventSource.last.emitOpen());

    act(() => FakeEventSource.last.emitError(FakeEventSource.CONNECTING));

    await waitFor(() => expect(result.current.connection).toBe('reconnecting'));
    expect(result.current.stats.reconnects).toBe(1);
    expect(result.current.stats.requests).toBe(2);
    expect(result.current.stats.errors).toBe(1);
  });

  it('закрытый поток переводит транспорт в ошибку', async () => {
    const { result } = renderHook(() => useJobSse('job-1'));

    act(() => FakeEventSource.last.emitError(FakeEventSource.CLOSED));

    await waitFor(() => expect(result.current.connection).toBe('error'));
    expect(result.current.stats.reconnects).toBe(0);
  });

  it('битый кадр не роняет хук, а считается ошибкой', async () => {
    const { result } = renderHook(() => useJobSse('job-1'));

    act(() => FakeEventSource.last.emitMessage('snapshot', { мусор: true }, '1'));

    await waitFor(() => expect(result.current.stats.errors).toBe(1));
    expect(result.current.job).toBeNull();
    expect(result.current.error).toBe('Не удалось разобрать снимок состояния');
  });

  it('событие до снимка игнорируется, а не ломает состояние', async () => {
    const { result } = renderHook(() => useJobSse('job-1'));

    act(() => FakeEventSource.last.emitMessage('progress', progressEvent(2, 20), '2'));

    await waitFor(() => expect(result.current.stats.bodyBytes).toBeGreaterThan(0));
    expect(result.current.job).toBeNull();
    expect(result.current.stats.errors).toBe(0);
  });

  it('размонтирование закрывает поток и снимает все обработчики', () => {
    const { unmount } = renderHook(() => useJobSse('job-1'));
    const source = FakeEventSource.last;
    expect(source.listenerCount()).toBeGreaterThan(0);

    unmount();

    expect(source.closed).toBe(true);
    expect(source.listenerCount()).toBe(0);
  });

  it('переподключается сам, если поток замолчал', async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useJobSse('job-1'));
    act(() => {
      FakeEventSource.last.emitOpen();
      FakeEventSource.last.emitMessage('snapshot', makeSnapshot({ cursor: 7 }), '7');
    });
    const firstSource = FakeEventSource.last;

    // Ни события, ни heartbeat: прокси мог не заметить смерть апстрима, и сокет
    // формально открыт — браузер сам ошибку не поднимет.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(13_000);
    });

    expect(firstSource.closed).toBe(true);
    expect(FakeEventSource.instances).toHaveLength(2);
    // Переподключение с курсором: сервер доиграет пропущенное, а не начнёт заново.
    expect(FakeEventSource.last.url).toBe('/api/jobs/job-1/stream?lastEventId=7');
    expect(result.current.stats.reconnects).toBe(1);
    expect(result.current.stats.requests).toBe(2);
    vi.useRealTimers();
  });

  it('heartbeat сбрасывает watchdog и держит соединение живым', async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useJobSse('job-1'));
    act(() => FakeEventSource.last.emitOpen());

    // Пульс каждые 5 секунд — на порог молчания так и не выходим.
    for (let i = 0; i < 4; i += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      act(() => FakeEventSource.last.emitMessage('heartbeat', { serverTs: Date.now() }));
    }

    expect(FakeEventSource.instances).toHaveLength(1);
    expect(result.current.stats.reconnects).toBe(0);
    expect(result.current.connection).toBe('live');
    vi.useRealTimers();
  });

  it('размонтирование снимает watchdog', async () => {
    vi.useFakeTimers();
    const { unmount } = renderHook(() => useJobSse('job-1'));
    act(() => FakeEventSource.last.emitOpen());

    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(FakeEventSource.instances).toHaveLength(1);
    vi.useRealTimers();
  });

  it('с enabled: false соединение не открывается', () => {
    renderHook(() => useJobSse('job-1', { enabled: false }));

    expect(FakeEventSource.instances).toHaveLength(0);
  });

  it('без jobId соединение не открывается', () => {
    renderHook(() => useJobSse(null));

    expect(FakeEventSource.instances).toHaveLength(0);
  });
});
