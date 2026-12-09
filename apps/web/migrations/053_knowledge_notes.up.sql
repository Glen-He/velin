alter table knowledge_document add column kind text not null default 'file'
  check (kind in ('file','note'));
-- 直接编写的条目不经过附件暂存，版本仍独立保存原文、索引和内容摘要。
alter table knowledge_version alter column staging_id drop not null;
