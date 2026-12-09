do $$ begin
 if exists(select 1 from knowledge_document where deleted_at is not null) then
   raise exception 'Restore or export deleted pages before rolling back';
 end if;
end $$;
drop trigger knowledge_page_trash_guard on knowledge_document;
drop function knowledge_page_trash_guard();
drop table knowledge_workspace_operation;
drop index knowledge_document_trash_idx;
alter table knowledge_document drop constraint knowledge_document_trash_state;
alter table knowledge_document drop column deleted_at,drop column deleted_by,drop column deleted_root_id;
