import { z } from 'zod';

import type { IJobRow, IJobSpec } from './types.js';

export const JOB_DEFAULTS = {
  name: 'Генерация отчёта',
  totalSteps: 40,
  tickMs: 200,
  logEvery: 5,
} as const;

export const JOB_LIMITS = {
  totalSteps: { min: 1, max: 500 },
  tickMs: { min: 50, max: 5000 },
  logEvery: { min: 1, max: 100 },
} as const;

/**
 * Сколько long polling держит запрос.
 *
 * Раньше потолок диктовали прокси и балансеры (типичные 30 с). На Vercel к ним
 * добавился `maxDuration` функции: платформа рвёт выполнение жёстко, и клиент
 * получит не честный пустой ответ, а обрыв. Держим заметно ниже обоих порогов.
 */
export const LONG_POLL_TIMEOUT_MS = 25_000;

/** Тело `POST /api/jobs`. `null` — «создай задачу с дефолтами». */
export const createJobBodySchema = z
  .strictObject({
    name: z.string().trim().max(120).optional(),
    totalSteps: z
      .number()
      .int()
      .min(JOB_LIMITS.totalSteps.min)
      .max(JOB_LIMITS.totalSteps.max)
      .optional(),
    tickMs: z.number().int().min(JOB_LIMITS.tickMs.min).max(JOB_LIMITS.tickMs.max).optional(),
    logEvery: z.number().int().min(JOB_LIMITS.logEvery.min).max(JOB_LIMITS.logEvery.max).optional(),
    failAtStep: z.number().int().min(1).nullable().optional(),
  })
  .nullable();

export type ICreateJobInput = NonNullable<z.infer<typeof createJobBodySchema>>;

/**
 * Спецификация задачи из пользовательского ввода.
 *
 * `failAtStep` подрезаем по `totalSteps` уже после его разбора: схема не знает
 * итогового числа шагов, а шаг падения за пределами прогона означал бы задачу,
 * которая никогда не упадёт — молчаливо не то, что просил пользователь.
 */
export function toJobSpec(input: ICreateJobInput | null): IJobSpec {
  const source = input ?? {};
  const totalSteps = source.totalSteps ?? JOB_DEFAULTS.totalSteps;

  return {
    name: source.name?.trim() || JOB_DEFAULTS.name,
    totalSteps,
    tickMs: source.tickMs ?? JOB_DEFAULTS.tickMs,
    logEvery: source.logEvery ?? JOB_DEFAULTS.logEvery,
    failAtStep:
      source.failAtStep === null || source.failAtStep === undefined
        ? null
        : Math.min(source.failAtStep, totalSteps),
  };
}

export function newJobRow(spec: IJobSpec, now: number = Date.now()): IJobRow {
  return { id: crypto.randomUUID(), spec, createdAt: now, cancelledAt: null };
}
