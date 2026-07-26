import { z } from 'zod';

/**
 * Контракт API как схемы, а не как голые типы: ответы приходят из сети, и
 * доверять им на слово нельзя. Типы выводим из схем — расхождение контракта и
 * типов становится невозможным по построению.
 */

export const jobStatusSchema = z.enum(['queued', 'running', 'done', 'failed', 'cancelled']);
export const logLevelSchema = z.enum(['info', 'warn', 'error']);

export const logEntrySchema = z.object({
  seq: z.number().int().nonnegative(),
  ts: z.number(),
  level: logLevelSchema,
  message: z.string(),
});

export const jobSnapshotSchema = z.object({
  id: z.string(),
  name: z.string(),
  status: jobStatusSchema,
  progress: z.number(),
  step: z.number().int(),
  totalSteps: z.number().int(),
  logs: z.array(logEntrySchema),
  result: z.string().nullable(),
  error: z.string().nullable(),
  createdAt: z.number(),
  finishedAt: z.number().nullable(),
  cursor: z.number().int().nonnegative(),
  lastEventTs: z.number(),
  serverTs: z.number(),
});

const eventBase = {
  seq: z.number().int().positive(),
  ts: z.number(),
};

export const jobEventSchema = z.discriminatedUnion('type', [
  z.object({
    ...eventBase,
    type: z.literal('progress'),
    payload: z.object({
      progress: z.number(),
      step: z.number().int(),
      totalSteps: z.number().int(),
    }),
  }),
  z.object({
    ...eventBase,
    type: z.literal('log'),
    payload: z.object({ level: logLevelSchema, message: z.string() }),
  }),
  z.object({
    ...eventBase,
    type: z.literal('done'),
    payload: z.object({
      status: z.enum(['done', 'failed', 'cancelled']),
      result: z.string().nullable(),
      error: z.string().nullable(),
    }),
  }),
]);

export const updatesResponseSchema = z.object({
  snapshot: jobSnapshotSchema.nullable(),
  events: z.array(jobEventSchema),
  cursor: z.number().int().nonnegative(),
  serverTs: z.number(),
  timedOut: z.boolean(),
});

export const jobSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  status: jobStatusSchema,
  progress: z.number(),
  createdAt: z.number(),
});

export const jobListSchema = z.array(jobSummarySchema);

export type JobStatus = z.infer<typeof jobStatusSchema>;
export type LogLevel = z.infer<typeof logLevelSchema>;
export type ILogEntry = z.infer<typeof logEntrySchema>;
export type IJobSnapshot = z.infer<typeof jobSnapshotSchema>;
export type IJobEvent = z.infer<typeof jobEventSchema>;
export type JobEventType = IJobEvent['type'];
export type IUpdatesResponse = z.infer<typeof updatesResponseSchema>;
export type IJobSummary = z.infer<typeof jobSummarySchema>;

export const TERMINAL_STATUSES: readonly JobStatus[] = ['done', 'failed', 'cancelled'];

export function isTerminalStatus(status: JobStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}
