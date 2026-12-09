-- 含新工作区数据时不能安全恢复旧应用的权限语义，阻止有损回滚。
do $$ begin
  if exists(select 1 from knowledge_base where owner_user_id is not null)
    or exists(select 1 from knowledge_base_user_access)
    or exists(select 1 from knowledge_base_group_access) then
    raise exception 'Export and migrate workspace data before rolling back';
  end if;
end $$;
drop table knowledge_note_content;
drop table knowledge_base_group_access;
drop table knowledge_base_user_access;
drop index knowledge_owned_base_name_idx;
drop index knowledge_legacy_base_name_idx;
alter table knowledge_base add constraint knowledge_base_name_key unique(name);
alter table knowledge_base drop constraint knowledge_personal_owner;
alter table knowledge_base drop column company_readable,drop column scope,drop column owner_user_id;
