alter table chat_attachment_source add column data bytea;

update chat_attachment_source s
set data = coalesce((
  select decode(string_agg(encode(c.data, 'hex'), '' order by c.chunk_index), 'hex')
  from chat_attachment_source_chunk c
  where c.attachment_id = s.attachment_id
), ''::bytea);

drop table chat_attachment_source_chunk;

alter table chat_attachment_source
  drop column chunk_count,
  drop column size_bytes,
  alter column data set not null;
