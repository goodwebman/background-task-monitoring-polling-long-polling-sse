import { getSql } from './client.js';
import type { IJobRow } from '../core/types.js';

/**
 * Сколько задача живёт в БД. Демо-стенд, а не архив: строки без TTL за месяц
 * забьют бесплатный тариф мусором, а смотреть на них всё равно некому.
 */
export const JOB_TTL_MS = 24 * 60 * 60 * 1000;

/** Потолок выдачи списка — без него `GET /api/jobs` растёт вместе с таблицей. */
export const JOB_LIST_LIMIT = 50;

export interface IJobsRepo {
  create(row: IJobRow): Promise<void>;
  get(id: string): Promise<IJobRow | null>;
  list(limit?: number): Promise<IJobRow[]>;
  /**
   * Помечает задачу отменённой. Повторный вызов ничего не меняет: `cancelledAt`
   * пишется только если он ещё пуст, иначе отмена «сдвигала» бы момент финала.
   * Возвращает актуальную строку или null, если задачи нет.
   */
  cancel(id: string, at: number): Promise<IJobRow | null>;
}

/** `bigint` из Postgres приезжает строкой — драйвер не рискует точностью Number. */
function toEpochMs(value: unknown): number {
  return typeof value === 'number' ? value : Number(value);
}

function toNullableEpochMs(value: unknown): number | null {
  return value === null || value === undefined ? null : toEpochMs(value);
}

function mapRow(raw: Record<string, unknown>): IJobRow {
  return {
    id: String(raw['id']),
    spec: {
      name: String(raw['name']),
      totalSteps: Number(raw['total_steps']),
      tickMs: Number(raw['tick_ms']),
      logEvery: Number(raw['log_every']),
      failAtStep: raw['fail_at_step'] === null ? null : Number(raw['fail_at_step']),
    },
    createdAt: toEpochMs(raw['created_at']),
    cancelledAt: toNullableEpochMs(raw['cancelled_at']),
  };
}

export function createNeonJobsRepo(): IJobsRepo {
  async function get(id: string): Promise<IJobRow | null> {
    const sql = getSql();
    const rows = await sql`select * from jobs where id = ${id}`;
    const raw = rows[0];
    return raw ? mapRow(raw) : null;
  }

  return {
    get,

    async create(row: IJobRow): Promise<void> {
      const sql = getSql();
      // Уборка TTL приклеена к вставке через CTE: у HTTP-драйвера каждый вызов —
      // отдельный round-trip, и отдельный DELETE удвоил бы латентность создания.
      await sql`
        with pruned as (
          delete from jobs where created_at < ${row.createdAt - JOB_TTL_MS} returning 1
        )
        insert into jobs (
          id, name, total_steps, tick_ms, log_every, fail_at_step, created_at, cancelled_at
        ) values (
          ${row.id}, ${row.spec.name}, ${row.spec.totalSteps}, ${row.spec.tickMs},
          ${row.spec.logEvery}, ${row.spec.failAtStep}, ${row.createdAt}, ${row.cancelledAt}
        )
      `;
    },

    async list(limit: number = JOB_LIST_LIMIT): Promise<IJobRow[]> {
      const sql = getSql();
      const rows = await sql`
        select * from jobs order by created_seq desc limit ${limit}
      `;
      return rows.map(mapRow);
    },

    async cancel(id: string, at: number): Promise<IJobRow | null> {
      const sql = getSql();
      const rows = await sql`
        update jobs set cancelled_at = ${at}
        where id = ${id} and cancelled_at is null
        returning *
      `;
      const raw = rows[0];
      // Пустой результат — либо задачи нет, либо она уже отменена. Различаем чтением.
      return raw ? mapRow(raw) : get(id);
    },
  };
}

/**
 * Ин-мемори реализация того же контракта — для юнит-тестов хендлеров.
 *
 * Обратите внимание, насколько она тривиальна: в БД лежит неизменная строка, а не
 * состояние задачи. Всё, что раньше было `JobStore` с журналом и подписками,
 * выродилось в `Map`.
 */
export function createMemoryJobsRepo(): IJobsRepo {
  const rows = new Map<string, IJobRow>();

  return {
    create(row: IJobRow): Promise<void> {
      rows.set(row.id, row);
      return Promise.resolve();
    },
    get(id: string): Promise<IJobRow | null> {
      return Promise.resolve(rows.get(id) ?? null);
    },
    list(limit: number = JOB_LIST_LIMIT): Promise<IJobRow[]> {
      // Порядок вставки в Map стабилен — это ин-мемори эквивалент `created_seq`.
      return Promise.resolve([...rows.values()].reverse().slice(0, limit));
    },
    cancel(id: string, at: number): Promise<IJobRow | null> {
      const row = rows.get(id);
      if (!row) return Promise.resolve(null);
      if (row.cancelledAt === null) rows.set(id, { ...row, cancelledAt: at });
      return Promise.resolve(rows.get(id) ?? null);
    },
  };
}
