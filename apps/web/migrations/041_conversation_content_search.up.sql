create extension if not exists pg_trgm;

create index chat_conversation_title_search_idx on chat_conversation using gin(title gin_trgm_ops);
-- 流式 checkpoint 不维护正文搜索索引，终态提交后才纳入搜索。
create index chat_message_content_search_idx on chat_message using gin(content gin_trgm_ops)
  where active and status <> 'streaming';
