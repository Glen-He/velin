create table attachment_upload_lease (
  id uuid primary key,
  user_id text not null references "user"(id) on delete cascade,
  size_bytes bigint not null check (size_bytes > 0 and size_bytes <= 536870912),
  attachment_id uuid unique references chat_attachment(id) on delete set null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index attachment_upload_lease_owner_idx on attachment_upload_lease(user_id, expires_at);
create index attachment_upload_lease_expiry_idx on attachment_upload_lease(expires_at);
