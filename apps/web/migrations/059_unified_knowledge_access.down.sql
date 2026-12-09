-- 回滚只恢复旧表结构与可表达的阅读授权；数据恢复使用迁移前备份。
create table knowledge_base_group (
  base_id uuid not null references knowledge_base(id) on delete cascade,
  group_id uuid not null references enterprise_group(id) on delete cascade,
  primary key(base_id,group_id)
);
create index knowledge_base_group_group_idx on knowledge_base_group(group_id,base_id);
insert into knowledge_base_group(base_id,group_id) select base_id,group_id from knowledge_base_group_access where role='reader';
alter index knowledge_company_base_name_idx rename to knowledge_legacy_base_name_idx;
