create table enterprise_state (
  id boolean primary key default true check (id),
  revision bigint not null default 1 check (revision > 0)
);
insert into enterprise_state default values;
create table enterprise_member (
  user_id text primary key references "user"(id) on delete cascade,
  role text not null check (role in ('admin','member')),
  enabled boolean not null default true,
  updated_at timestamptz not null default now()
);
create table enterprise_group (
  id uuid primary key,
  name text not null unique check (length(name) between 1 and 80)
);
create table enterprise_group_member (
  group_id uuid not null references enterprise_group(id) on delete cascade,
  user_id text not null references enterprise_member(user_id) on delete cascade,
  primary key (group_id,user_id)
);
create index enterprise_group_member_user_idx on enterprise_group_member(user_id,group_id);
create table enterprise_audit (
  id bigint generated always as identity primary key,
  actor_id text,
  action text not null,
  target_id text not null,
  revision bigint not null,
  created_at timestamptz not null default now()
);
create table knowledge_document (
  id uuid primary key,
  title text not null check (length(title) between 1 and 200),
  current_version_id uuid,
  revision bigint not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table knowledge_version (
  id uuid primary key,
  document_id uuid not null references knowledge_document(id) on delete cascade,
  version_number int not null check (version_number > 0),
  name text not null,
  mime_type text not null,
  size_bytes bigint not null check (size_bytes > 0 and size_bytes <= 52428800),
  sha256 text not null,
  extraction_status text not null check (extraction_status in ('complete','partial','unknown')),
  created_by text references "user"(id) on delete set null,
  staging_id uuid not null unique,
  created_at timestamptz not null default now(),
  unique(document_id,version_number),
  unique(document_id,id)
);
alter table knowledge_document add constraint knowledge_current_version_fk
  foreign key(id,current_version_id) references knowledge_version(document_id,id);
create table knowledge_document_group (
  document_id uuid not null references knowledge_document(id) on delete cascade,
  group_id uuid not null references enterprise_group(id) on delete cascade,
  primary key(document_id,group_id)
);
create table knowledge_source_chunk (
  version_id uuid not null references knowledge_version(id) on delete cascade,
  chunk_index int not null check (chunk_index >= 0),
  data bytea not null,
  primary key(version_id,chunk_index)
);
create table knowledge_chunk (
  id uuid primary key,
  version_id uuid not null references knowledge_version(id) on delete cascade,
  position int not null,
  page int,
  content text not null,
  terms text[] not null,
  unique(version_id,position)
);
create index knowledge_chunk_terms_idx on knowledge_chunk using gin(terms);
alter table chat_attachment add column purpose text not null default 'chat' check (purpose in ('chat','knowledge'));
alter table chat_conversation add column knowledge_revision bigint;
alter table chat_message add column knowledge_revision bigint;
alter table chat_branch_message add column knowledge_revision bigint;

-- 全局资料版本使权限变更后的旧回答及其派生内容保守失效；个人消息不受影响。
create function knowledge_message_visible(source_revision bigint, source_user_id text) returns boolean
language sql stable as $$
  select source_revision is null or (
    source_revision = (select revision from enterprise_state where id)
    and exists (select 1 from enterprise_member m join "user" u on u.id=m.user_id
      where m.user_id=source_user_id and m.enabled and u.disabled_at is null)
  )
$$;
create view chat_context_message as
  select * from chat_message where knowledge_message_visible(knowledge_revision,user_id);

update chat_message set context_metadata=context_metadata || '{"knowledgeSources":[]}'::jsonb
  where jsonb_typeof(context_metadata)='object';
update chat_branch_message set context_metadata=context_metadata || '{"knowledgeSources":[]}'::jsonb
  where jsonb_typeof(context_metadata)='object';
