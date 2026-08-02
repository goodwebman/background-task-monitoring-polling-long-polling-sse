/** `POST /api/jobs/:id/cancel` — единственная мутация строки задачи. */
import { createNeonJobsRepo } from '../../../apps/server/src/db/jobs-repo.js';
import { handleCancelJob } from '../../../apps/server/src/http/handlers.js';

export const config = { maxDuration: 15 };

const repo = createNeonJobsRepo();

export function POST(request: Request): Promise<Response> {
  return handleCancelJob(request, repo);
}
