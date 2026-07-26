import { UISelect, UITabs } from 'my-ui-kit';

import type { TransportKind } from '@/shared/transport';

import { POLL_INTERVALS, TRANSPORTS } from '../model/transports';

interface ITransportSwitchProps {
  readonly value: TransportKind;
  readonly onChange: (transport: TransportKind) => void;
  readonly intervalMs: number;
  readonly onIntervalChange: (intervalMs: number) => void;
}

export function TransportSwitch({
  value,
  onChange,
  intervalMs,
  onIntervalChange,
}: ITransportSwitchProps) {
  const description = TRANSPORTS[value];

  return (
    <div className="space-y-4">
      <UITabs
        value={value}
        onValueChange={(next) => onChange(next as TransportKind)}
        testId="transport-switch"
      >
        <UITabs.List>
          {Object.entries(TRANSPORTS).map(([kind, item]) => (
            <UITabs.Tab key={kind} value={kind} testId={kind}>
              {item.label}
            </UITabs.Tab>
          ))}
        </UITabs.List>
      </UITabs>

      <div className="space-y-2 rounded-md border border-border bg-card p-4">
        <p className="text-sm leading-relaxed">{description.summary}</p>
        <p className="text-xs leading-relaxed text-muted-foreground">{description.cost}</p>
      </div>

      {/* Интервал есть только у polling — у остальных транспортов он бессмыслен. */}
      {value === 'polling' && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-3">
            {/* Единицы в подписи, а не в значении: триггер UISelect показывает
                сырое value, а не текст выбранной опции. */}
            <span className="text-sm text-muted-foreground">Интервал опроса, мс</span>
            <UISelect
              value={String(intervalMs)}
              onValueChange={(next) => onIntervalChange(Number(next))}
              className="w-28"
              testId="poll-interval"
            >
              {POLL_INTERVALS.map((option) => (
                <UISelect.Option key={option} value={String(option)}>
                  {option}
                </UISelect.Option>
              ))}
            </UISelect>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Опрос чаще, чем идут события, — и появятся 304: сервер отвечает «не менялось» и не
            шлёт тело. Опрос реже — и промежуточные события схлопнутся в счётчик пропусков.
          </p>
        </div>
      )}
    </div>
  );
}
