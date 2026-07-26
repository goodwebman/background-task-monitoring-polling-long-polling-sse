import { memo } from 'react';
import { cn } from 'my-ui-kit';

import type { JobStatus } from '../api/schemas';

const STATUS_LABELS: Record<JobStatus, string> = {
  queued: 'В очереди',
  running: 'Выполняется',
  done: 'Готово',
  failed: 'Ошибка',
  cancelled: 'Отменена',
};

/**
 * Цвет статуса — семантический токен, а не «красивый цвет»: красный на дашборде
 * обязан значить поломку, иначе к нему перестают относиться серьёзно.
 */
const STATUS_STYLES: Record<JobStatus, string> = {
  queued: 'bg-muted text-muted-foreground ring-border',
  running: 'bg-warning/15 text-warning-foreground ring-warning/40 dark:text-warning',
  done: 'bg-success/15 text-success ring-success/40',
  failed: 'bg-destructive/15 text-destructive ring-destructive/40',
  cancelled: 'bg-muted text-muted-foreground ring-border',
};

interface IJobStatusBadgeProps {
  readonly status: JobStatus;
  readonly className?: string;
}

export const JobStatusBadge = memo(function JobStatusBadge({
  status,
  className,
}: IJobStatusBadgeProps) {
  return (
    <span
      data-testid="job-status"
      className={cn(
        'inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-medium ring-1 ring-inset',
        STATUS_STYLES[status],
        className,
      )}
    >
      <span
        aria-hidden
        className={cn(
          'size-1.5 rounded-full bg-current',
          status === 'running' && 'animate-[ui-pulse-dot_1.6s_ease-in-out_infinite]',
        )}
      />
      {STATUS_LABELS[status]}
    </span>
  );
});

export { STATUS_LABELS };
