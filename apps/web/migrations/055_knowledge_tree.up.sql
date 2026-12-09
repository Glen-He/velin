alter table knowledge_document drop constraint knowledge_document_kind_check;
alter table knowledge_document add constraint knowledge_document_kind_check check(kind in ('file','note','folder'));
alter table knowledge_document add column parent_id uuid;
alter table knowledge_document add column created_by text references "user"(id) on delete set null;
alter table knowledge_document add constraint knowledge_document_base_identity unique(base_id,id);
alter table knowledge_document add constraint knowledge_document_parent_fk foreign key(base_id,parent_id) references knowledge_document(base_id,id) on delete restrict;
alter table knowledge_document add constraint knowledge_document_not_own_parent check(parent_id is distinct from id);
create index knowledge_document_parent_idx on knowledge_document(base_id,parent_id,created_at desc,id desc);
create table knowledge_recent (
  user_id text not null references "user"(id) on delete cascade,
  document_id uuid not null references knowledge_document(id) on delete cascade,
  visited_at timestamptz not null default now(),
  primary key(user_id,document_id)
);
create index knowledge_recent_user_time_idx on knowledge_recent(user_id,visited_at desc,document_id);
