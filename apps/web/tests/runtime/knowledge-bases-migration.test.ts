import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { Pool } from 'pg'

const databaseUrl = process.env.VELIN_TEST_DATABASE_URL
if (databaseUrl) assert.match(new URL(databaseUrl).pathname, /^\/velin_.*test$/)

test(
  'base migration preserves each document access set and rollback restores assignments',
  { skip: !databaseUrl },
  async () => {
    const pool = new Pool({ connectionString: databaseUrl })
    const client = await pool.connect()
    const schema = `base_migration_${crypto.randomUUID().replaceAll('-', '')}`
    try {
      await client.query('begin')
      await client.query(`create schema "${schema}"`)
      await client.query(`set local search_path to "${schema}",public`)
      await client.query(`create table enterprise_group(id uuid primary key);
      create table knowledge_document(id uuid primary key,title text,current_version_id uuid,revision bigint default 1,created_at timestamptz default now(),updated_at timestamptz default now());
      create table knowledge_document_group(document_id uuid references knowledge_document(id),group_id uuid references enterprise_group(id));`)
      const groups = [crypto.randomUUID(), crypto.randomUUID()]
      const documents = Array.from({ length: 4 }, () => crypto.randomUUID())
      await client.query(
        'insert into enterprise_group select unnest($1::uuid[])',
        [groups],
      )
      await client.query(
        "insert into knowledge_document(id,title) select unnest($1::uuid[]),'迁移资料'",
        [documents],
      )
      for (const [documentId, grants] of [
        [documents[0], [groups[0]]],
        [documents[1], [groups[1]]],
        [documents[2], [groups[0]]],
        [documents[3], []],
      ] as const) {
        await client.query(
          'insert into knowledge_document_group select $1,unnest($2::uuid[])',
          [documentId, grants],
        )
      }
      const expected = await client.query(
        'select document_id::text,group_id::text from knowledge_document_group order by document_id,group_id',
      )
      await client.query(
        await readFile(
          new URL(
            '../../migrations/052_knowledge_bases.up.sql',
            import.meta.url,
          ),
          'utf8',
        ),
      )
      const actual = await client.query(
        'select d.id::text as document_id,g.group_id::text from knowledge_document d join knowledge_base_group g on g.base_id=d.base_id order by d.id,g.group_id',
      )
      assert.deepEqual(actual.rows, expected.rows)
      assert.equal(
        (await client.query('select 1 from knowledge_base')).rowCount,
        3,
      )
      assert.equal(
        (
          await client.query(
            'select count(distinct base_id)::int as count from knowledge_document where id=any($1::uuid[])',
            [[documents[0], documents[2]]],
          )
        ).rows[0].count,
        1,
      )
      assert.equal(
        (
          await client.query(
            'select 1 from knowledge_document where base_id is null',
          )
        ).rowCount,
        0,
      )
      await client.query(
        'update knowledge_document set current_version_id=gen_random_uuid()',
      )
      await client.query(
        'update knowledge_base set archived=true where id=(select base_id from knowledge_document where id=$1)',
        [documents[0]],
      )
      await client.query(
        await readFile(
          new URL(
            '../../migrations/052_knowledge_bases.down.sql',
            import.meta.url,
          ),
          'utf8',
        ),
      )
      assert.equal(
        (
          await client.query(
            'select 1 from knowledge_document where id=any($1::uuid[]) and current_version_id is not null',
            [[documents[0], documents[2]]],
          )
        ).rowCount,
        0,
      )
      assert.equal(
        (
          await client.query(
            'select 1 from knowledge_document where id=$1 and current_version_id is not null',
            [documents[1]],
          )
        ).rowCount,
        1,
      )
      assert.deepEqual(
        (
          await client.query(
            'select document_id::text,group_id::text from knowledge_document_group order by document_id,group_id',
          )
        ).rows,
        expected.rows,
      )
    } finally {
      await client.query('rollback')
      client.release()
      await pool.end()
    }
  },
)

test(
  'note migration preserves file versions and refuses to roll back while notes exist',
  { skip: !databaseUrl },
  async () => {
    const pool = new Pool({ connectionString: databaseUrl })
    const client = await pool.connect()
    const schema = `note_migration_${crypto.randomUUID().replaceAll('-', '')}`
    const fileId = crypto.randomUUID(),
      noteId = crypto.randomUUID(),
      stagingId = crypto.randomUUID()
    try {
      await client.query('begin')
      await client.query(`create schema "${schema}"`)
      await client.query(`set local search_path to "${schema}",public`)
      await client.query(
        'create table knowledge_document(id uuid primary key); create table knowledge_version(id uuid primary key,staging_id uuid not null)',
      )
      await client.query('insert into knowledge_document(id) values($1)', [
        fileId,
      ])
      await client.query(
        'insert into knowledge_version(id,staging_id) values($1,$2)',
        [fileId, stagingId],
      )
      const up = await readFile(
        new URL('../../migrations/053_knowledge_notes.up.sql', import.meta.url),
        'utf8',
      )
      const down = await readFile(
        new URL(
          '../../migrations/053_knowledge_notes.down.sql',
          import.meta.url,
        ),
        'utf8',
      )
      await client.query(up)
      assert.equal(
        (
          await client.query(
            'select kind from knowledge_document where id=$1',
            [fileId],
          )
        ).rows[0].kind,
        'file',
      )
      await client.query(
        "insert into knowledge_document(id,kind) values($1,'note')",
        [noteId],
      )
      await client.query(
        'insert into knowledge_version(id,staging_id) values($1,null)',
        [noteId],
      )
      await client.query('savepoint rollback_guard')
      await assert.rejects(
        client.query(down),
        /Export and migrate knowledge notes/,
      )
      await client.query('rollback to savepoint rollback_guard')
      assert.equal(
        (
          await client.query(
            "select 1 from knowledge_document where id=$1 and kind='note'",
            [noteId],
          )
        ).rowCount,
        1,
      )
      await client.query('delete from knowledge_version where id=$1', [noteId])
      await client.query('delete from knowledge_document where id=$1', [noteId])
      await client.query(down)
      assert.equal(
        (
          await client.query(
            'select staging_id from knowledge_version where id=$1',
            [fileId],
          )
        ).rows[0].staging_id,
        stagingId,
      )
      assert.equal(
        (
          await client.query(
            "select 1 from information_schema.columns where table_schema=$1 and table_name='knowledge_document' and column_name='kind'",
            [schema],
          )
        ).rowCount,
        0,
      )
    } finally {
      await client.query('rollback')
      client.release()
      await pool.end()
    }
  },
)
