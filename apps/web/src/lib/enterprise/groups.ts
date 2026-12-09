import 'server-only'
import type {
  EnterpriseGroupDetails,
  EnterpriseGroupUpdate,
} from '@velin/contracts/knowledge'
import { databasePool } from '../database/connection'
import {
  EnterpriseError,
  requireEnterpriseAdmin,
  enterpriseRevision,
  enterpriseMutation,
  requireRevision,
  changeEnterpriseState,
} from './access'

export async function readEnterpriseGroup(
  userId: string,
  groupId: string,
): Promise<EnterpriseGroupDetails> {
  const client = await databasePool.connect()
  try {
    await client.query('begin isolation level repeatable read read only')
    await requireEnterpriseAdmin(userId, client)
    const group = await client.query<{ id: string; name: string }>(
      'select id::text,name from enterprise_group where id=$1',
      [groupId],
    )
    if (!group.rowCount)
      throw new EnterpriseError('权限组不存在或已删除。', 404)
    const revision = await enterpriseRevision(client)
    const members = await client.query<
      EnterpriseGroupDetails['members'][number]
    >(
      `select m.user_id as "userId",u.name,u.email,(m.enabled and u.disabled_at is null and u."emailVerified") as enabled,
        exists(select 1 from enterprise_group_member g where g.group_id=$1 and g.user_id=m.user_id) as assigned
       from enterprise_member m join "user" u on u.id=m.user_id order by u.email`,
      [groupId],
    )
    const bases = await client.query<EnterpriseGroupDetails['bases'][number]>(
      `select d.id::text,d.name,(d.archived) as archived,
        (select role from knowledge_base_group_access g where g.group_id=$1 and g.base_id=d.id) as role
       from knowledge_base d where d.owner_user_id is null order by d.name,d.id`,
      [groupId],
    )
    await client.query('commit')
    return {
      ...group.rows[0],
      revision,
      members: members.rows,
      bases: bases.rows,
    }
  } catch (error) {
    await client.query('rollback').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}

export async function updateEnterpriseGroup(
  userId: string,
  groupId: string,
  input: EnterpriseGroupUpdate,
) {
  await enterpriseMutation(userId, async (client, revision) => {
    const current = await client.query<{
      name: string
      memberIds: string[]
      baseGrants: EnterpriseGroupUpdate['baseGrants']
    }>(
      `select name,
        coalesce((select array_agg(user_id order by user_id) from enterprise_group_member where group_id=$1),'{}') as "memberIds",
        coalesce((select jsonb_agg(jsonb_build_object('baseId',base_id,'role',role) order by base_id) from knowledge_base_group_access where group_id=$1 and base_id in(select id from knowledge_base where owner_user_id is null)),'[]') as "baseGrants"
       from enterprise_group where id=$1`,
      [groupId],
    )
    const group = current.rows[0]
    if (!group) throw new EnterpriseError('权限组不存在或已删除。', 404)
    const members = [...input.memberIds].sort()
    const grants = [...input.baseGrants].sort((left, right) =>
      left.baseId.localeCompare(right.baseId),
    )
    const bases = grants.map((grant) => grant.baseId)
    if (
      group.name === input.name &&
      JSON.stringify([...group.memberIds].sort()) === JSON.stringify(members) &&
      JSON.stringify(
        group.baseGrants.map((grant) => [grant.baseId, grant.role]),
      ) === JSON.stringify(grants.map((grant) => [grant.baseId, grant.role]))
    )
      return
    requireRevision(revision, input.expectedRevision)
    const duplicate = await client.query(
      'select 1 from enterprise_group where name=$1 and id<>$2',
      [input.name, groupId],
    )
    if (duplicate.rowCount)
      throw new EnterpriseError('权限组名称已被使用。', 409)
    const validMembers = await client.query(
      'select user_id from enterprise_member where user_id=any($1::text[])',
      [members],
    )
    const validBases = await client.query(
      'select id from knowledge_base where owner_user_id is null and id=any($1::uuid[])',
      [bases],
    )
    if (
      validMembers.rowCount !== members.length ||
      validBases.rowCount !== bases.length
    )
      throw new EnterpriseError('成员或知识库已变化，请刷新权限组后再试。', 409)
    // 知识库授权变动推进库修订号，防止旧设置覆盖其他管理员的权限变更。
    const previousGrants = new Map(
      group.baseGrants.map((grant) => [grant.baseId, grant.role]),
    )
    const nextGrants = new Map(
      grants.map((grant) => [grant.baseId, grant.role]),
    )
    const changedBases = [
      ...new Set([...previousGrants.keys(), ...nextGrants.keys()]),
    ].filter((id) => previousGrants.get(id) !== nextGrants.get(id))
    await client.query(
      'update knowledge_base set revision=revision+1,updated_at=now() where id=any($1::uuid[])',
      [changedBases],
    )
    await client.query('update enterprise_group set name=$2 where id=$1', [
      groupId,
      input.name,
    ])
    await client.query(
      'delete from enterprise_group_member where group_id=$1',
      [groupId],
    )
    await client.query(
      'insert into enterprise_group_member(group_id,user_id) select $1,unnest($2::text[])',
      [groupId, members],
    )
    await client.query(
      'delete from knowledge_base_group_access where group_id=$1 and base_id in(select id from knowledge_base where owner_user_id is null) and not(base_id=any($2::uuid[]))',
      [groupId, bases],
    )
    await client.query(
      `insert into knowledge_base_group_access(group_id,base_id,role) select $1,x."baseId",x.role from jsonb_to_recordset($2::jsonb) x("baseId" uuid,role text) on conflict(group_id,base_id) do update set role=excluded.role`,
      [groupId, JSON.stringify(grants)],
    )
    await changeEnterpriseState(client, userId, 'group.updated', groupId)
  })
}

export async function deleteEnterpriseGroup(
  userId: string,
  groupId: string,
  expectedRevision: string,
) {
  await enterpriseMutation(userId, async (client, revision) => {
    const group = await client.query(
      'select id from enterprise_group where id=$1',
      [groupId],
    )
    if (!group.rowCount) return
    requireRevision(revision, expectedRevision)
    await client.query(
      `update knowledge_base set revision=revision+1,updated_at=now()
      where id in (select base_id from knowledge_base_group_access where group_id=$1)`,
      [groupId],
    )
    await client.query('delete from enterprise_group where id=$1', [groupId])
    await changeEnterpriseState(client, userId, 'group.deleted', groupId)
  })
}
