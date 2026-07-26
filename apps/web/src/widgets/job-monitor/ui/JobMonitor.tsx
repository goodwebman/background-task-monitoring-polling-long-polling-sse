import { UIAlert, UICard, UISkeleton } from 'my-ui-kit';

import {
  isTerminalStatus,
  JobLogList,
  JobProgress,
  JobStatusBadge,
  type IJobState,
} from '@/entities/job';
import { CancelJobButton } from '@/features/cancel-job/ui/CancelJobButton';
import type { ConnectionState } from '@/shared/transport';
import { ConnectionIndicator } from '@/shared/ui/ConnectionIndicator';
import { IconGhost } from '@/shared/ui/icons';

interface IJobMonitorProps {
  readonly job: IJobState | null;
  readonly connection: ConnectionState;
  readonly error: string | null;
  readonly jobId: string | null;
}

function EmptyState() {
  return (
    <div className="flex flex-col items-center gap-3 py-16 text-center">
      <IconGhost size={40} className="text-muted-foreground/40" />
      <div className="space-y-1">
        <p className="font-medium">Задача не запущена</p>
        <p className="text-sm text-muted-foreground">
          Запустите задачу слева и переключайте транспорты — счётчики покажут разницу.
        </p>
      </div>
    </div>
  );
}

function LoadingState() {
  return (
    <div className="space-y-4 py-4">
      <UISkeleton className="h-4 w-40" />
      <UISkeleton className="h-2 w-full" />
      <UISkeleton className="h-[260px] w-full" />
    </div>
  );
}

export function JobMonitor({ job, connection, error, jobId }: IJobMonitorProps) {
  return (
    <UICard testId="job-monitor">
      <UICard.Header className="flex-row items-start justify-between gap-4 space-y-0">
        <div className="min-w-0 space-y-1">
          <UICard.Title className="truncate">{job?.name ?? 'Мониторинг задачи'}</UICard.Title>
          <UICard.Description>
            {job ? `Задача ${job.id.slice(0, 8)}` : 'Данные появятся после запуска'}
          </UICard.Description>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-2">
          {job && <JobStatusBadge status={job.status} />}
          <ConnectionIndicator state={connection} />
        </div>
      </UICard.Header>

      <UICard.Content className="space-y-4">
        {!jobId && <EmptyState />}
        {jobId && !job && <LoadingState />}

        {job && (
          <>
            <JobProgress job={job} />

            {job.status === 'done' && job.result && (
              <UIAlert variant="success" testId="job-result">
                {job.result}
              </UIAlert>
            )}
            {job.error && (
              <UIAlert variant="destructive" testId="job-error">
                {job.error}
              </UIAlert>
            )}
            {/* Ошибка транспорта отделена от ошибки задачи: «сервер недоступен» и
                «задача упала» — разные проблемы с разными действиями. */}
            {error && (
              <UIAlert variant="warning" testId="transport-error">
                Транспорт: {error}
              </UIAlert>
            )}

            <JobLogList logs={job.logs} />
          </>
        )}
      </UICard.Content>

      {job && jobId && !isTerminalStatus(job.status) && (
        <UICard.Footer className="justify-end">
          <CancelJobButton jobId={jobId} />
        </UICard.Footer>
      )}
    </UICard>
  );
}
