import { useCallback, useState } from 'react';
import { UICard, UISeparator } from 'my-ui-kit';

import { DEFAULT_POLL_INTERVAL_MS, type IJobSnapshot } from '@/entities/job';
import { CreateJobForm } from '@/features/create-job/ui/CreateJobForm';
import type { TransportKind } from '@/shared/transport';
import { TransportSwitch } from '@/widgets/transport-switch/ui/TransportSwitch';

import { TransportSession } from './TransportSession';

export function DashboardPage() {
  const [transport, setTransport] = useState<TransportKind>('polling');
  const [intervalMs, setIntervalMs] = useState<number>(DEFAULT_POLL_INTERVAL_MS);
  const [jobId, setJobId] = useState<string | null>(null);
  /**
   * Пока задача не завершилась, запустить следующую нельзя.
   *
   * Флаг, а не вывод из `jobId`: сам по себе id живёт и после финала — монитор
   * продолжает показывать результат прогона, и разблокировать форму по «id
   * исчез» было бы нечем. Ставится при создании, снимается по терминальному
   * событию из транспорта.
   */
  const [isJobRunning, setIsJobRunning] = useState(false);

  const handleCreated = (job: IJobSnapshot): void => {
    setJobId(job.id);
    setIsJobRunning(true);
  };

  // Стабильная ссылка: колбэк уезжает в опции транспортных хуков.
  const handleSettled = useCallback(() => setIsJobRunning(false), []);

  return (
    <div className="mx-auto min-h-dvh w-full max-w-7xl px-6 py-8">
      <header className="mb-8 space-y-2">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          Мониторинг фоновых задач
        </p>
        <h1 className="text-4xl font-bold tracking-tight">Три транспорта, один сценарий</h1>
        <p className="max-w-[72ch] text-muted-foreground">
          Одна и та же задача, одни и те же события — и три способа доставить их в браузер.
          Переключайте транспорт и смотрите на счётчики: разница видна в цифрах, а не в теории.
        </p>
      </header>

      <div className="grid gap-6 lg:grid-cols-[320px_minmax(0,1fr)] lg:items-start">
        <aside className="space-y-6 lg:sticky lg:top-6">
          <UICard>
            <UICard.Header>
              <UICard.Title className="text-base">Запуск задачи</UICard.Title>
              <UICard.Description>Чем короче шаг, тем плотнее поток событий</UICard.Description>
            </UICard.Header>
            <UICard.Content>
              <CreateJobForm onCreated={handleCreated} disabled={isJobRunning} />
            </UICard.Content>
          </UICard>

          <UICard>
            <UICard.Header>
              <UICard.Title className="text-base">Транспорт</UICard.Title>
            </UICard.Header>
            <UICard.Content>
              <TransportSwitch
                value={transport}
                onChange={setTransport}
                intervalMs={intervalMs}
                onIntervalChange={setIntervalMs}
              />
            </UICard.Content>
          </UICard>
        </aside>

        <main className="space-y-6">
          {/* key — не оптимизация: смена транспорта обязана начинать счётчики с нуля. */}
          <TransportSession
            key={`${jobId ?? 'none'}:${transport}`}
            transport={transport}
            jobId={jobId}
            intervalMs={intervalMs}
            onSettled={handleSettled}
          />

          <UISeparator />

          <div className="max-w-[72ch] space-y-2 text-xs leading-relaxed text-muted-foreground">
            <p>
              Счётчики принадлежат паре «задача + транспорт» и обнуляются при переключении:
              сравнивать имеет смысл только полные прогоны. Разбор того, как устроен каждый
              транспорт и когда какой брать, лежит в{' '}
              <code className="rounded bg-muted px-1 py-0.5 font-mono">docs/transports.md</code>.
            </p>
            <p>
              Реконнект показывать нечем не приходится: SSE-поток живёт{' '}
              <code className="rounded bg-muted px-1 py-0.5 font-mono">110 с</code> и закрывается
              сам — у serverless-функции есть предел выполнения. Запустите задачу подлиннее
              (400 шагов по 500 мс) и не трогайте вкладку: на второй минуте «Переподключений»
              станет 1, а «Событий пропущено» останется нулём — браузер вернулся сам и доиграл
              пропущенное по Last-Event-ID. Оборвать руками тоже можно: DevTools → Network →
              Offline на пару секунд.
            </p>
          </div>
        </main>
      </div>
    </div>
  );
}
