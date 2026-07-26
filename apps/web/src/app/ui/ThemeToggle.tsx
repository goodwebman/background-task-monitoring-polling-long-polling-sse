import { useEffect, useState } from 'react';
import { UIButton } from 'my-ui-kit';

type Theme = 'light' | 'dark';

const STORAGE_KEY = 'transport-lab-theme';

function readInitialTheme(): Theme {
  const stored = localStorage.getItem(STORAGE_KEY);
  if (stored === 'light' || stored === 'dark') return stored;
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function ThemeToggle() {
  // Инициализатор ленивый: читать localStorage на каждый рендер незачем.
  const [theme, setTheme] = useState<Theme>(readInitialTheme);

  // Класс на <html> — внешняя по отношению к React система, это законный эффект.
  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    localStorage.setItem(STORAGE_KEY, theme);
  }, [theme]);

  return (
    <div className="pointer-events-none fixed right-4 top-4 z-[100]">
      <UIButton
        variant="ghost"
        size="sm"
        className="pointer-events-auto"
        onClick={() => setTheme((current) => (current === 'dark' ? 'light' : 'dark'))}
      >
        {theme === 'dark' ? 'Светлая тема' : 'Тёмная тема'}
      </UIButton>
    </div>
  );
}
