drop index if exists chat_message_user_content_search_idx;
create index chat_message_content_search_idx on chat_message
  using gin (content gin_trgm_ops)
  where active and status <> 'streaming';

drop trigger if exists chat_message_set_owner on chat_message;
drop function if exists chat_message_set_owner();

alter table chat_message drop constraint if exists chat_message_user_id_fkey;
alter table chat_message drop column if exists user_id;
