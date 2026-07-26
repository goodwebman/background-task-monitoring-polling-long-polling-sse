import '@testing-library/jest-dom/vitest';

import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

import { sharedClockSkew } from './src/shared/transport/clock-skew';

afterEach(() => {
  cleanup();
  // Оценка сдвига часов живёт на уровне модуля: это верно для приложения (один
  // браузер — один сервер), но между тестами её надо обнулять.
  sharedClockSkew.reset();
});
