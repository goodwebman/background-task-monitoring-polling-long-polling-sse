import { memo } from 'react';
import { UIProgress } from 'my-ui-kit';

import type { IJobState } from '../model/job-state';

interface IJobProgressProps {
  readonly job: IJobState;
}

export const JobProgress = memo(function JobProgress({ job }: IJobProgressProps) {
  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between text-sm">
        <span className="text-muted-foreground">
          Шаг <span className="tabular text-foreground">{job.step}</span> из {job.totalSteps}
        </span>
        <span className="tabular text-lg font-semibold">{Math.round(job.progress)}%</span>
      </div>
      {/* value={null} у кита включает indeterminate-полосу: пока задача в очереди,
          прогресса ещё нет, а показывать честный ноль — врать про простой. */}
      <UIProgress
        value={job.status === 'queued' ? null : job.progress}
        testId="job-progress"
        aria-label={`Прогресс задачи ${job.name}`}
      />
    </div>
  );
});
