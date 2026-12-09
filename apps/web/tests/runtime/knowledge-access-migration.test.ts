import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { Pool } from 'pg'

const databaseUrl = process.env.VELIN_TEST_DATABASE_URL
if (databaseUrl) assert.match(new URL(databaseUrl).pathname, /^\/velin_.*test$/)
test(
  'unified access migration preserves old read grants and explicit edit roles before removing the old table',
  { skip: !databaseUrl },
  async () => {
    const pool = new Pool({ connectionString: databaseUrl }),
      client = await pool.connect()
    const schema = 'access_migration_' + crypto.randomUUID().replaceAll('-', '')
    try {
      await client.query('begin')
      await client.query(`create schema "${schema}"`)
      await client.query(`set local search_path to "${schema}",public`)
      await client.query(`create table "user"(id text primary key);
      create table enterprise_group(id uuid primary key);
      create table knowledge_base(id uuid primary key,name text,owner_user_id text references "user"(id));
      create unique index knowledge_legacy_base_name_idx on knowledge_base(name) where owner_user_id is null;
      create table knowledge_base_group(base_id uuid references knowledge_base(id),group_id uuid references enterprise_group(id),primary key(base_id,group_id));
      create table knowledge_base_group_access(base_id uuid references knowledge_base(id),group_id uuid references enterprise_group(id),role text not null,primary key(base_id,group_id));`)
      const baseId = crypto.randomUUID(),
        groupIds = Array.from({ length: 3 }, () => crypto.randomUUID())
      await client.query('insert into knowledge_base(id) values($1)', [baseId])
      await client.query(
        'insert into enterprise_group select unnest($1::uuid[])',
        [groupIds],
      )
      await client.query(
        'insert into knowledge_base_group select $1,unnest($2::uuid[])',
        [baseId, groupIds.slice(0, 2)],
      )
      await client.query(
        "insert into knowledge_base_group_access select $1,unnest($2::uuid[]),'editor'",
        [baseId, groupIds.slice(1)],
      )
      await client.query(
        await readFile(
          new URL(
            '../../migrations/059_unified_knowledge_access.up.sql',
            import.meta.url,
          ),
          'utf8',
        ),
      )
      const grants = await client.query(
        'select group_id,role from knowledge_base_group_access order by group_id',
      )
      assert.deepEqual(
        grants.rows,
        groupIds
          .map((id, index) => ({
            group_id: id,
            role: index === 0 ? 'reader' : 'editor',
          }))
          .sort((left, right) => left.group_id.localeCompare(right.group_id)),
      )
      assert.equal(
        (
          await client.query('select to_regclass($1) as name', [
            `${schema}.knowledge_base_group`,
          ])
        ).rows[0].name,
        null,
      )
      assert.ok(
        (
          await client.query('select to_regclass($1) as name', [
            `${schema}.knowledge_company_base_name_idx`,
          ])
        ).rows[0].name,
      )
    } finally {
      await client.query('rollback')
      client.release()
      await pool.end()
    }
  },
)
