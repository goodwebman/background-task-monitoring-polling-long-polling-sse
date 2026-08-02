-- Схема демо-стенда: одна таблица, одна строка на задачу.
--
-- Ни статуса, ни прогресса, ни журнала событий тут нет. Всё это выводится из
-- spec + created_at + cancelled_at детерминированно (apps/server/src/core/schedule.ts).
-- Такая схема не пишет ни байта на каждый тик задачи — а тиков у неё сотни.

create table if not exists jobs (
  id            uuid    primary key,
  -- Порядок вставки. По created_at сортировать нельзя: две задачи, созданные в
  -- одну миллисекунду, встали бы произвольно — а список отдаётся клиенту как
  -- «от новых к старым» и не должен прыгать между запросами.
  created_seq   bigserial not null,
  name          text    not null,
  total_steps   integer not null check (total_steps between 1 and 500),
  tick_ms       integer not null check (tick_ms between 50 and 5000),
  log_every     integer not null check (log_every between 1 and 100),
  fail_at_step  integer check (fail_at_step >= 1),
  -- Эпоха в миллисекундах, а не timestamptz: те же единицы, в которых считают
  -- латентность клиентские метрики. Никаких часовых поясов и округлений.
  created_at    bigint  not null,
  cancelled_at  bigint
);

-- Список задач всегда идёт от новых к старым — по порядку вставки.
create index if not exists jobs_created_seq_idx on jobs (created_seq desc);

-- По created_at чистится TTL при создании новой задачи.
create index if not exists jobs_created_at_idx on jobs (created_at);
