import 'server-only'
import type { PoolClient } from 'pg'
import type {
  WorkspaceCommand,
  WorkspaceResult,
  WorkspaceTrashEntry,
} from '@velin/contracts/knowledge-workspace'
import { workspaceResultSchema } from '@velin/contracts/knowledge-workspace'
import {
  EnterpriseError,
  requireRevision,
  changeEnterpriseState,
} from '../enterprise/access'
import { documentColumns, rank, requireBase } from './workspace-access'

type LifecycleCommand = Extract<
  WorkspaceCommand,
  { action: 'trashPage' | 'restorePage' | 'purgePage' }
>
export async function listTrashedPages(
  client: PoolClient,
  userId: string,
): Promise<WorkspaceTrashEntry[]> {
  const rows = await client.query<WorkspaceTrashEntry>(
    `select ${documentColumns()},floor(extract(epoch from d.deleted_at)*1000)::float8 as "deletedAt",u.name as "deletedByName",
    (select count(*)::int from knowledge_document child where child.deleted_root_id=d.id) as "pageCount",(${rank}>=3) as "canPurge"
    from knowledge_document d join knowledge_base b on b.id=d.base_id left join "user" u on u.id=d.deleted_by
    where d.deleted_at is not null and d.deleted_root_id=d.id and ${rank}>=2 order by d.deleted_at desc,d.id limit 1001`,
    [userId],
  )
  if (rows.rows.length > 1000)
    throw new EnterpriseError('回收站条目超过显示范围，请联系管理员整理。', 409)
  return rows.rows
}
export async function executePageLifecycle(
  client: PoolClient,
  userId: string,
  input: LifecycleCommand,
): Promise<WorkspaceResult> {
  // 与 saveNote、storeKnowledgeAsset、executePageMove、executePagePublication 保持同一锁顺序：
  // 先取全局知识写咨询锁，再锁 knowledge_base 行，杜绝 AB-BA 死锁。
  await client.query('select pg_advisory_xact_lock(20261026,3)')
  const base = await requireBase(
    client,
    userId,
    input.baseId,
    input.action === 'purgePage' ? 3 : 2,
    true,
  )
  if (base.archived)
    throw new EnterpriseError('空间已归档，恢复空间后才能修改资料。', 409)
  const replay = await client.query<{
    request: LifecycleCommand
    result: unknown
  }>(
    'select request,result from knowledge_workspace_operation where user_id=$1 and mutation_id=$2',
    [userId, input.mutationId],
  )
  if (replay.rows[0]) {
    const previous = replay.rows[0].request
    if (
      previous.action !== input.action ||
      previous.baseId !== input.baseId ||
      previous.documentId !== input.documentId ||
      previous.expectedRevision !== input.expectedRevision
    )
      throw new EnterpriseError('该操作标识已用于其他请求。', 409)
    return workspaceResultSchema.parse(replay.rows[0].result)
  }
  const found = await client.query<{
    revision: string
    parent_id: string | null
    deleted_root_id: string | null
    deleted_at: Date | null
  }>(
    'select revision::text,parent_id,deleted_root_id,deleted_at from knowledge_document where id=$1 and base_id=$2 for update',
    [input.documentId, input.baseId],
  )
  const page = found.rows[0]
  if (!page) throw new EnterpriseError('页面不存在或访问权限已变化。', 404)
  requireRevision(page.revision, input.expectedRevision)
  let ids: string[]
  if (input.action === 'trashPage') {
    if (page.deleted_at)
      throw new EnterpriseError('页面已在回收站，请重新读取最新状态。', 409)
    const changed = await client.query<{ id: string }>(
      `with recursive subtree as (
      select id from knowledge_document where id=$1 and deleted_at is null
      union all select d.id from knowledge_document d join subtree p on d.parent_id=p.id where d.deleted_at is null
    ) update knowledge_document d set deleted_at=now(),deleted_by=$2,deleted_root_id=$1,revision=revision+1,updated_at=now()
      where d.id in(select id from subtree) returning d.id`,
      [input.documentId, userId],
    )
    ids = changed.rows.map((row) => row.id)
  } else {
    if (!page.deleted_at || page.deleted_root_id !== input.documentId)
      throw new EnterpriseError('该页面不再是回收站条目，请重新读取。', 409)
    const batch = await client.query<{ id: string }>(
      'select id from knowledge_document where deleted_root_id=$1 and base_id=$2 order by id for update',
      [input.documentId, input.baseId],
    )
    ids = batch.rows.map((row) => row.id)
    if (input.action === 'restorePage') {
      // 原父页面仍在回收站时恢复到空间根部，不能得到无法进入的页面。
      await client.query(
        `update knowledge_document d set parent_id=null where d.id=$1 and exists(select 1 from knowledge_document p where p.id=d.parent_id and p.deleted_at is not null)`,
        [input.documentId],
      )
      await client.query(
        'update knowledge_document set deleted_at=null,deleted_by=null,deleted_root_id=null,revision=revision+1,updated_at=now() where id=any($1::uuid[])',
        [ids],
      )
    } else {
      // 先前单独删除的子页面属于另一个批次，保留它们，只解除将被删除的父引用。
      await client.query(
        'update knowledge_document set parent_id=null,revision=revision+1 where parent_id=any($1::uuid[]) and not(id=any($1::uuid[]))',
        [ids],
      )
      await client.query(
        'update knowledge_document set parent_id=null,current_version_id=null where id=any($1::uuid[])',
        [ids],
      )
      await client.query(
        'delete from knowledge_document where id=any($1::uuid[])',
        [ids],
      )
    }
  }
  await client.query(
    'delete from knowledge_recent where document_id=any($1::uuid[])',
    [ids],
  )
  const event = `workspace.page_${input.action === 'trashPage' ? 'trashed' : input.action === 'restorePage' ? 'restored' : 'purged'}`
  if (base.scope === 'organization')
    await changeEnterpriseState(client, userId, event, input.documentId)
  else
    await client.query(
      'insert into enterprise_audit(actor_id,action,target_id,revision) select $1,$2,$3,revision from enterprise_state where id',
      [userId, event, input.documentId],
    )
  const result = {
    action: input.action,
    baseId: input.baseId,
    documentIds: ids,
  }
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
