create table knowledge_base (
  id uuid primary key,
  name text not null unique check (length(name) between 1 and 80),
  description text not null default '' check (length(description) <= 1000),
  archived boolean not null default false,
  revision bigint not null default 1 check (revision > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table knowledge_base_group (
  base_id uuid not null references knowledge_base(id) on delete cascade,
  group_id uuid not null references enterprise_group(id) on delete cascade,
  primary key(base_id,group_id)
);
create index knowledge_base_group_group_idx on knowledge_base_group(group_id,base_id);
alter table knowledge_document add column base_id uuid references knowledge_base(id);

-- 按完全相同的旧授权集合分库；不能把不同文件的权限取并集，导致访问范围扩大。
create temporary table knowledge_base_migration on commit drop as
with assignments as (
  select d.id,coalesce(array_agg(g.group_id order by g.group_id)
    filter(where g.group_id is not null),'{}'::uuid[]) as group_ids
  from knowledge_document d left join knowledge_document_group g on g.document_id=d.id group by d.id
), scopes as (select distinct group_ids from assignments), bases as (
  select gen_random_uuid() as id,group_ids,row_number() over(order by group_ids) as position,count(*) over() as total from scopes
)
select a.id as document_id,b.id as base_id,b.group_ids,b.position,b.total
from assignments a join bases b using(group_ids);
insert into knowledge_base(id,name,description)
  select distinct base_id,case when total=1 then '公司知识库' else '历史知识库 '||position end,
    '由原有公司文件迁入，保留原权限范围。' from knowledge_base_migration;
insert into knowledge_base_group(base_id,group_id)
  select distinct base_id,unnest(group_ids) from knowledge_base_migration;
update knowledge_document d set base_id=m.base_id from knowledge_base_migration m where d.id=m.document_id;
alter table knowledge_document alter column base_id set not null;
create index knowledge_document_base_idx on knowledge_document(base_id,created_at desc,id desc);
drop table knowledge_document_group;
