export interface ILinkedTimeoutSignal {
  readonly signal: AbortSignal;
  /** Снимает таймер и отписки. Обязателен в `finally`. */
  readonly cancel: () => void;
}

/**
 * Сигнал, который срабатывает либо по родительскому abort, либо по таймауту.
 *
 * Зачем свой, а не `AbortSignal.any([parent, AbortSignal.timeout(ms)])`: таймер
 * из `AbortSignal.timeout` живёт до срабатывания, и на каждый успешный запрос
 * остаётся висеть лишний таймаут. Плюс `any`/`timeout` есть не во всех рантаймах,
 * где гоняются тесты.
 *
 * Таймаут здесь не перестраховка: если между клиентом и сервером есть прокси,
 * смерть апстрима может не дойти до клиента вовсе — запрос будет висеть вечно.
 */
export function createLinkedTimeoutSignal(
  parent: AbortSignal,
  timeoutMs: number,
): ILinkedTimeoutSignal {
  const controller = new AbortController();

  const onParentAbort = (): void => controller.abort(parent.reason);
  if (parent.aborted) {
    controller.abort(parent.reason);
  } else {
    parent.addEventListener('abort', onParentAbort, { once: true });
  }

  const timer = setTimeout(() => {
    controller.abort(new Error(`Ответ не пришёл за ${timeoutMs} мс`));
  }, timeoutMs);

  return {
    signal: controller.signal,
    cancel: () => {
      clearTimeout(timer);
      parent.removeEventListener('abort', onParentAbort);
    },
  };
}
