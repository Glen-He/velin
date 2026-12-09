-- 正文搜索按账号限定：复合 GIN 让三字以上查询只扫描当前账号的消息，
-- 避免常用词在全体用户的消息上退化为顺序扫描。
create extension if not exists btree_gin;

alter table chat_message add column user_id text;

update chat_message m
set user_id = c.user_id
from chat_conversation c
where c.id = m.conversation_id;

alter table chat_message alter column user_id set not null;
alter table chat_message
  add constraint chat_message_user_id_fkey foreign key (user_id)
  references "user" (id) on delete cascade;

create function chat_message_set_owner() returns trigger language plpgsql as $$
begin
  select c.user_id into new.user_id
  from chat_conversation c where c.id = new.conversation_id;
  if new.user_id is null then
    raise exception 'chat_message requires an existing conversation';
  end if;
  return new;
end $$;

create trigger chat_message_set_owner before insert on chat_message
  for each row execute function chat_message_set_owner();

drop index if exists chat_message_content_search_idx;
create index chat_message_user_content_search_idx on chat_message
  using gin (user_id, content gin_trgm_ops)
  where active and status <> 'streaming';

analyze chat_message;
