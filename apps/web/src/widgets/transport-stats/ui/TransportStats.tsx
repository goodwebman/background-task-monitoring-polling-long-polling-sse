import { UIStat, UITooltip } from 'my-ui-kit';

import { formatBytes } from '@/shared/lib';
import type { ITransportStats, TransportKind } from '@/shared/transport';
import { IconActivity, IconAlert, IconClock, IconDownload, IconLayers, IconRefresh, IconZap } from '@/shared/ui/icons';

interface ITransportStatsProps {
  readonly transport: TransportKind;
  readonly stats: ITransportStats;
}

function formatMs(value: number | null): string {
  return value === null ? '—' : `${value} мс`;
}

/**
 * Панель счётчиков — главный результат всего упражнения.
 *
 * Смысл в сравнении: у одной и той же задачи polling набивает десятки запросов и
 * пропусков, long polling — по запросу на порцию событий, SSE — один запрос на всё.
 */
export function TransportStats({ transport, stats }: ITransportStatsProps) {
  const notModifiedShare =
    stats.requests > 0 ? Math.round((stats.notModified / stats.requests) * 100) : 0;

  return (
    <section aria-label="Счётчики транспорта" className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <UIStat
          testId="stat-requests"
          label="HTTP-запросов"
          value={stats.requests}
          hint={transport === 'sse' ? 'одно соединение на всю задачу' : 'считаем при отправке'}
          icon={<IconActivity size={16} />}
        />
        <UIStat
          testId="stat-not-modified"
          label="Из них 304"
          value={stats.notModified}
          hint={
            transport === 'polling'
              ? `${notModifiedShare}% опросов впустую`
              : 'условных запросов нет'
          }
          icon={<IconRefresh size={16} />}
        />
        <UIStat
          testId="stat-bytes"
          label={stats.bytesAreEstimated ? 'Данных (оценка)' : 'Данных получено'}
          value={formatBytes(stats.bodyBytes)}
          hint={
            stats.wireBytes === null
              ? 'тела ответов без заголовков'
              : `с проводом: ${formatBytes(stats.wireBytes)}`
          }
          icon={<IconDownload size={16} />}
        />
        <UIStat
          testId="stat-events"
          label="Событий показано"
          value={stats.events}
          hint={`курсор двигали ${stats.events} раз`}
          icon={<IconLayers size={16} />}
        />
        <UIStat
          testId="stat-skipped"
          label="Событий пропущено"
          value={stats.skippedEvents}
          hint={
            stats.skippedEvents > 0
              ? 'состояние вместо потока событий'
              : 'все события дошли поштучно'
          }
          icon={<IconAlert size={16} />}
        />
        <UIStat
          testId="stat-latency"
          label="Задержка p50"
          value={formatMs(stats.latency.p50)}
          hint={`p95 ${formatMs(stats.latency.p95)} · последняя ${formatMs(stats.latency.last)}`}
          icon={<IconClock size={16} />}
        />
        <UIStat
          testId="stat-reconnects"
          label="Переподключений"
          value={stats.reconnects}
          hint={transport === 'sse' ? 'браузер сам, с Last-Event-ID' : 'наш backoff с джиттером'}
          icon={<IconZap size={16} />}
        />
        <UIStat
          testId="stat-errors"
          label="Ошибок"
          value={stats.errors}
          hint={stats.errors > 0 ? 'сеть или сервер' : 'связь стабильна'}
          icon={<IconAlert size={16} />}
        />
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <UITooltip
          content="EventSource не отдаёт размер ответа: запись Performance API появляется только у завершённых ответов, а поток не завершается. Поэтому кадры SSE считаются по их же содержимому."
          placement="top"
        >
          <span className="cursor-help underline decoration-dotted underline-offset-2">
            {stats.bytesAreEstimated ? 'Байты — оценка' : 'Байты — измерение'}
          </span>
        </UITooltip>
        <span>·</span>
        <span className="tabular">
          Сдвиг часов: {stats.clockSkewMs > 0 ? '+' : ''}
          {Math.round(stats.clockSkewMs)} мс
        </span>
        <span>·</span>
        <span className="tabular">Замеров задержки: {stats.latency.samples}</span>
      </div>
    </section>
  );
}
