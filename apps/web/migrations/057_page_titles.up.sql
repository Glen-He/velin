-- 仅清理迁移时保留的旧扩展名；用户在迁移后改过的标题不覆盖。
update knowledge_document d
set title=coalesce(nullif(regexp_replace(d.title,'[.]md$','','i'),''),'未命名文档')
from knowledge_page_migration_backup b
where d.id=b.document_id and d.kind='note' and b.original_kind='note'
  and d.title=b.original_title;
