import { useId, useState, type FormEvent } from 'react';
import { UIAlert, UIButton, UIInput, UILabel, UISwitch } from 'my-ui-kit';

import { createJob, type IJobSnapshot } from '@/entities/job';
import { sharedClockSkew } from '@/shared/transport';
import { IconPlay } from '@/shared/ui/icons';

interface ICreateJobFormProps {
  readonly onCreated: (job: IJobSnapshot) => void;
  readonly disabled?: boolean;
}

const DEFAULTS = { totalSteps: 40, tickMs: 200 } as const;

/**
 * Запуск задачи.
 *
 * Здесь же снимается первый сэмпл сдвига часов: это обычный POST с серверным
 * временем в ответе, а SSE своих измерений RTT не делает — без этой пробы его
 * задержка считалась бы по разъехавшимся часам.
 */
export function CreateJobForm({ onCreated, disabled = false }: ICreateJobFormProps) {
  const stepsId = useId();
  const tickId = useId();
  const failId = useId();

  const [totalSteps, setTotalSteps] = useState(String(DEFAULTS.totalSteps));
  const [tickMs, setTickMs] = useState(String(DEFAULTS.tickMs));
  const [shouldFail, setShouldFail] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const steps = Number(totalSteps);
  const tick = Number(tickMs);
  const isValid =
    Number.isInteger(steps) && steps >= 1 && steps <= 500 && Number.isInteger(tick) && tick >= 50;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!isValid || pending) return;

    setPending(true);
    setError(null);
    try {
      const response = await createJob({
        totalSteps: steps,
        tickMs: tick,
        failAtStep: shouldFail ? Math.max(1, Math.floor(steps * 0.6)) : null,
      });

      if (response.data) {
        sharedClockSkew.add({
          startedAt: response.startedAt,
          finishedAt: response.finishedAt,
          serverTs: response.data.serverTs,
        });
        onCreated(response.data);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось запустить задачу');
    } finally {
      setPending(false);
    }
  };

  return (
    <form className="space-y-4" onSubmit={(event) => void handleSubmit(event)}>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <UILabel htmlFor={stepsId}>Шагов</UILabel>
          <UIInput
            id={stepsId}
            type="number"
            min={1}
            max={500}
            value={totalSteps}
            onChange={(event) => setTotalSteps(event.target.value)}
            disabled={disabled || pending}
          />
        </div>
        <div className="space-y-1.5">
          <UILabel htmlFor={tickId}>Интервал шага, мс</UILabel>
          <UIInput
            id={tickId}
            type="number"
            min={50}
            max={5_000}
            step={50}
            value={tickMs}
            onChange={(event) => setTickMs(event.target.value)}
            disabled={disabled || pending}
          />
        </div>
      </div>

      <div className="flex items-center justify-between gap-4 rounded-md border border-border px-3 py-2">
        <UILabel htmlFor={failId} className="text-sm font-normal text-muted-foreground">
          Уронить задачу на 60% пути
        </UILabel>
        <UISwitch
          id={failId}
          checked={shouldFail}
          onCheckedChange={setShouldFail}
          disabled={disabled || pending}
        />
      </div>

      {!isValid && (
        <p className="text-xs text-destructive">
          Шагов — от 1 до 500, интервал — от 50 мс.
        </p>
      )}

      {error && <UIAlert variant="destructive">{error}</UIAlert>}

      <UIButton type="submit" loading={pending} disabled={disabled || !isValid} className="w-full">
        <IconPlay size={16} />
        Запустить задачу
      </UIButton>
    </form>
  );
}
