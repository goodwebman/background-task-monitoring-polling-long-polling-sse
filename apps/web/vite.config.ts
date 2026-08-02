import { fileURLToPath } from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

/**
 * Порт диктует `vercel dev`: он поднимает этот сервер как `devCommand` и
 * подставляет свободный порт в `PORT`, а сам садится на 3000 и раздаёт оттуда и
 * статику, и функции из `/api`. Прокси на API поэтому не нужен — фронт и функции
 * и так в одном origin, как в проде.
 */
const PORT = Number(process.env['PORT'] ?? 5173);

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: PORT,
    strictPort: true,
    // Явный IPv4: дефолтный `localhost` на Windows слушает только ::1, и часть
    // инструментов (curl, health-чеки) в него не попадает.
    host: '127.0.0.1',
  },
  test: {
    environment: 'jsdom',
    globals: false,
    setupFiles: ['./vitest.setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    coverage: {
      provider: 'v8',
      include: [
        'src/shared/transport/**/*.ts',
        'src/shared/api/**/*.ts',
        'src/shared/lib/**/*.ts',
        'src/entities/**/model/**/*.ts',
      ],
      reporter: ['text', 'html'],
    },
  },
});
