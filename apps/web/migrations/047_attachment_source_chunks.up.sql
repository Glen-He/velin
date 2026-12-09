alter table chat_attachment_source
  add column size_bytes integer not null default 0
    check (size_bytes >= 0),
  add column chunk_count integer not null default 0
    check (chunk_count >= 0);

update chat_attachment_source
set size_bytes = octet_length(data), chunk_count = 1
where octet_length(data) > 0;

create table chat_attachment_source_chunk (
  attachment_id uuid not null
    references chat_attachment_source (attachment_id) on delete cascade,
  chunk_index integer not null check (chunk_index >= 0),
  data bytea not null check (octet_length(data) > 0),
  primary key (attachment_id, chunk_index)
);

insert into chat_attachment_source_chunk (attachment_id, chunk_index, data)
select attachment_id, 0, data
from chat_attachment_source
where octet_length(data) > 0;

alter table chat_attachment_source
  alter column size_bytes drop default,
  alter column chunk_count drop default,
  drop column data;
