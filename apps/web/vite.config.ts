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
    /**
     * Один экземпляр React на бандл — не оптимизация, а условие работоспособности.
     *
     * `my-ui-kit` подключён как `file:`-зависимость, и Vite резолвит её импорты от
     * реального пути (`vendor/ui-kit/dist/`), а не от места симлинка. Если рядом
     * окажется `vendor/ui-kit/node_modules/react` — а он окажется, react лежит в
     * devDependencies ui-kit и приезжает при его сборке, — в бандл попадут два
     * React. Хуки компонентов ui-kit пойдут во второй, у которого нет активного
     * диспетчера: `Cannot read properties of null (reading 'useId')` и белый экран.
     *
     * Ловится только на чистой установке (на Vercel), поэтому фикс декларативный,
     * а не «удалить лишний node_modules и надеяться».
     */
    dedupe: ['react', 'react-dom'],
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
