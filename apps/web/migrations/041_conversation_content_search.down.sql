drop index chat_message_content_search_idx;
drop index chat_conversation_title_search_idx;
-- 扩展可能同时被其他索引使用，回滚只删除本迁移拥有的索引。
