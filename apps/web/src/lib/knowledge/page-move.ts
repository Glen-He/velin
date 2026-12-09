import 'server-only'
import type { PoolClient } from 'pg'
import type {
  WorkspaceCommand,
  WorkspaceDocument,
  WorkspaceResult,
} from '@velin/contracts/knowledge-workspace'
import { workspaceResultSchema } from '@velin/contracts/knowledge-workspace'
import { EnterpriseError, requireRevision } from '../enterprise/access'
import { documentColumns, requireBase, requireParent } from './workspace-access'

type MoveCommand = Extract<WorkspaceCommand, { action: 'movePage' }>
export async function executePageMove(
  client: PoolClient,
  userId: string,
  input: MoveCommand,
): Promise<WorkspaceResult> {
  await client.query('select pg_advisory_xact_lock(20261026,3)')
  const base = await requireBase(client, userId, input.baseId, 2, true)
  if (base.archived)
    throw new EnterpriseError('知识库已归档，恢复后才能移动页面。', 409)
  const replay = await client.query<{ request: MoveCommand; result: unknown }>(
    'select request,result from knowledge_workspace_operation where user_id=$1 and mutation_id=$2',
    [userId, input.mutationId],
  )
  if (replay.rows[0]) {
    const previous = replay.rows[0].request
    if (
      previous.action !== input.action ||
      previous.baseId !== input.baseId ||
      previous.documentId !== input.documentId ||
      previous.parentId !== input.parentId ||
      previous.expectedRevision !== input.expectedRevision
    )
      throw new EnterpriseError('该操作标识已用于其他请求。', 409)
    return workspaceResultSchema.parse(replay.rows[0].result)
  }
  const source = await client.query<{
    revision: string
    parent_id: string | null
  }>(
    'select revision::text,parent_id from knowledge_document where id=$1 and base_id=$2 and deleted_at is null for update',
    [input.documentId, input.baseId],
  )
  if (!source.rows[0])
    throw new EnterpriseError('页面不存在或访问权限已变化。', 404)
  requireRevision(source.rows[0].revision, input.expectedRevision)
  await requireParent(client, input.baseId, input.parentId)
  const hierarchy = await client.query<{
    cyclic: boolean
    ancestorDepth: number
    subtreeDepth: number
  }>(
    `with recursive ancestors as (
    select id,parent_id,1 as depth from knowledge_document where id=$2 and base_id=$3
    union all select d.id,d.parent_id,a.depth+1 from knowledge_document d join ancestors a on a.parent_id=d.id where a.depth<32
  ), children as (
    select id,1 as depth from knowledge_document where id=$1
    union all select d.id,c.depth+1 from knowledge_document d join children c on d.parent_id=c.id where c.depth<32
  ) select exists(select 1 from ancestors where id=$1) as cyclic,
  coalesce((select max(depth) from ancestors),0)::int as "ancestorDepth",(select max(depth) from children)::int as "subtreeDepth"`,
    [input.documentId, input.parentId, input.baseId],
  )
  const shape = hierarchy.rows[0]
  if (shape.cyclic)
    throw new EnterpriseError('不能移动到自己或自己的子页面中。', 409)
  if (shape.ancestorDepth + shape.subtreeDepth > 32)
    throw new EnterpriseError('移动后页面层级将超过 32 层。', 409)
  if (source.rows[0].parent_id !== input.parentId) {
    await client.query(
      'update knowledge_document set parent_id=$2,revision=revision+1,updated_at=now() where id=$1',
      [input.documentId, input.parentId],
    )
    await client.query(
      "insert into enterprise_audit(actor_id,action,target_id,revision) select $1,'workspace.page_moved',$2,revision from enterprise_state where id",
      [userId, input.documentId],
    )
  }
  const updated = await client.query<WorkspaceDocument>(
    `select ${documentColumns()} from knowledge_document d where d.id=$1`,
    [input.documentId],
  )
  const result = { action: 'movePage' as const, document: updated.rows[0] }
  await client.query(
    'insert into knowledge_workspace_operation(user_id,mutation_id,base_id,request,result) values($1,$2,$3,$4::jsonb,$5::jsonb)',
    [
      userId,
      input.mutationId,
      input.baseId,
      JSON.stringify(input),
      JSON.stringify(result),
    ],
  )
  return result
}
