import 'server-only'
import type { PoolClient } from 'pg'
import type { EnterpriseSnapshot } from '@velin/contracts/knowledge'
import { knowledgePolicy } from '@velin/contracts/knowledge'
import { UserFacingError } from '@velin/contracts/error-copy'
import { databasePool } from '../database/connection'

export class EnterpriseError extends UserFacingError {
  constructor(
    message: string,
    readonly status: number = 403,
    readonly code?: string,
  ) {
    super(message)
  }
}
export type EnterpriseDatabase = Pick<PoolClient, 'query'>
export async function requireEnterpriseAdmin(
  userId: string,
  database: EnterpriseDatabase = databasePool,
) {
  const result = await database.query(
    `select 1 from enterprise_member m join "user" u on u.id=m.user_id where m.user_id=$1 and m.enabled and m.role='admin' and u.disabled_at is null and u."emailVerified"`,
    [userId],
  )
  if (!result.rowCount) throw new EnterpriseError('需要公司管理员权限。')
}
export async function enterpriseRevision(
  database: EnterpriseDatabase = databasePool,
  lock = false,
) {
  const result = await database.query<{ revision: string }>(
    `select revision::text from enterprise_state where id${lock ? ' for share' : ''}`,
  )
  return result.rows[0].revision
}
export async function knowledgeRevisionActive(
  userId: string,
  revision: string,
  database: EnterpriseDatabase = databasePool,
) {
  const result = await database.query<{ valid: boolean }>(
    'select knowledge_message_visible($1::bigint,$2) as valid',
    [revision, userId],
  )
  return result.rows[0].valid
}
export async function changeEnterpriseState(
  client: PoolClient,
  actorId: string,
  action: string,
  targetId: string,
) {
  const result = await client.query<{ revision: string }>(
    'update enterprise_state set revision=revision+1 where id returning revision::text',
  )
  // 清除受公司资料影响的摘要，并以对话修订号阻止旧后台任务写回。
  await client.query(
    'update chat_conversation set context_revision=context_revision+1 where knowledge_revision is not null',
  )
  await client.query(
    'delete from chat_context_summary where conversation_id in (select id from chat_conversation where knowledge_revision is not null)',
  )
  await client.query(
    'insert into enterprise_audit(actor_id,action,target_id,revision) values($1,$2,$3,$4)',
    [actorId, action, targetId, result.rows[0].revision],
  )
}
export async function enterpriseMutation<T>(
  userId: string,
  task: (client: PoolClient, revision: string) => Promise<T>,
) {
  const client = await databasePool.connect()
  try {
    await client.query('begin')
    await client.query('select id from "user" where id=$1 for update', [userId])
    const state = await client.query<{ revision: string }>(
      'select revision::text from enterprise_state where id for update',
    )
    await requireEnterpriseAdmin(userId, client)
    const result = await task(client, state.rows[0].revision)
    await client.query('commit')
    return result
  } catch (error) {
    await client.query('rollback').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}
export function requireRevision(actual: string, expected: string) {
  if (actual !== expected)
    throw new EnterpriseError(
      '内容已被其他管理员修改，请核对最新版本后再试。',
      409,
      'revision_conflict',
    )
}
export async function readEnterprise(
  userId: string,
): Promise<EnterpriseSnapshot> {
  const client = await databasePool.connect()
  try {
    await client.query('begin isolation level repeatable read read only')
    await requireEnterpriseAdmin(userId, client)
    const revision = await enterpriseRevision(client)
    const groups = await client.query<{ id: string; name: string }>(
      'select id::text,name from enterprise_group order by name limit 100',
    )
    const members = await client.query<
      EnterpriseSnapshot['members'][number]
    >(`select m.user_id as "userId",u.email,u.name,m.role,m.enabled,
      coalesce((select array_agg(group_id::text order by group_id) from enterprise_group_member where user_id=m.user_id),'{}') as "groupIds"
      from enterprise_member m join "user" u on u.id=m.user_id order by u.email limit 2000`)
    await client.query('commit')
    return { revision, groups: groups.rows, members: members.rows }
  } catch (error) {
    await client.query('rollback').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}
export async function validateGroups(
  client: EnterpriseDatabase,
  groupIds: string[],
) {
  const result = await client.query(
    'select id from enterprise_group where id=any($1::uuid[])',
    [groupIds],
  )
  if (result.rowCount !== new Set(groupIds).size)
    throw new EnterpriseError('权限组已变化，请刷新后重新选择。', 409)
}
export async function saveEnterpriseGroup(
  userId: string,
  input: { id: string; name: string; expectedRevision: string },
) {
  await enterpriseMutation(userId, async (client, revision) => {
    const existing = await client.query<{ name: string }>(
      'select name from enterprise_group where id=$1',
      [input.id],
    )
    if (existing.rows[0]?.name === input.name) return
    requireRevision(revision, input.expectedRevision)
    const groups = await client.query<{ count: number }>(
      'select count(*)::int as count from enterprise_group',
    )
    if (groups.rows[0].count >= knowledgePolicy.groups)
      throw new EnterpriseError('权限组数量已达到上限。', 409)
    const duplicate = await client.query(
      'select 1 from enterprise_group where name=$1',
      [input.name],
    )
    if (duplicate.rowCount || existing.rowCount)
      throw new EnterpriseError('权限组已经存在，请刷新后核对。', 409)
    await client.query('insert into enterprise_group(id,name) values($1,$2)', [
      input.id,
      input.name,
    ])
    await changeEnterpriseState(client, userId, 'group.created', input.id)
  })
}
export async function saveEnterpriseMember(
  userId: string,
  input: {
    email: string
    role: 'admin' | 'member'
    enabled: boolean
    groupIds: string[]
    expectedRevision: string
  },
) {
  await enterpriseMutation(userId, async (client, revision) => {
    const target = await client.query<{ id: string }>(
      `select id from "user" where lower(email)=$1 and (not $2::boolean or ("emailVerified" and disabled_at is null))`,
      [input.email, input.enabled],
    )
    const targetId = target.rows[0]?.id
    if (target.rows.length > 1)
      throw new EnterpriseError(
        '邮箱对应多个账号，请联系运维核对后再授权。',
        409,
      )
    if (!targetId)
      throw new EnterpriseError(
        '请先让员工完成注册和邮箱验证，并确认账号未停用。',
        400,
      )
    const existing = await client.query<{
      role: string
      enabled: boolean
      groups: string[]
    }>(
      `select role,enabled,coalesce((select array_agg(group_id::text order by group_id) from enterprise_group_member where user_id=$1),'{}') as groups from enterprise_member where user_id=$1`,
      [targetId],
    )
    const row = existing.rows[0]
    const groups = [...input.groupIds].sort()
    if (
      row?.role === input.role &&
      row.enabled === input.enabled &&
      JSON.stringify(row.groups) === JSON.stringify(groups)
    )
      return
    requireRevision(revision, input.expectedRevision)
    await validateGroups(client, groups)
    if (
      row?.role === 'admin' &&
      row.enabled &&
      (!input.enabled || input.role !== 'admin')
    ) {
      const others = await client.query(
        `select 1 from enterprise_member m join "user" u on u.id=m.user_id where m.role='admin' and m.enabled and u.disabled_at is null and u."emailVerified" and m.user_id<>$1`,
        [targetId],
      )
      if (!others.rowCount)
        throw new EnterpriseError('至少保留一位可用的公司管理员。', 409)
    }
    if (!row) {
      const count = await client.query<{ count: number }>(
        'select count(*)::int as count from enterprise_member',
      )
      if (count.rows[0].count >= knowledgePolicy.members)
        throw new EnterpriseError('公司成员数量已达到上限。', 409)
    }
    await client.query(
      'insert into enterprise_member(user_id,role,enabled) values($1,$2,$3) on conflict(user_id) do update set role=excluded.role,enabled=excluded.enabled,updated_at=now()',
      [targetId, input.role, input.enabled],
    )
    await client.query('delete from enterprise_group_member where user_id=$1', [
      targetId,
    ])
    await client.query(
      'insert into enterprise_group_member(user_id,group_id) select $1,unnest($2::uuid[])',
      [targetId, groups],
    )
    await changeEnterpriseState(client, userId, 'member.updated', targetId)
  })
}
