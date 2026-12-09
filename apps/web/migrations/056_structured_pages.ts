import type { MigrationBuilder } from 'node-pg-migrate'
import { createHash } from 'node:crypto'
import { pageFromMarkdown } from '@velin/contracts/page-markdown'
import { emptyPage, pagePlainText } from '@velin/contracts/page-content'

// runner 的 singleTransaction 覆盖直接参数化查询与迁移登记；失败完整回滚，不跳过坏数据。
export async function up(pgm: MigrationBuilder) {
  await pgm.db.query(`create table knowledge_page_migration_backup (
    document_id uuid primary key references knowledge_document(id) on delete cascade,
    original_title text not null, original_kind text not null, content text not null, created_at timestamptz not null default now()
  );
  insert into knowledge_page_migration_backup(document_id,original_title,original_kind,content)
    select d.id,d.title,d.kind,coalesce(n.content,'') from knowledge_document d left join knowledge_note_content n on n.document_id=d.id where d.kind in ('note','folder');
  alter table knowledge_note_content add column body jsonb, add column plain_text text;
  create table knowledge_page_snapshot (
    version_id uuid primary key references knowledge_version(id) on delete cascade,
    body jsonb not null check(jsonb_typeof(body)='object' and body->>'schemaVersion'='1')
  )`)
  const folders = await pgm.db.query(
    "select id,created_by from knowledge_document where kind='folder'",
  )
  for (const row of folders.rows) {
    await pgm.db.query(
      `insert into knowledge_note_content(document_id,content,body,plain_text,mutation_id,updated_by) values($1,'',$2::jsonb,'',gen_random_uuid(),$3)`,
      [row.id, JSON.stringify(emptyPage()), row.created_by],
    )
  }
  await pgm.db.query(
    "update knowledge_document set kind='note' where kind='folder'",
  )
  const missing = await pgm.db.query(
    "select count(*)::int as count from knowledge_document d left join knowledge_note_content n on n.document_id=d.id where d.kind='note' and n.document_id is null",
  )
  if (missing.rows[0]?.count)
    throw new Error(
      'A page body is missing; restore the source before migrating.',
    )
  const notes = await pgm.db.query(
    'select document_id,content from knowledge_note_content order by document_id',
  )
  for (const row of notes.rows) {
    const body = pageFromMarkdown(String(row.content))
    await pgm.db.query(
      'update knowledge_note_content set body=$2::jsonb,plain_text=$3 where document_id=$1',
      [row.document_id, JSON.stringify(body), pagePlainText(body)],
    )
  }
  const versions = await pgm.db.query(
    `select v.id,v.size_bytes::text,v.sha256 from knowledge_version v join knowledge_document d on d.id=v.document_id where d.kind='note' order by v.id`,
  )
  for (const row of versions.rows) {
    const source = await pgm.db.query(
      'select data from knowledge_source_chunk where version_id=$1 order by chunk_index',
      [row.id],
    )
    const bytes = Buffer.concat(
      source.rows.map((part: { data: Buffer }) => part.data),
    )
    if (
      bytes.length !== Number(row.size_bytes) ||
      createHash('sha256').update(bytes).digest('hex') !== row.sha256
    )
      throw new Error(
        'Published note source is incomplete; migration was rolled back.',
      )
    await pgm.db.query(
      'insert into knowledge_page_snapshot(version_id,body) values($1,$2::jsonb)',
      [row.id, JSON.stringify(pageFromMarkdown(bytes.toString('utf8')))],
    )
  }
  await pgm.db
    .query(`alter table knowledge_note_content alter column body set not null,alter column plain_text set not null;
    alter table knowledge_note_content add constraint knowledge_page_body_check check(jsonb_typeof(body)='object' and body->>'schemaVersion'='1');
    alter table knowledge_note_content drop column content;
    update knowledge_document set title=coalesce(nullif(regexp_replace(title,'\\.md$','','i'),''),'未命名文档') where kind='note' and exists(select 1 from knowledge_page_migration_backup b where b.document_id=knowledge_document.id and b.original_kind='note')`)
  await pgm.db
    .query(`alter table knowledge_document drop constraint knowledge_document_kind_check;
    alter table knowledge_document add constraint knowledge_document_kind_check check(kind in ('file','note'));
    create function knowledge_page_parent_guard() returns trigger language plpgsql as $guard$
    declare ancestor_depth integer; descendant_depth integer;
    begin
      if new.kind='file' and exists(select 1 from knowledge_document where parent_id=new.id) then raise exception 'Only pages can contain children'; end if;
      if new.parent_id is not null then
        if not exists(select 1 from knowledge_document where id=new.parent_id and base_id=new.base_id and kind='note') then raise exception 'The parent must be a page in the same space'; end if;
        if exists(with recursive chain as (select id,parent_id,1 as depth from knowledge_document where id=new.parent_id union all select d.id,d.parent_id,c.depth+1 from knowledge_document d join chain c on d.id=c.parent_id where c.depth<=32) select 1 from chain where id=new.id or depth>=32) then raise exception 'Page hierarchy is cyclic or too deep'; end if;
        with recursive chain as (select id,parent_id,1 as depth from knowledge_document where id=new.parent_id union all select d.id,d.parent_id,c.depth+1 from knowledge_document d join chain c on d.id=c.parent_id where c.depth<32) select coalesce(max(depth),0) into ancestor_depth from chain;
      else ancestor_depth:=0; end if;
      with recursive children as (select new.id as id,1 as depth union all select d.id,c.depth+1 from knowledge_document d join children c on d.parent_id=c.id where c.depth<=32) select max(depth) into descendant_depth from children;
      if ancestor_depth+descendant_depth>32 then raise exception 'Page hierarchy is too deep'; end if;
      return new;
    end $guard$;
    create trigger knowledge_page_parent_guard before insert or update of parent_id,base_id,kind on knowledge_document for each row execute function knowledge_page_parent_guard()`)
}
export async function down(pgm: MigrationBuilder) {
  const result = await pgm.db.query(
    'select exists(select 1 from knowledge_note_content) as occupied',
  )
  if (result.rows[0]?.occupied)
    throw new Error(
      'Export structured pages before rolling back; Markdown cannot preserve all page attributes.',
    )
  await pgm.db
    .query(`drop trigger knowledge_page_parent_guard on knowledge_document; drop function knowledge_page_parent_guard();
    alter table knowledge_document drop constraint knowledge_document_kind_check;
    alter table knowledge_document add constraint knowledge_document_kind_check check(kind in ('file','note','folder'));
    drop table knowledge_page_snapshot; drop table knowledge_page_migration_backup;
    alter table knowledge_note_content drop column body,drop column plain_text;
    alter table knowledge_note_content add column content text not null check(length(content)<=100000)`)
}
