import { memo } from 'react';
import { cn } from 'my-ui-kit';

import type { ConnectionState } from '@/shared/transport';

const LABELS: Record<ConnectionState, string> = {
  idle: 'Простаивает',
  connecting: 'Подключение',
  live: 'На связи',
  waiting: 'Пауза между опросами',
  reconnecting: 'Переподключение',
  error: 'Нет связи',
};

const DOT_STYLES: Record<ConnectionState, string> = {
  idle: 'bg-muted-foreground/50',
  connecting: 'bg-info',
  live: 'bg-success',
  waiting: 'bg-warning',
  reconnecting: 'bg-warning',
  error: 'bg-destructive',
};

const ANIMATED: ReadonlySet<ConnectionState> = new Set(['connecting', 'live', 'reconnecting']);

interface IConnectionIndicatorProps {
  readonly state: ConnectionState;
  readonly className?: string;
}

/** Состояние соединения обязано быть видно всегда — иначе «данные не идут» и
 * «данные не меняются» выглядят одинаково. */
export const ConnectionIndicator = memo(function ConnectionIndicator({
  state,
  className,
}: IConnectionIndicatorProps) {
  return (
    <span
      data-testid="connection-indicator"
      data-state={state}
      className={cn('inline-flex items-center gap-2 text-xs text-muted-foreground', className)}
    >
      <span
        aria-hidden
        className={cn(
          'size-2 rounded-full',
          DOT_STYLES[state],
          ANIMATED.has(state) && 'animate-[ui-pulse-dot_1.6s_ease-in-out_infinite]',
        )}
      />
      {LABELS[state]}
    </span>
  );
});

export { LABELS as CONNECTION_LABELS };
