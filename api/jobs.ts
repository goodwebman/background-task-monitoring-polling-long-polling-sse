/**
 * `GET /api/jobs` — список задач, `POST /api/jobs` — создание.
 *
 * Файл в `/api` — это и есть маршрут: Vercel деплоит каждый файл каталога как
 * отдельную функцию, а имя функции (`GET`, `POST`) задаёт метод. Никакого
 * роутера в рантайме, поэтому и холодный старт — только импорт этого модуля.
 */
import { handleCreateJob, handleListJobs } from '../apps/server/src/http/handlers.js';
import { createNeonJobsRepo } from '../apps/server/src/db/jobs-repo.js';

export const config = { maxDuration: 15 };

const repo = createNeonJobsRepo();

export function GET(): Promise<Response> {
  return handleListJobs(repo);
}

export function POST(request: Request): Promise<Response> {
  return handleCreateJob(request, repo);
}
