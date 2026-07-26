import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { jobStateFromSnapshot, type IJobState } from '@/entities/job';

import { JobMonitor } from './JobMonitor';

function makeJob(overrides: Partial<IJobState> = {}): IJobState {
  return {
    ...jobStateFromSnapshot({
      id: 'job-1',
      name: 'Генерация отчёта',
      status: 'running',
      progress: 45,
      step: 9,
      totalSteps: 20,
      logs: [{ seq: 2, ts: 1_700_000_000_000, level: 'info', message: 'Считаю агрегаты' }],
      result: null,
      error: null,
      createdAt: 1_700_000_000_000,
      finishedAt: null,
      cursor: 2,
      lastEventTs: 1_700_000_000_000,
      serverTs: 1_700_000_000_000,
    }),
    ...overrides,
  };
}

/**
 * Кит помечает узлы своим `data-name` (`UI<Component>-<testId>`), а не `data-testid` —
 * ищем по его конвенции, а не по своей.
 */
function byName(name: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-name="${name}"]`);
}

describe('JobMonitor', () => {
  it('без задачи показывает пустое состояние', () => {
    render(<JobMonitor job={null} jobId={null} connection="idle" error={null} />);

    expect(screen.getByText('Задача не запущена')).toBeInTheDocument();
  });

  it('показывает прогресс, статус и контейнер лога', () => {
    render(<JobMonitor job={makeJob()} jobId="job-1" connection="live" error={null} />);

    expect(screen.getByText('45%')).toBeInTheDocument();
    expect(screen.getByTestId('job-status')).toHaveTextContent('Выполняется');
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '45');
    // Строки лога виртуализированы: в jsdom нет layout, и Virtuoso не отрисует их —
    // проверяем, что список смонтирован, содержимое строк покрыто тестами reducer'а.
    expect(byName('UIVirtualList-job-logs')).toBeInTheDocument();
  });

  it('показывает состояние соединения', () => {
    render(<JobMonitor job={makeJob()} jobId="job-1" connection="reconnecting" error={null} />);

    expect(screen.getByTestId('connection-indicator')).toHaveAttribute(
      'data-state',
      'reconnecting',
    );
  });

  it('отделяет ошибку транспорта от ошибки задачи', () => {
    render(
      <JobMonitor
        job={makeJob({ status: 'failed', error: 'Задача упала на шаге 12' })}
        jobId="job-1"
        connection="live"
        error="Соединение потеряно"
      />,
    );

    expect(byName('UIAlert-job-error')).toHaveTextContent('Задача упала на шаге 12');
    expect(byName('UIAlert-transport-error')).toHaveTextContent('Соединение потеряно');
  });

  it('у завершённой задачи не предлагает отмену', () => {
    render(
      <JobMonitor
        job={makeJob({ status: 'done', progress: 100, result: 'Отчёт готов' })}
        jobId="job-1"
        connection="idle"
        error={null}
      />,
    );

    expect(byName('UIAlert-job-result')).toHaveTextContent('Отчёт готов');
    expect(byName('UIButton-cancel-job')).not.toBeInTheDocument();
  });

  it('у активной задачи показывает кнопку отмены', () => {
    render(<JobMonitor job={makeJob()} jobId="job-1" connection="live" error={null} />);

    expect(byName('UIButton-cancel-job')).toBeInTheDocument();
  });
});
