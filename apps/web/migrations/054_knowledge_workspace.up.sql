-- 正文仍归现有知识域；新增的工作区不会使用供应商账号或双写另一份可编辑正文。
alter table knowledge_base add column owner_user_id text references "user"(id) on delete restrict;
alter table knowledge_base add column scope text not null default 'organization' check(scope in ('personal','organization'));
alter table knowledge_base add column company_readable boolean not null default false;
alter table knowledge_base add constraint knowledge_personal_owner check(scope<>'personal' or (owner_user_id is not null and not company_readable));
alter table knowledge_base drop constraint knowledge_base_name_key;
create unique index knowledge_legacy_base_name_idx on knowledge_base(name) where owner_user_id is null;
create unique index knowledge_owned_base_name_idx on knowledge_base(owner_user_id,name) where owner_user_id is not null;
create table knowledge_base_user_access (
  base_id uuid not null references knowledge_base(id) on delete cascade,
  user_id text not null references "user"(id) on delete cascade,
  role text not null check(role in ('reader','editor','manager')),
  primary key(base_id,user_id)
);
create index knowledge_base_user_access_user_idx on knowledge_base_user_access(user_id,base_id);
create table knowledge_base_group_access (
  base_id uuid not null references knowledge_base(id) on delete cascade,
  group_id uuid not null references enterprise_group(id) on delete cascade,
  role text not null check(role in ('reader','editor')),
  primary key(base_id,group_id)
);
-- 工作正文与不可变发布快照分开；日常保存不会消耗发布版本配额。
create table knowledge_note_content (
  document_id uuid primary key references knowledge_document(id) on delete cascade,
  content text not null check(length(content)<=100000),
  mutation_id uuid not null,
  updated_by text references "user"(id) on delete set null
);
insert into knowledge_note_content(document_id,content,mutation_id,updated_by)
select d.id,convert_from((select string_agg(s.data,''::bytea order by s.chunk_index) from knowledge_source_chunk s where s.version_id=v.id),'UTF8'),gen_random_uuid(),v.created_by
from knowledge_document d join lateral(select id,created_by from knowledge_version where document_id=d.id order by version_number desc limit 1) v on true
where d.kind='note';
