update chat_message set context_metadata = context_metadata - 'documentCoverage' where context_metadata is not null;
update chat_branch_message set context_metadata = context_metadata - 'documentCoverage' where context_metadata is not null;
delete from chat_document_chunk;
delete from chat_document_index;
alter table chat_attachment drop column extraction_status;
alter table chat_attachment_page drop column retrieval_text;
alter table chat_attachment_page drop column retrieval_included;
