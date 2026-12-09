do $$ begin
  if exists(select 1 from knowledge_document where kind='folder' or parent_id is not null) then
    raise exception 'Migrate document hierarchy before rolling back';
  end if;
end $$;
drop table knowledge_recent;
alter table knowledge_document drop constraint knowledge_document_not_own_parent,drop constraint knowledge_document_parent_fk,drop constraint knowledge_document_base_identity;
drop index knowledge_document_parent_idx;
alter table knowledge_document drop column parent_id,drop column created_by;
alter table knowledge_document drop constraint knowledge_document_kind_check;
alter table knowledge_document add constraint knowledge_document_kind_check check(kind in ('file','note'));
