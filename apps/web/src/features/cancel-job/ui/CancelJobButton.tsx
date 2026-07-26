import { useState } from 'react';
import { UIButton } from 'my-ui-kit';

import { cancelJob } from '@/entities/job';
import { IconStop } from '@/shared/ui/icons';

interface ICancelJobButtonProps {
  readonly jobId: string;
  readonly disabled?: boolean;
}

/**
 * Отмена не трогает локальное состояние: сервер допишет событие `done` со статусом
 * `cancelled`, и оно доедет тем же транспортом, что и всё остальное. Оптимистичное
 * обновление здесь только замаскировало бы разницу между транспортами.
 */
export function CancelJobButton({ jobId, disabled = false }: ICancelJobButtonProps) {
  const [pending, setPending] = useState(false);

  const handleClick = async (): Promise<void> => {
    setPending(true);
    try {
      await cancelJob(jobId);
    } finally {
      setPending(false);
    }
  };

  return (
    <UIButton
      variant="outline"
      size="sm"
      loading={pending}
      disabled={disabled}
      onClick={() => void handleClick()}
      testId="cancel-job"
    >
      <IconStop size={14} />
      Отменить
    </UIButton>
  );
}
