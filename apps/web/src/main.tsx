import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './app/ui/App';
import './app/styles/index.css';

const container = document.getElementById('root');
if (!container) throw new Error('Не найден #root');

// StrictMode оставлен намеренно: двойной запуск эффектов — лучший способ поймать
// транспорт, который не умеет убирать за собой соединения и таймеры.
createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
