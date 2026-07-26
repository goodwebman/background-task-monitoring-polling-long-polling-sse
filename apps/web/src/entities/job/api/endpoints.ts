import { requestJson, type IJsonResponse } from '@/shared/api';
import {
  jobListSchema,
  jobSnapshotSchema,
  updatesResponseSchema,
  type IJobSnapshot,
  type IJobSummary,
  type IUpdatesResponse,
} from './schemas';

export const API_BASE = '/api/jobs';

export interface ICreateJobPayload {
  readonly name?: string;
  readonly totalSteps?: number;
  readonly tickMs?: number;
  readonly logEvery?: number;
  readonly failAtStep?: number | null;
}

export function createJob(
  payload: ICreateJobPayload,
  signal?: AbortSignal,
): Promise<IJsonResponse<IJobSnapshot>> {
  return requestJson({
    url: API_BASE,
    method: 'POST',
    body: payload,
    schema: jobSnapshotSchema,
    ...(signal ? { signal } : {}),
  });
}

export function cancelJob(id: string, signal?: AbortSignal): Promise<IJsonResponse<IJobSnapshot>> {
  return requestJson({
    url: `${API_BASE}/${id}/cancel`,
    method: 'POST',
    schema: jobSnapshotSchema,
    ...(signal ? { signal } : {}),
  });
}

export function fetchJobList(signal?: AbortSignal): Promise<IJsonResponse<IJobSummary[]>> {
  return requestJson({
    url: API_BASE,
    schema: jobListSchema,
    ...(signal ? { signal } : {}),
  });
}

/** Polling-эндпоинт: с `ifNoneMatch` сервер ответит 304, если версия не менялась. */
export function fetchJobSnapshot(
  id: string,
  options: { ifNoneMatch?: string | null; signal?: AbortSignal } = {},
): Promise<IJsonResponse<IJobSnapshot>> {
  return requestJson({
    url: `${API_BASE}/${id}`,
    schema: jobSnapshotSchema,
    ...(options.ifNoneMatch ? { ifNoneMatch: options.ifNoneMatch } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });
}

/** Long polling: запрос висит до события или до таймаута сервера. */
export function fetchJobUpdates(
  id: string,
  since: number,
  signal?: AbortSignal,
): Promise<IJsonResponse<IUpdatesResponse>> {
  return requestJson({
    url: `${API_BASE}/${id}/updates?since=${since}`,
    schema: updatesResponseSchema,
    ...(signal ? { signal } : {}),
  });
}

/** URL SSE-потока. Курсор в query — запасной путь: заголовок Last-Event-ID
 * EventSource проставляет только при собственном автореконнекте. */
export function buildStreamUrl(id: string, lastEventId: number | null): string {
  const base = `${API_BASE}/${id}/stream`;
  return lastEventId && lastEventId > 0 ? `${base}?lastEventId=${lastEventId}` : base;
}
