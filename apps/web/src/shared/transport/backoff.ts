export interface IBackoffOptions {
  readonly baseMs: number;
  readonly maxMs: number;
  readonly factor: number;
  /** Доля разброса: 0.25 → задержка гуляет в пределах ±25%. */
  readonly jitterRatio: number;
}

export const DEFAULT_BACKOFF: IBackoffOptions = {
  baseMs: 1_000,
  maxMs: 15_000,
  factor: 2,
  jitterRatio: 0.25,
};

/**
 * Экспоненциальная задержка с разбросом.
 *
 * Разброс не украшение: без него все вкладки, отвалившиеся в один момент, вернутся
 * ровно одновременно и добьют сервер, который только встал. EventSource делает это
 * за нас, а самописному long polling backoff приходится писать руками.
 */
export function computeBackoffDelay(
  attempt: number,
  options: IBackoffOptions = DEFAULT_BACKOFF,
  random: () => number = Math.random,
): number {
  const { baseMs, maxMs, factor, jitterRatio } = options;
  const exponential = Math.min(maxMs, baseMs * factor ** Math.max(0, attempt));
  const spread = exponential * jitterRatio;
  const jittered = exponential - spread + random() * spread * 2;

  return Math.round(Math.min(maxMs, Math.max(0, jittered)));
}

/** Счётчик попыток рядом с формулой — чтобы хук не тащил это состояние в себе. */
export class Backoff {
  #attempt = 0;

  constructor(
    private readonly options: IBackoffOptions = DEFAULT_BACKOFF,
    private readonly random: () => number = Math.random,
  ) {}

  get attempt(): number {
    return this.#attempt;
  }

  next(): number {
    const delay = computeBackoffDelay(this.#attempt, this.options, this.random);
    this.#attempt += 1;
    return delay;
  }

  reset(): void {
    this.#attempt = 0;
  }
}
