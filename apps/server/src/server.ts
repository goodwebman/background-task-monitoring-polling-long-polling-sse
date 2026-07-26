import { buildApp } from './app.js';

const PORT = Number(process.env['PORT'] ?? 3001);
const HOST = process.env['HOST'] ?? '127.0.0.1';

const { app } = buildApp({ fastify: { logger: { level: 'info' } } });

async function main(): Promise<void> {
  await app.listen({ port: PORT, host: HOST });
  app.log.info(`API готов: http://${HOST}:${PORT}/api/jobs`);
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void app.close().then(() => process.exit(0));
  });
}

main().catch((error: unknown) => {
  app.log.error(error);
  process.exit(1);
});
