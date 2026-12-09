import { Pool } from 'pg'
import { userInfo } from 'node:os'
import { knowledgePolicy } from '@velin/contracts/knowledge'
import { config } from '../src/lib/config'
import { assertDatabaseSchema } from '../src/lib/database/schema'
import { changeEnterpriseState } from '../src/lib/enterprise/access'

const userId = process.argv[2]
if (!userId || process.argv.length !== 3)
  throw new Error('Usage: enterprise:admin USER_ID')
const pool = new Pool({ connectionString: config.databaseUrl, max: 1 })
const client = await pool.connect()
try {
  await assertDatabaseSchema(client)
  await client.query('begin')
  await client.query('select id from "user" where id=$1 for update', [userId])
  await client.query(
    'select revision from enterprise_state where id for update',
  )
  const user = await client.query(
    'select id from "user" where id=$1 and "emailVerified" and disabled_at is null',
    [userId],
  )
  if (!user.rowCount)
    throw new Error('A verified, enabled account is required.')
  const existing = await client.query<{ role: string; enabled: boolean }>(
    'select role,enabled from enterprise_member where user_id=$1',
    [userId],
  )
  if (!existing.rowCount) {
    const count = await client.query<{ count: number }>(
      'select count(*)::int as count from enterprise_member',
    )
    if (count.rows[0].count >= knowledgePolicy.members)
      throw new Error(
        'Member capacity reached; choose an existing verified member.',
      )
  }
  if (existing.rows[0]?.role !== 'admin' || !existing.rows[0].enabled) {
    await client.query(
      `insert into enterprise_member(user_id,role,enabled) values($1,'admin',true) on conflict(user_id) do update set role='admin',enabled=true,updated_at=now()`,
      [userId],
    )
    await changeEnterpriseState(
      client,
      `operator:${userInfo().username}`,
      'admin.bootstrapped',
      userId,
    )
  }
  await client.query('commit')
  process.stdout.write('Enterprise administrator is ready.\n')
} catch (error) {
  await client.query('rollback').catch(() => {})
  throw error
} finally {
  client.release()
  await pool.end()
}
