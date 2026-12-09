create table knowledge_document_group (
  document_id uuid not null references knowledge_document(id) on delete cascade,
  group_id uuid not null references enterprise_group(id) on delete cascade,
  primary key(document_id,group_id)
);
insert into knowledge_document_group(document_id,group_id)
  select d.id,g.group_id from knowledge_document d join knowledge_base_group g on g.base_id=d.base_id;
-- 旧结构没有归档语义，回退时撤回归档库的发布版本，不能重新开放员工访问。
update knowledge_document d set current_version_id=null,revision=d.revision+1,updated_at=now()
  from knowledge_base b where b.id=d.base_id and b.archived and d.current_version_id is not null;
alter table knowledge_document drop column base_id;
drop table knowledge_base_group;
drop table knowledge_base;
