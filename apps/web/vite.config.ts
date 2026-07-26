import { fileURLToPath } from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const API_ORIGIN = process.env['API_ORIGIN'] ?? 'http://127.0.0.1:3001';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    // Явный IPv4: дефолтный `localhost` на Windows слушает только ::1, и часть
    // инструментов (curl, health-чеки) в него не попадает.
    host: '127.0.0.1',
    // Прокси на API держит фронт и бэкенд в одном origin: без него не было бы
    // ни cookie, ни честного `transferSize` в Performance API (он занулён для
    // кросс-оригинных ответов без Timing-Allow-Origin).
    proxy: {
      '/api': { target: API_ORIGIN, changeOrigin: true },
    },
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
