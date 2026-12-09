-- 权限数据迁入唯一授权表；既有显式编辑权限不能被旧阅读授权覆盖。
insert into knowledge_base_group_access(base_id,group_id,role)
select base_id,group_id,'reader' from knowledge_base_group
on conflict(base_id,group_id) do nothing;
drop table knowledge_base_group;
alter index knowledge_legacy_base_name_idx rename to knowledge_company_base_name_idx;
