import 'server-only'
import type { PoolClient } from 'pg'
import type { WorkspaceBase } from '@velin/contracts/knowledge-workspace'
import { EnterpriseError } from '../enterprise/access'

// 同一个查询表达有效角色，读取、保存和权限管理不各自猜测授权。
export const member = `exists(select 1 from enterprise_member m where m.user_id=$1 and m.enabled)`
export const administrator = `exists(select 1 from enterprise_member m where m.user_id=$1 and m.enabled and m.role='admin')`
export const rank = `(case when b.owner_user_id=$1 and (b.scope='personal' or ${member}) then 3
 when b.owner_user_id is null and ${administrator} then 3
 when b.owner_user_id is null and b.archived then 0
 when ${member} then greatest(
 coalesce((select case a.role when 'manager' then 3 when 'editor' then 2 else 1 end from knowledge_base_user_access a where a.base_id=b.id and a.user_id=$1),0),
 coalesce((select max(case a.role when 'editor' then 2 else 1 end) from knowledge_base_group_access a join enterprise_group_member m on m.group_id=a.group_id where a.base_id=b.id and m.user_id=$1),0),
 case when b.company_readable then 1 else 0 end)
 else 0 end)`
export const columns = `b.id,b.owner_user_id as "ownerUserId",b.name,b.scope,b.revision::text,b.archived,b.company_readable as "companyReadable",
 (select count(*)::int from knowledge_document d where d.base_id=b.id and d.deleted_at is null) as "documentCount",
 case ${rank} when 3 then 'manager' when 2 then 'editor' else 'reader' end as role`
export const visibleParent = `case when exists(select 1 from knowledge_document p where p.id=d.parent_id and p.current_version_id is not null and p.deleted_at is null) then d.parent_id else null end`
export const publishedTitle = `(select v.name from knowledge_version v where v.id=d.current_version_id)`
export const documentColumns = (
  titleExpression = 'd.title',
  parentExpression = 'd.parent_id',
) =>
  `d.id,d.base_id as "baseId",${titleExpression} as title,d.revision::text,d.kind,${parentExpression} as "parentId",(select u.name from "user" u where u.id=d.created_by) as "createdByName",floor(extract(epoch from d.updated_at)*1000)::float8 as "updatedAt"`

export async function requireBase(
  client: PoolClient,
  userId: string,
  baseId: string,
  minimum = 1,
  lock = false,
) {
  const result = await client.query<WorkspaceBase>(
    `select ${columns} from knowledge_base b where b.id=$2 and ${rank}>=$3 ${lock ? 'for update of b' : ''}`,
    [userId, baseId, minimum],
  )
  if (!result.rows[0])
    throw new EnterpriseError(
      '知识库不存在或访问权限已变化。',
      404,
      'workspace_access_changed',
    )
  return result.rows[0]
}
export async function requireParent(
  client: PoolClient,
  baseId: string,
  parentId: string | null,
) {
  if (!parentId) return
  const parent = await client.query<{ depth: number }>(
    `with recursive ancestors as (select id,parent_id,1 as depth from knowledge_document where id=$1 and base_id=$2 and kind='note' and deleted_at is null union all select d.id,d.parent_id,a.depth+1 from knowledge_document d join ancestors a on a.parent_id=d.id where a.depth<32) select max(depth)::int as depth from ancestors`,
    [parentId, baseId],
  )
  if (!parent.rows[0]?.depth)
    throw new EnterpriseError('父页面不存在或归属不匹配。', 404)
  if (parent.rows[0].depth >= 32)
    throw new EnterpriseError('页面最多支持 32 层。', 409)
}
