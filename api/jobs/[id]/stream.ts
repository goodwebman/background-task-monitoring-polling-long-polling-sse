/**
 * `GET /api/jobs/:id/stream` — SSE.
 *
 * `maxDuration` = 120 с при `SSE_MAX_STREAM_MS` = 110 с: десять секунд запаса на
 * то, чтобы поток закрылся сам. Потолок платформы на fluid compute сильно выше
 * (300 с на Hobby), но открытое соединение — это занятый инстанс, и растягивать
 * его до максимума на демо-стенде смысла нет: клиент всё равно переподключится
 * с `Last-Event-ID` без потери событий.
 */
import { createNeonJobsRepo } from '../../../apps/server/src/db/jobs-repo.js';
import { handleJobStream } from '../../../apps/server/src/http/handlers.js';

export const config = { maxDuration: 120 };

const repo = createNeonJobsRepo();

export function GET(request: Request): Promise<Response> {
  return handleJobStream(request, repo);
}
