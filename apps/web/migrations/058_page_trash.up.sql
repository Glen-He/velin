alter table knowledge_document add column deleted_at timestamptz;
alter table knowledge_document add column deleted_by text references "user"(id) on delete set null;
alter table knowledge_document add column deleted_root_id uuid;
alter table knowledge_document add constraint knowledge_document_trash_state check((deleted_at is null)=(deleted_root_id is null));
create index knowledge_document_trash_idx on knowledge_document(base_id,deleted_at desc,id) where deleted_at is not null;

-- 写入回执与目标分离，彻底删除后仍能识别重试，不能把同一请求应用到新数据。
create table knowledge_workspace_operation (
  user_id text not null references "user"(id) on delete cascade,
  mutation_id uuid not null,
  base_id uuid not null references knowledge_base(id) on delete cascade,
  request jsonb not null,
  result jsonb not null,
  created_at timestamptz not null default now(),
  primary key(user_id,mutation_id)
);

-- 子树删除及恢复在事务末尾校验，不因父子行的更新顺序错误拒绝整批恢复。
create function knowledge_page_trash_guard() returns trigger language plpgsql as $$
begin
  if exists(select 1 from knowledge_document child join knowledge_document parent on parent.id=child.parent_id
    where child.deleted_at is null and parent.deleted_at is not null and (child.id=new.id or parent.id=new.id)) then
    raise exception 'An active page cannot be nested under a deleted page';
  end if;
  return null;
end $$;
create constraint trigger knowledge_page_trash_guard after insert or update on knowledge_document
  deferrable initially deferred for each row execute function knowledge_page_trash_guard();
