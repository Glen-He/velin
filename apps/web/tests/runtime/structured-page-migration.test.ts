import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { MigrationBuilder } from 'node-pg-migrate'
import type { QueryConfig } from 'pg'
import { pageContentSchema, pagePlainText } from '@velin/contracts/page-content'
import { up, down } from '../../migrations/056_structured_pages'

const databaseUrl = process.env.VELIN_TEST_DATABASE_URL
if (databaseUrl) {
  if (!new URL(databaseUrl).pathname.endsWith('_test'))
    throw new Error('An isolated test database is required.')
  process.env.DATABASE_URL = databaseUrl
}
test(
  'structured page migration preserves hierarchy, raw sources, snapshots and rollback safety',
  { skip: !databaseUrl },
  async () => {
    const { databasePool } = await import('../../src/lib/database/connection')
    const client = await databasePool.connect()
    const schema = 'page_migration_' + crypto.randomUUID().replaceAll('-', '')
    const parent = crypto.randomUUID(),
      child = crypto.randomUUID(),
      version = crypto.randomUUID(),
      base = crypto.randomUUID()
    const source =
      '# 中文标题\n\n**重要正文**\n\n- [x] 项目检查\n\n|事项|状态|\n|---|---|\n|迁移|完成|'
    const bytes = Buffer.from(source)
    try {
      await client.query('begin')
      await client.query(`create schema "${schema}";set local search_path to "${schema}",public;
      create table knowledge_document (like public.knowledge_document including all);
      alter table knowledge_document drop constraint knowledge_document_kind_check;
      alter table knowledge_document add constraint knowledge_document_kind_check check(kind in ('file','note','folder'));
      create table knowledge_version (like public.knowledge_version including all);
      create table knowledge_source_chunk (like public.knowledge_source_chunk including all);
      create table knowledge_note_content(document_id uuid primary key references knowledge_document(id),content text not null,mutation_id uuid not null,updated_by text)`)
      await client.query(
        "insert into knowledge_document(id,base_id,title,kind,parent_id) values($1,$3,'项目资料','folder',null),($2,$3,'会议.md','note',$1)",
        [parent, child, base],
      )
      await client.query(
        'insert into knowledge_note_content(document_id,content,mutation_id) values($1,$2,$3)',
        [child, source, crypto.randomUUID()],
      )
      await client.query(
        "insert into knowledge_version(id,document_id,version_number,name,mime_type,size_bytes,sha256,extraction_status,created_by) values($1,$2,1,'会议.md','text/plain',$3,$4,'complete','migration-fixture')",
        [version, child, bytes.length, 'corrupt'],
      )
      await client.query(
        'insert into knowledge_source_chunk(version_id,chunk_index,data) values($1,0,$2)',
        [version, bytes],
      )
      const connection = {
        query: client.query.bind(client),
        select: async (query: string | QueryConfig, values?: unknown[]) =>
          (await client.query(query, values)).rows,
      }
      const builder = new MigrationBuilder(connection, undefined, false, {
        info() {},
        warn() {},
        error() {},
      })
      await client.query('savepoint migration_attempt')
      await assert.rejects(up(builder), /source is incomplete/)
      await client.query('rollback to savepoint migration_attempt')
      assert.equal(
        (
          await client.query(
            'select content from knowledge_note_content where document_id=$1',
            [child],
          )
        ).rows[0].content,
        source,
      )
      assert.equal(
        (
          await client.query(
            'select kind from knowledge_document where id=$1',
            [parent],
          )
        ).rows[0].kind,
        'folder',
      )
      await client.query('update knowledge_version set sha256=$2 where id=$1', [
        version,
        createHash('sha256').update(bytes).digest('hex'),
      ])
      await up(builder)
      await client.query(
        await readFile(
          new URL('../../migrations/057_page_titles.up.sql', import.meta.url),
          'utf8',
        ),
      )
      const rows = await client.query<{
        id: string
        kind: string
        parent_id: string | null
        title: string
        body: unknown
        plain_text: string
      }>(
        'select d.id,d.kind,d.parent_id,d.title,n.body,n.plain_text from knowledge_document d join knowledge_note_content n on n.document_id=d.id order by d.id',
      )
      assert.equal(rows.rows.length, 2)
      const childRow = rows.rows.find((row) => row.id === child)!,
        parentRow = rows.rows.find((row) => row.id === parent)!
      assert.equal(parentRow.kind, 'note')
      assert.equal(parentRow.title, '项目资料')
      assert.equal(pagePlainText(pageContentSchema.parse(parentRow.body)), '')
      assert.equal(childRow.title, '会议')
      assert.equal(childRow.parent_id, parent)
      assert.match(
        pagePlainText(pageContentSchema.parse(childRow.body)),
        /重要正文/,
      )
      assert.equal(
        childRow.plain_text,
        pagePlainText(pageContentSchema.parse(childRow.body)),
      )
      assert.equal(
        (
          await client.query(
            'select content from knowledge_page_migration_backup where document_id=$1',
            [child],
          )
        ).rows[0].content,
        source,
      )
      assert.equal(
        (
          await client.query(
            'select data from knowledge_source_chunk where version_id=$1',
            [version],
          )
        ).rows[0].data.equals(bytes),
        true,
      )
      const snapshot = (
        await client.query(
          'select body from knowledge_page_snapshot where version_id=$1',
          [version],
        )
      ).rows[0].body as unknown
      assert.equal(pageContentSchema.safeParse(snapshot).success, true)
      await assert.rejects(down(builder), /Export structured pages/)
      await client.query('savepoint hierarchy_attempt')
      await assert.rejects(
        client.query('update knowledge_document set parent_id=$2 where id=$1', [
          parent,
          child,
        ]),
        /cyclic/,
      )
      await client.query('rollback to savepoint hierarchy_attempt')
      assert.equal(
        (
          await client.query(
            'select parent_id from knowledge_document where id=$1',
            [parent],
          )
        ).rows[0].parent_id,
        null,
      )
    } finally {
      await client.query('rollback')
      client.release()
      await databasePool.end()
    }
  },
)
