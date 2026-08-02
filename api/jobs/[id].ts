/** `GET /api/jobs/:id` — снимок состояния для polling (с ETag / 304). */
import { createNeonJobsRepo } from '../../apps/server/src/db/jobs-repo.js';
import { handleGetJob } from '../../apps/server/src/http/handlers.js';

export const config = { maxDuration: 15 };

const repo = createNeonJobsRepo();

export function GET(request: Request): Promise<Response> {
  return handleGetJob(request, repo);
}
