-- 上下文维护任务的持久 outbox：回复终态与待投递任务在同一事务提交，
-- Web 进程不再依赖 pg-boss 可用性才能保存回复；worker 负责实际投递。
create table chat_context_outbox (
  message_id uuid primary key references chat_message(id) on delete cascade,
  conversation_id uuid not null references chat_conversation(id) on delete cascade,
  created_at timestamptz not null default now(),
  dispatched_at timestamptz,
  attempts integer not null default 0,
  last_error text
);

create index chat_context_outbox_pending_idx
  on chat_context_outbox (created_at)
  where dispatched_at is null;
