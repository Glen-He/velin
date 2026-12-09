-- 页面媒体随文档生命周期保存；图片、视频与文件共用同一张资产表，权限仍按所属空间校验。
create table knowledge_asset (
  id uuid primary key,
  user_id text not null references "user"(id) on delete cascade,
  base_id uuid not null references knowledge_base(id) on delete cascade,
  document_id uuid not null references knowledge_document(id) on delete cascade,
  kind text not null check(kind in ('image','video','file')),
  name text not null check(length(name) between 1 and 200),
  mime_type text not null check(length(mime_type) between 1 and 100),
  size_bytes bigint not null check(
    size_bytes > 0 and (
      (kind='image' and size_bytes<=5242880)
      or (kind<>'image' and size_bytes<=52428800)
    )
  ),
  sha256 text not null check(sha256 ~ '^[0-9a-f]{64}$'),
  data bytea not null check(octet_length(data)=size_bytes),
  created_at timestamptz not null default now()
);
create index knowledge_asset_document_idx on knowledge_asset(document_id,created_at,id);
create index knowledge_asset_base_idx on knowledge_asset(base_id,created_at,id);
