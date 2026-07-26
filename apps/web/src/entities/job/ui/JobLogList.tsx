import { memo } from 'react';
import { cn, UIVirtualList } from 'my-ui-kit';

import type { ILogEntry, LogLevel } from '../api/schemas';

const LEVEL_STYLES: Record<LogLevel, string> = {
  info: 'text-muted-foreground',
  warn: 'text-warning',
  error: 'text-destructive',
};

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString('ru-RU', { hour12: false });
}

interface IJobLogListProps {
  readonly logs: readonly ILogEntry[];
  readonly height?: number;
}

/**
 * Виртуализация здесь не преждевременная оптимизация: лог растёт до сотен строк
 * и обновляется несколько раз в секунду — обычный список перерисовывал бы всё.
 */
export const JobLogList = memo(function JobLogList({ logs, height = 260 }: IJobLogListProps) {
  return (
    <UIVirtualList
      testId="job-logs"
      items={logs}
      height={height}
      getItemKey={(entry) => entry.seq}
      className="rounded-md border border-border bg-muted/30 font-mono text-xs"
      empty={
        <p className="p-4 text-center text-xs text-muted-foreground">
          Лог пуст — задача ещё не начала работу
        </p>
      }
      renderItem={(entry) => (
        <div className="flex gap-3 px-3 py-1.5">
          <span className="tabular shrink-0 text-muted-foreground/70">{formatTime(entry.ts)}</span>
          <span className="tabular shrink-0 text-muted-foreground/50">#{entry.seq}</span>
          <span className={cn('min-w-0 break-words', LEVEL_STYLES[entry.level])}>
            {entry.message}
          </span>
        </div>
      )}
    />
  );
});
