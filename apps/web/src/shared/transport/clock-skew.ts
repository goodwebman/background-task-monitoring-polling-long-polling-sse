export interface IClockSample {
  /** Момент отправки запроса по часам клиента. */
  readonly startedAt: number;
  /** Момент получения ответа по часам клиента. */
  readonly finishedAt: number;
  /** Время, проставленное сервером внутри ответа. */
  readonly serverTs: number;
}

/**
 * Оценка сдвига часов между клиентом и сервером — по-простому, как NTP.
 *
 * Задержка события считается как «сейчас минус время события на сервере». Если
 * часы разъехались на секунду (а это норма даже на одной машине после сна), метрика
 * покажет секунду задержки там, где её нет. Поэтому вычитаем оценку сдвига.
 *
 * Предположение ровно одно: сервер поставил `serverTs` примерно в середине окна
 * запроса. Чем короче RTT, тем меньше ошибка — поэтому храним не среднее, а сэмпл
 * с наименьшим RTT.
 */
export function estimateSkew({ startedAt, finishedAt, serverTs }: IClockSample): number {
  const midpoint = (startedAt + finishedAt) / 2;
  return serverTs - midpoint;
}

/**
 * Один экземпляр на приложение — сдвиг часов принадлежит паре «этот браузер и
 * этот сервер», а не транспорту. Иначе SSE, который не делает обычных запросов и
 * не может измерить RTT, остался бы без оценки вовсе.
 */
export class ClockSkewEstimator {
  #bestRtt = Number.POSITIVE_INFINITY;
  #skewMs = 0;
  #samples = 0;

  /** Положительный сдвиг — часы сервера впереди клиентских. */
  get skewMs(): number {
    return this.#skewMs;
  }

  get samples(): number {
    return this.#samples;
  }

  add(sample: IClockSample): number {
    const rtt = sample.finishedAt - sample.startedAt;
    this.#samples += 1;

    if (rtt < this.#bestRtt) {
      this.#bestRtt = rtt;
      this.#skewMs = estimateSkew(sample);
    }

    return this.#skewMs;
  }

  /** Переводит серверную метку времени в часы клиента. */
  toClientTime(serverTs: number): number {
    return serverTs - this.#skewMs;
  }

  reset(): void {
    this.#bestRtt = Number.POSITIVE_INFINITY;
    this.#skewMs = 0;
    this.#samples = 0;
  }
}

export const sharedClockSkew = new ClockSkewEstimator();
