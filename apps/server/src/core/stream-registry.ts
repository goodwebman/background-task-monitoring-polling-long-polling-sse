import type { ServerResponse } from 'node:http';

/**
 * Реестр открытых SSE-соединений.
 *
 * Нужен для отладочного «обрыва связи»: чтобы посмотреть, как транспорт
 * переподключается и доигрывает пропущенное, соединение надо разорвать, **не**
 * убивая сервер. Убитый сервер уносит с собой состояние задач в памяти, и вместо
 * реконнекта с `Last-Event-ID` получится 404 на несуществующую задачу.
 */
export class StreamRegistry {
  readonly #streams = new Set<ServerResponse>();

  add(stream: ServerResponse): () => void {
    this.#streams.add(stream);
    return () => this.#streams.delete(stream);
  }

  get size(): number {
    return this.#streams.size;
  }

  /** Рвёт соединения жёстко (`destroy`), как это делает упавший прокси. */
  dropAll(): number {
    const dropped = this.#streams.size;
    for (const stream of [...this.#streams]) {
      this.#streams.delete(stream);
      stream.destroy();
    }
    return dropped;
  }
}
