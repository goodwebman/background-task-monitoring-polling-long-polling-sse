/**
 * `GET /api/jobs/:id/updates?since=N` — long polling.
 *
 * `maxDuration` с запасом над `LONG_POLL_TIMEOUT_MS` (25 с): функция обязана
 * успеть сама отдать честный пустой ответ, а не быть убитой платформой на
 * полуслове. Отмена включена в `vercel.json` — без неё инстанс продолжал бы
 * досиживать таймаут по ушедшему клиенту.
 */
import { createNeonJobsRepo } from '../../../apps/server/src/db/jobs-repo.js';
import { handleJobUpdates } from '../../../apps/server/src/http/handlers.js';

export const config = { maxDuration: 40 };

const repo = createNeonJobsRepo();

export function GET(request: Request): Promise<Response> {
  return handleJobUpdates(request, repo);
}
