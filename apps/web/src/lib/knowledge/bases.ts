import 'server-only'
import type {
  KnowledgeBase,
  KnowledgeBaseInput,
} from '@velin/contracts/knowledge'
import { knowledgePolicy } from '@velin/contracts/knowledge'
import { databasePool } from '../database/connection'
import {
  EnterpriseError,
  requireEnterpriseAdmin,
  enterpriseMutation,
  requireRevision,
  validateGroups,
  changeEnterpriseState,
} from '../enterprise/access'

export async function listKnowledgeBases(userId: string) {
  await requireEnterpriseAdmin(userId)
  const result = await databasePool.query<KnowledgeBase>(
    `select b.id,b.name,b.description,b.archived,b.revision::text,
    coalesce((select array_agg(group_id::text order by group_id) from knowledge_base_group_access where base_id=b.id),'{}') as "groupIds",
    (select count(*)::int from knowledge_document where base_id=b.id and deleted_at is null) as "documentCount",
    (select count(*)::int from knowledge_document where base_id=b.id and deleted_at is null and current_version_id is not null) as "publishedCount"
    from knowledge_base b where b.owner_user_id is null order by b.archived,b.created_at,b.id limit $1`,
    [knowledgePolicy.bases],
  )
  return { bases: result.rows }
}

export async function saveKnowledgeBase(
  userId: string,
  input: KnowledgeBaseInput,
) {
  await enterpriseMutation(userId, async (client) => {
    const owned = await client.query(
      'select 1 from knowledge_base where id=$1 and owner_user_id is not null',
      [input.id],
    )
    if (owned.rowCount) throw new EnterpriseError('知识库不存在或不可用。', 404)
    const result = await client.query<{
      name: string
      description: string
      archived: boolean
      revision: string
      groupIds: string[]
    }>(
      `select name,description,archived,revision::text,
      coalesce((select array_agg(group_id::text order by group_id) from knowledge_base_group_access where base_id=$1),'{}') as "groupIds"
      from knowledge_base where id=$1 for update`,
      [input.id],
    )
    const current = result.rows[0]
    const groups = [...input.groupIds].sort()
    if (
      current &&
      current.name === input.name &&
      current.description === input.description &&
      current.archived === input.archived &&
      JSON.stringify(current.groupIds) === JSON.stringify(groups)
    )
      return
    requireRevision(current?.revision ?? '0', input.expectedRevision)
    if (!current) {
      const count = await client.query<{ count: number }>(
        'select count(*)::int as count from knowledge_base',
      )
      if (count.rows[0].count >= knowledgePolicy.bases)
        throw new EnterpriseError('知识库数量已达到上限。', 409)
    }
    const duplicate = await client.query(
      'select 1 from knowledge_base where owner_user_id is null and name=$1 and id<>$2',
      [input.name, input.id],
    )
    if (duplicate.rowCount)
      throw new EnterpriseError('知识库名称已被使用。', 409)
    await validateGroups(client, groups)
    await client.query(
      `insert into knowledge_base(id,name,description,archived) values($1,$2,$3,$4)
      on conflict(id) do update set name=excluded.name,description=excluded.description,archived=excluded.archived,
      revision=knowledge_base.revision+1,updated_at=now()`,
      [input.id, input.name, input.description, input.archived],
    )
    await client.query(
      'delete from knowledge_base_group_access where base_id=$1 and not(group_id=any($2::uuid[]))',
      [input.id, groups],
    )
    await client.query(
      `insert into knowledge_base_group_access(base_id,group_id,role) select $1,unnest($2::uuid[]),'reader' on conflict(base_id,group_id) do nothing`,
      [input.id, groups],
    )
    await changeEnterpriseState(
      client,
      userId,
      current ? 'knowledge.base_updated' : 'knowledge.base_created',
      input.id,
    )
  })
}
