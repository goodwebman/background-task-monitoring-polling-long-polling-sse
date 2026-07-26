import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createLinkedTimeoutSignal } from './linked-timeout-signal';

describe('createLinkedTimeoutSignal', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('срабатывает по таймауту', () => {
    const parent = new AbortController();
    const { signal } = createLinkedTimeoutSignal(parent.signal, 1_000);

    expect(signal.aborted).toBe(false);
    vi.advanceTimersByTime(1_000);

    expect(signal.aborted).toBe(true);
    expect((signal.reason as Error).message).toContain('1000');
  });

  it('срабатывает по родительскому abort', () => {
    const parent = new AbortController();
    const { signal } = createLinkedTimeoutSignal(parent.signal, 10_000);

    parent.abort(new Error('размонтировали'));

    expect(signal.aborted).toBe(true);
    expect((signal.reason as Error).message).toBe('размонтировали');
  });

  it('на уже прерванном родителе прерывается сразу', () => {
    const parent = new AbortController();
    parent.abort();

    const { signal } = createLinkedTimeoutSignal(parent.signal, 10_000);

    expect(signal.aborted).toBe(true);
  });

  it('cancel снимает таймер — успешный запрос не оставляет висящих таймаутов', () => {
    const parent = new AbortController();
    const { signal, cancel } = createLinkedTimeoutSignal(parent.signal, 1_000);

    cancel();
    vi.advanceTimersByTime(5_000);

    expect(signal.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancel снимает подписку на родителя', () => {
    const parent = new AbortController();
    const { signal, cancel } = createLinkedTimeoutSignal(parent.signal, 1_000);

    cancel();
    parent.abort();

    expect(signal.aborted).toBe(false);
  });
});
