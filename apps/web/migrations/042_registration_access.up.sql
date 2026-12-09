create table registration_access (
  email text primary key check (email = lower(btrim(email)) and length(email) between 3 and 254),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table registration_access_audit (
  id bigint generated always as identity primary key,
  email text not null,
  action text not null check (action in ('allow', 'revoke')),
  actor text not null,
  expires_at timestamptz,
  created_at timestamptz not null default now()
);

create index registration_access_audit_created_idx on registration_access_audit(created_at);
