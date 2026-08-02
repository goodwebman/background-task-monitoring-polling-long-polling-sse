import { useJobTransport } from '@/entities/job';
import type { TransportKind } from '@/shared/transport';
import { JobMonitor } from '@/widgets/job-monitor/ui/JobMonitor';
import { TransportStats } from '@/widgets/transport-stats/ui/TransportStats';

interface ITransportSessionProps {
  readonly transport: TransportKind;
  readonly jobId: string | null;
  readonly intervalMs: number;
  /** Задача завершилась — форма запуска снова разблокируется. */
  readonly onSettled: () => void;
}

/**
 * Один «сеанс» транспорта: монитор задачи и его же счётчики.
 *
 * Компонент монтируется с `key={jobId}:{transport}` — при переключении он
 * пересоздаётся целиком. Это не оптимизация, а требование корректности: счётчики
 * принадлежат конкретному транспорту, и переиспользовать их между режимами нельзя.
 * Ремоунт вместо ручного сброса эффектом заодно гарантирует, что не останется кадра
 * со смешанными данными.
 */
export function TransportSession({
  transport,
  jobId,
  intervalMs,
  onSettled,
}: ITransportSessionProps) {
  const { job, connection, stats, error } = useJobTransport(transport, jobId, {
    intervalMs,
    onSettled,
  });

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
      <JobMonitor job={job} connection={connection} error={error} jobId={jobId} />
      <TransportStats transport={transport} stats={stats} />
    </div>
  );
}
