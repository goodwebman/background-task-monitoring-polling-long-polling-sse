import { createIcon } from 'my-ui-kit';

/**
 * Иконки приложения на фабрике кита: единый контракт (`currentColor`, stroke-стиль,
 * размер через `size`, корректная a11y) без правки вендора. Эмодзи в интерфейсе не
 * используем — только иконочная система.
 */

export const IconActivity = createIcon(
  'activity',
  '0 0 24 24',
  <path d="M22 12h-4l-3 9L9 3l-3 9H2" />,
);

export const IconZap = createIcon(
  'zap',
  '0 0 24 24',
  <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />,
);

export const IconClock = createIcon(
  'clock',
  '0 0 24 24',
  <>
    <circle cx="12" cy="12" r="10" />
    <polyline points="12 6 12 12 16 14" />
  </>,
);

export const IconRefresh = createIcon(
  'refresh',
  '0 0 24 24',
  <>
    <path d="M21 12a9 9 0 1 1-2.64-6.36" />
    <polyline points="21 3 21 9 15 9" />
  </>,
);

export const IconPlay = createIcon(
  'play',
  '0 0 24 24',
  <polygon points="6 3 20 12 6 21 6 3" />,
);

export const IconStop = createIcon(
  'stop',
  '0 0 24 24',
  <rect x="5" y="5" width="14" height="14" rx="2" />,
);

export const IconAlert = createIcon(
  'alert-triangle',
  '0 0 24 24',
  <>
    <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />
    <line x1="12" y1="9" x2="12" y2="13" />
    <line x1="12" y1="17" x2="12.01" y2="17" />
  </>,
);

export const IconDownload = createIcon(
  'download',
  '0 0 24 24',
  <>
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <polyline points="7 10 12 15 17 10" />
    <line x1="12" y1="15" x2="12" y2="3" />
  </>,
);

export const IconLayers = createIcon(
  'layers',
  '0 0 24 24',
  <>
    <polygon points="12 2 2 7 12 12 22 7 12 2" />
    <polyline points="2 17 12 22 22 17" />
    <polyline points="2 12 12 17 22 12" />
  </>,
);

export const IconGhost = createIcon(
  'ghost',
  '0 0 24 24',
  <>
    <path d="M9 10h.01" />
    <path d="M15 10h.01" />
    <path d="M12 2a8 8 0 0 0-8 8v12l3-3 2.5 2.5L12 19l2.5 2.5L17 19l3 3V10a8 8 0 0 0-8-8Z" />
  </>,
);
