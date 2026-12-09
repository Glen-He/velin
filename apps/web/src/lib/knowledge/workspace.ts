import 'server-only'
import { createHash } from 'node:crypto'
import type { PoolClient } from 'pg'
import type {
  WorkspaceBase,
  WorkspaceCommand,
  WorkspaceDocument,
  WorkspaceResult,
} from '@velin/contracts/knowledge-workspace'
import { requireKnowledgeBudget } from './write-version'
import { readKnowledgeSourcePage } from './sources'
import { knowledgeChunkPageSchema } from '@velin/contracts/knowledge'
import { readPagePublication, executePagePublication } from './page-publication'
import { executePageMove } from './page-move'
import { databasePool } from '../database/connection'
import {
  pageContentSchema,
  pageContentKey,
  pagePlainText,
} from '@velin/contracts/page-content'
import type { PageContent } from '@velin/contracts/page-content'
import {
  EnterpriseError,
  changeEnterpriseState,
  requireRevision,
} from '../enterprise/access'

import {
  member,
  administrator,
  rank,
  columns,
  visibleParent,
  publishedTitle,
  documentColumns,
  requireBase,
  requireParent,
} from './workspace-access'
import { executePageLifecycle, listTrashedPages } from './page-lifecycle'

async function readNote(
  client: PoolClient,
  userId: string,
  documentId: string,
) {
  const result = await client.query<WorkspaceDocument>(
    `select ${documentColumns()} from knowledge_document d where d.id=$1 and d.deleted_at is null`,
    [documentId],
  )
  const document = result.rows[0]
  if (!document) throw new EnterpriseError('文档不存在或已移除。', 404)
  const base = await requireBase(client, userId, document.baseId)
  const publishedOnly = base.ownerUserId === null && base.role === 'reader'
  const version = await client.query<{
    id: string
    name: string
    size_bytes: string
    sha256: string
  }>(
    `select v.id,v.name,v.size_bytes::text,v.sha256 from knowledge_version v join knowledge_document d on d.id=v.document_id where d.id=$1 ${publishedOnly ? 'and v.id=d.current_version_id' : ''} order by v.version_number desc limit 1`,
    [documentId],
  )
  if (publishedOnly && document.parentId) {
    const parent = await client.query(
      'select 1 from knowledge_document where id=$1 and current_version_id is not null and deleted_at is null',
      [document.parentId],
    )
    if (!parent.rowCount) document.parentId = null
  }
  if (publishedOnly && !version.rows[0])
    throw new EnterpriseError('资料不存在或尚未发布。', 404)
  if (document.kind === 'file') {
    if (!version.rows[0]) throw new EnterpriseError('文件尚未完成入库。', 409)
    const chunks = await client.query<{ content: string }>(
      `with parts as (select content,position,sum(length(content)) over(order by position rows between unbounded preceding and 1 preceding) as preceding from knowledge_chunk where version_id=$1) select left(string_agg(left(content,100000),E'\n\n' order by position),100000) as content from parts where coalesce(preceding,0)<100000`,
      [version.rows[0].id],
    )
    return {
      format: 'text' as const,
      document: {
        ...document,
        kind: 'file' as const,
        ...(publishedOnly ? { title: version.rows[0].name } : {}),
      },
      content: chunks.rows[0]?.content ?? '',
    }
  }
  if (publishedOnly) {
    const current = version.rows[0]
    const source = await client.query<{ data: Buffer }>(
      'select data from knowledge_source_chunk where version_id=$1 order by chunk_index',
      [current.id],
    )
    const bytes = Buffer.concat(source.rows.map((row) => row.data))
    if (
      bytes.length !== Number(current.size_bytes) ||
      createHash('sha256').update(bytes).digest('hex') !== current.sha256
    )
      throw new EnterpriseError('已发布正文不完整，请联系管理员恢复。', 409)
    const snapshot = await client.query<{ body: unknown }>(
      'select body from knowledge_page_snapshot where version_id=$1',
      [current.id],
    )
    const content = pageContentSchema.safeParse(snapshot.rows[0]?.body)
    if (!content.success)
      throw new EnterpriseError('已发布页面结构不完整，请联系管理员恢复。', 409)
    return {
      format: 'page' as const,
      document: {
        ...document,
        kind: 'note' as const,
        title: current.name,
      },
      content: content.data,
    }
  }
  const stored = await client.query<{ body: unknown }>(
    'select body from knowledge_note_content where document_id=$1',
    [documentId],
  )
  const content = pageContentSchema.safeParse(stored.rows[0]?.body)
  if (!content.success)
    throw new EnterpriseError('页面结构缺失或格式无效，请联系管理员恢复。', 409)
  return {
    format: 'page' as const,
    document: { ...document, kind: 'note' as const },
    content: content.data,
  }
}
async function audit(
  client: PoolClient,
  userId: string,
  action: string,
  id: string,
) {
  await client.query(
    'insert into enterprise_audit(actor_id,action,target_id,revision) select $1,$2,$3,revision from enterprise_state where id',
    [userId, action, id],
  )
}

export async function executeKnowledgeWorkspace(
  userId: string,
  input: WorkspaceCommand,
  signal: AbortSignal,
): Promise<WorkspaceResult> {
  const client = await databasePool.connect()
  try {
    const writes = [
      'ensureHome',
      'renameEntry',
      'createBase',
      'saveNote',
      'saveAccess',
      'updateBase',
      'trashPage',
      'restorePage',
      'purgePage',
      'movePage',
      'publishPage',
      'setPublication',
    ].includes(input.action)
    const locksEnterprise = [
      'saveAccess',
      'updateBase',
      'trashPage',
      'restorePage',
      'purgePage',
      'movePage',
      'publishPage',
      'setPublication',
    ].includes(input.action)
    await client.query(
      writes ? 'begin' : 'begin isolation level repeatable read read only',
    )
    const user = await client.query<{
      member: boolean
      administrator: boolean
    }>(
      `select ${member} as member,${administrator} as administrator from "user" u where u.id=$1 and u.disabled_at is null and u."emailVerified" ${writes ? 'for update of u' : ''}`,
      [userId],
    )
    if (!user.rows[0])
      throw new EnterpriseError('请先验证邮箱，并确认账号可用。', 403)
    if (writes) {
      // 仅个人空间的页面移动与回收站不修改公司修订号，用户自建的团队空间（scope='organization'）仍需排他锁。
      let exclusiveEnterpriseLock = locksEnterprise
      if (
        exclusiveEnterpriseLock &&
        'baseId' in input &&
        ['trashPage', 'restorePage', 'purgePage', 'movePage'].includes(
          input.action,
        )
      ) {
        const scopeCheck = await client.query<{ scope: string }>(
          'select scope from knowledge_base where id=$1',
          [input.baseId],
        )
        if (scopeCheck.rows[0]?.scope === 'personal')
          exclusiveEnterpriseLock = false
      }
      await client.query(
        `select revision from enterprise_state where id for ${exclusiveEnterpriseLock ? 'update' : 'share'}`,
      )
    }
    signal.throwIfAborted()
    let result: WorkspaceResult
    switch (input.action) {
      case 'readPublication':
        result = {
          action: input.action,
          publication: await readPagePublication(
            client,
            userId,
            input.baseId,
            input.documentId,
          ),
        }
        break
      case 'publishPage':
      case 'setPublication':
        result = await executePagePublication(client, userId, input, signal)
        break
      case 'readSource':
        result = {
          action: input.action,
          source: knowledgeChunkPageSchema.parse(
            await readKnowledgeSourcePage(
              client,
              userId,
              input.versionId,
              input.page,
              input.after ?? -1,
            ),
          ),
        }
        break
      case 'movePage':
        result = await executePageMove(client, userId, input)
        break
      case 'listBases': {
        const bases = await client.query<WorkspaceBase>(
          `select ${columns} from knowledge_base b where ${rank}>0 order by b.archived,b.scope,b.created_at,b.id limit 1000`,
          [userId],
        )
        result = {
          action: input.action,
          bases: bases.rows,
          canCreateOrganization: user.rows[0].member,
          canManageOrganization: user.rows[0].administrator,
        }
        break
      }
      case 'createBase': {
        if (input.scope === 'organization' && !user.rows[0].member)
          throw new EnterpriseError('加入公司后才能创建团队知识库。', 403)
        await client.query('select pg_advisory_xact_lock(20261029,1)')
        const existing = await client.query<{
          name: string
          scope: string
          owner_user_id: string
        }>('select name,scope,owner_user_id from knowledge_base where id=$1', [
          input.id,
        ])
        if (existing.rows[0]) {
          const row = existing.rows[0]
          if (
            row.owner_user_id !== userId ||
            row.name !== input.name ||
            row.scope !== input.scope
          )
            throw new EnterpriseError('知识库标识已使用，请重新创建。', 409)
        } else {
          const count =
            input.scope === 'personal'
              ? await client.query<{ count: number }>(
                  "select count(*)::int as count from knowledge_base where owner_user_id=$1 and scope='personal'",
                  [userId],
                )
              : await client.query<{ count: number }>(
                  "select count(*)::int as count from knowledge_base where scope='organization'",
                )
          const limit = input.scope === 'personal' ? 50 : 1000
          if (count.rows[0].count >= limit)
            throw new EnterpriseError('知识库数量已达到上限。', 409)
          const duplicate = await client.query(
            'select 1 from knowledge_base where owner_user_id=$1 and name=$2',
            [userId, input.name],
          )
          if (duplicate.rowCount)
            throw new EnterpriseError('你已经创建了同名知识库。', 409)
          await client.query(
            'insert into knowledge_base(id,name,scope,owner_user_id) values($1,$2,$3,$4)',
            [input.id, input.name, input.scope, userId],
          )
          await audit(client, userId, 'workspace.base_created', input.id)
        }
        result = {
          action: input.action,
          base: await requireBase(client, userId, input.id),
        }
        break
      }
      case 'ensureHome': {
        await client.query('select pg_advisory_xact_lock(20261029,1)')
        const existing = await client.query<{ id: string }>(
          "select id from knowledge_base where owner_user_id=$1 and scope='personal' and not archived order by created_at,id limit 1",
          [userId],
        )
        const id = existing.rows[0]?.id ?? crypto.randomUUID()
        if (!existing.rowCount) {
          const count = await client.query<{ count: number }>(
            "select count(*)::int as count from knowledge_base where owner_user_id=$1 and scope='personal'",
            [userId],
          )
          if (count.rows[0].count >= 50)
            throw new EnterpriseError('个人知识库数量已达到上限。', 409)
          const duplicate = await client.query(
            'select 1 from knowledge_base where owner_user_id=$1 and name=$2',
            [userId, '我的资料'],
          )
          const name = duplicate.rowCount
            ? '我的资料 ' + id.slice(0, 8)
            : '我的资料'
          await client.query(
            "insert into knowledge_base(id,name,scope,owner_user_id) values($1,$2,'personal',$3)",
            [id, name, userId],
          )
          await audit(client, userId, 'workspace.home_created', id)
        }
        result = {
          action: input.action,
          base: await requireBase(client, userId, id),
        }
        break
      }
      case 'listTree': {
        const base = await requireBase(client, userId, input.baseId)
        const publishedOnly =
          base.ownerUserId === null && base.role === 'reader'
        const tree = await client.query<WorkspaceDocument>(
          `select ${documentColumns(publishedOnly ? publishedTitle : 'd.title', publishedOnly ? visibleParent : 'd.parent_id')} from knowledge_document d where d.base_id=$1 and d.deleted_at is null ${publishedOnly ? 'and d.current_version_id is not null' : ''} order by d.created_at,d.id limit 1001`,
          [input.baseId],
        )
        if (tree.rows.length > 1000)
          throw new EnterpriseError(
            '资料目录超过当前显示范围，请联系管理员整理。',
            409,
          )
        result = { action: input.action, documents: tree.rows }
        break
      }
      case 'listTrash':
        result = {
          action: input.action,
          entries: await listTrashedPages(client, userId),
        }
        break
      case 'trashPage':
      case 'restorePage':
      case 'purgePage':
        result = await executePageLifecycle(client, userId, input)
        break
      case 'listRecent': {
        const recent = await client.query<
          WorkspaceDocument & { visitedAt: number }
        >(
          `select ${documentColumns(`case when b.owner_user_id is null and ${rank}=1 then ${publishedTitle} else d.title end`, `case when b.owner_user_id is null and ${rank}=1 then ${visibleParent} else d.parent_id end`)},extract(epoch from r.visited_at)*1000 as "visitedAt" from knowledge_recent r join knowledge_document d on d.id=r.document_id join knowledge_base b on b.id=d.base_id where r.user_id=$1 and d.deleted_at is null and ${rank}>0 and (b.owner_user_id is not null or ${rank}>1 or d.current_version_id is not null) order by r.visited_at desc,d.id limit 50`,
          [userId],
        )
        result = {
          action: input.action,
          documents: recent.rows.map((row) => ({
            ...row,
            visitedAt: Number(row.visitedAt),
          })),
        }
        break
      }
      case 'listPeople': {
        const people = user.rows[0].member
          ? await client.query<{
              userId: string
              name: string
            }>(
              `select u.id as "userId",u.name from enterprise_member m join "user" u on u.id=m.user_id where m.enabled and u.disabled_at is null and u."emailVerified" order by u.name,u.id limit 2000`,
            )
          : { rows: [] }
        result = { action: input.action, people: people.rows }
        break
      }
      case 'renameEntry': {
        const found = await client.query<{ base_id: string }>(
          'select base_id from knowledge_document where id=$1 and deleted_at is null',
          [input.documentId],
        )
        if (!found.rows[0]) throw new EnterpriseError('资料不存在。', 404)
        const base = await requireBase(
          client,
          userId,
          found.rows[0].base_id,
          2,
          true,
        )
        if (base.archived) throw new EnterpriseError('归档资料不能修改。', 409)
        const doc = await client.query<{ revision: string }>(
          'select revision::text from knowledge_document where id=$1 for update',
          [input.documentId],
        )
        requireRevision(doc.rows[0].revision, input.expectedRevision)
        await client.query(
          'update knowledge_document set title=$2,revision=revision+1,updated_at=now() where id=$1',
          [input.documentId, input.title],
        )
        await audit(client, userId, 'workspace.entry_renamed', input.documentId)
        const updated = await client.query<WorkspaceDocument>(
          `select ${documentColumns()} from knowledge_document d where d.id=$1 and d.deleted_at is null`,
          [input.documentId],
        )
        result = { action: input.action, document: updated.rows[0] }
        break
      }
      case 'listDocuments': {
        const base = await requireBase(client, userId, input.baseId)
        const publishedOnly =
          base.ownerUserId === null && base.role === 'reader'
        await requireParent(client, input.baseId, input.parentId ?? null)
        if (publishedOnly && input.parentId) {
          const parent = await client.query(
            'select 1 from knowledge_document where id=$1 and current_version_id is not null and deleted_at is null',
            [input.parentId],
          )
          if (!parent.rowCount)
            throw new EnterpriseError('父页面不存在或尚未发布。', 404)
        }
        const parentExpression = publishedOnly ? visibleParent : 'd.parent_id'
        const documents = await client.query<WorkspaceDocument>(
          `select ${documentColumns(publishedOnly ? publishedTitle : 'd.title', publishedOnly ? visibleParent : 'd.parent_id')} from knowledge_document d where d.base_id=$1 and d.deleted_at is null ${publishedOnly ? 'and d.current_version_id is not null' : ''} and (${parentExpression}) is not distinct from $3::uuid and ($2::uuid is null or (d.created_at,d.id)<(select created_at,id from knowledge_document where id=$2 and base_id=$1)) order by d.created_at desc,d.id desc limit 51`,
          [input.baseId, input.before, input.parentId ?? null],
        )
        result = {
          action: input.action,
          documents: documents.rows.slice(0, 50),
          nextCursor: documents.rows.length > 50 ? documents.rows[49].id : null,
        }
        break
      }
      case 'readNote':
        result = {
          action: input.action,
          note: await readNote(client, userId, input.documentId),
        }
        break
      case 'saveNote': {
        await client.query('select pg_advisory_xact_lock(20261026,3)')
        const base = await requireBase(client, userId, input.baseId, 2, true)
        if (base.archived)
          throw new EnterpriseError('知识库已归档，恢复后才能编辑。', 409)
        const current = await client.query<{
          deleted_at: Date | null
          base_id: string
          parent_id: string | null
          kind: string
          revision: string
          title: string
          body: PageContent
          mutation_id: string
          updated_by: string
        }>(
          `select d.deleted_at,d.base_id,d.parent_id,d.kind,d.revision::text,d.title,n.body,n.mutation_id,n.updated_by from knowledge_document d left join knowledge_note_content n on n.document_id=d.id where d.id=$1 for update of d`,
          [input.documentId],
        )
        const row = current.rows[0]
        if (row?.deleted_at)
          throw new EnterpriseError('页面已移入回收站，请先恢复后再编辑。', 409)
        if (row && (row.base_id !== input.baseId || row.kind !== 'note'))
          throw new EnterpriseError('文档归属或类型不匹配。', 409)
        if (
          row &&
          input.parentId !== undefined &&
          row.parent_id !== input.parentId
        )
          throw new EnterpriseError('页面位置已变化，请重新打开后保存。', 409)
        if (row?.mutation_id === input.mutationId) {
          if (
            row.updated_by !== userId ||
            row.title !== input.title ||
            pageContentKey(row.body) !== pageContentKey(input.content)
          )
            throw new EnterpriseError('本次保存标识已用于其他内容。', 409)
        } else {
          await requireKnowledgeBudget(
            client,
            Buffer.byteLength(JSON.stringify(input.content), 'utf8') -
              Buffer.byteLength(row ? JSON.stringify(row.body) : '', 'utf8'),
            base.ownerUserId,
          )
          requireRevision(row?.revision ?? '0', input.expectedRevision)
          if (!row) {
            await requireParent(client, input.baseId, input.parentId ?? null)
            const count = await client.query<{ count: number }>(
              'select count(*)::int as count from knowledge_document where base_id=$1',
              [input.baseId],
            )
            if (count.rows[0].count >= 1000)
              throw new EnterpriseError('当前知识库的文档数量已达到上限。', 409)
            await client.query(
              "insert into knowledge_document(id,base_id,title,kind,parent_id,created_by) values($1,$2,$3,'note',$4,$5)",
              [
                input.documentId,
                input.baseId,
                input.title,
                input.parentId ?? null,
                userId,
              ],
            )
          } else
            await client.query(
              'update knowledge_document set title=$2,revision=revision+1,updated_at=now() where id=$1',
              [input.documentId, input.title],
            )
          await client.query(
            `insert into knowledge_note_content(document_id,body,plain_text,mutation_id,updated_by) values($1,$2::jsonb,$3,$4,$5) on conflict(document_id) do update set body=excluded.body,plain_text=excluded.plain_text,mutation_id=excluded.mutation_id,updated_by=excluded.updated_by`,
            [
              input.documentId,
              JSON.stringify(input.content),
              pagePlainText(input.content),
              input.mutationId,
              userId,
            ],
          )
          await audit(client, userId, 'workspace.note_saved', input.documentId)
        }
        result = {
          action: input.action,
          note: await readNote(client, userId, input.documentId),
        }
        await client.query(
          'insert into knowledge_recent(user_id,document_id) values($1,$2) on conflict(user_id,document_id) do update set visited_at=now()',
          [userId, input.documentId],
        )
        break
      }
      case 'readAccess': {
        const base = await requireBase(client, userId, input.baseId, 3)
        const users = await client.query<{
          userId: string
          role: 'reader' | 'editor' | 'manager'
        }>(
          'select user_id as "userId",role from knowledge_base_user_access where base_id=$1 order by user_id',
          [input.baseId],
        )
        const groups = await client.query<{
          groupId: string
          role: 'reader' | 'editor'
        }>(
          `select group_id as "groupId",role from knowledge_base_group_access where base_id=$1 order by group_id`,
          [input.baseId],
        )
        const directory = user.rows[0].member
          ? await client.query<{ userId: string; name: string; email: string }>(
              `select u.id as "userId",u.name,u.email from enterprise_member m join "user" u on u.id=m.user_id where m.enabled and u.disabled_at is null and u."emailVerified" order by u.name,u.id limit 2000`,
            )
          : { rows: [] }
        const availableGroups = user.rows[0].member
          ? await client.query<{ id: string; name: string }>(
              'select id,name from enterprise_group order by name limit 100',
            )
          : { rows: [] }
        result = {
          action: input.action,
          access: {
            base,
            users: users.rows,
            groups: groups.rows,
            directory: directory.rows,
            availableGroups: availableGroups.rows,
            canShare: user.rows[0].member,
          },
        }
        break
      }
      case 'saveAccess': {
        const base = await requireBase(client, userId, input.baseId, 3, true)
        if (!user.rows[0].member)
          throw new EnterpriseError('加入公司后才能设置共享权限。', 403)
        if (base.scope === 'personal' && input.companyReadable)
          throw new EnterpriseError('个人知识库不能设为全公司可读。', 400)
        requireRevision(base.revision, input.expectedRevision)
        if (
          new Set(input.users.map((x) => x.userId)).size !==
            input.users.length ||
          new Set(input.groups.map((x) => x.groupId)).size !==
            input.groups.length
        )
          throw new EnterpriseError('共享对象不能重复。', 400)
        const owner = await client.query<{ owner_user_id: string | null }>(
          'select owner_user_id from knowledge_base where id=$1',
          [input.baseId],
        )
        if (input.users.some((x) => x.userId === owner.rows[0].owner_user_id))
          throw new EnterpriseError(
            '创建者始终保留管理权限，无需重复添加。',
            400,
          )
        const validUsers = await client.query(
          `select m.user_id from enterprise_member m join "user" u on u.id=m.user_id where m.user_id=any($1::text[]) and m.enabled and u.disabled_at is null and u."emailVerified"`,
          [input.users.map((x) => x.userId)],
        )
        const validGroups = await client.query(
          'select id from enterprise_group where id=any($1::uuid[])',
          [input.groups.map((x) => x.groupId)],
        )
        if (
          validUsers.rowCount !== input.users.length ||
          validGroups.rowCount !== input.groups.length
        )
          throw new EnterpriseError(
            '成员或权限组已变化，请重新读取后设置。',
            409,
          )
        await client.query(
          'delete from knowledge_base_user_access where base_id=$1',
          [input.baseId],
        )
        await client.query(
          'delete from knowledge_base_group_access where base_id=$1',
          [input.baseId],
        )
        for (const grant of input.users)
          await client.query(
            'insert into knowledge_base_user_access(base_id,user_id,role) values($1,$2,$3)',
            [input.baseId, grant.userId, grant.role],
          )
        for (const grant of input.groups)
          await client.query(
            'insert into knowledge_base_group_access(base_id,group_id,role) values($1,$2,$3)',
            [input.baseId, grant.groupId, grant.role],
          )
        await client.query(
          'update knowledge_base set company_readable=$2,revision=revision+1,updated_at=now() where id=$1',
          [input.baseId, input.companyReadable],
        )
        await changeEnterpriseState(
          client,
          userId,
          'workspace.access_updated',
          input.baseId,
        )
        result = {
          action: input.action,
          base: await requireBase(client, userId, input.baseId),
        }
        break
      }
      case 'updateBase': {
        const base = await requireBase(client, userId, input.baseId, 3, true)
        requireRevision(base.revision, input.expectedRevision)
        const duplicate = await client.query(
          'select 1 from knowledge_base b join knowledge_base current on current.id=$1 where b.id<>$1 and b.name=$2 and b.owner_user_id is not distinct from current.owner_user_id',
          [input.baseId, input.name],
        )
        if (duplicate.rowCount)
          throw new EnterpriseError('已存在同名知识库。', 409)
        await client.query(
          'update knowledge_base set name=$2,archived=$3,revision=revision+1,updated_at=now() where id=$1',
          [input.baseId, input.name, input.archived],
        )
        await changeEnterpriseState(
          client,
          userId,
          'workspace.base_updated',
          input.baseId,
        )
        result = {
          action: input.action,
          base: await requireBase(client, userId, input.baseId),
        }
        break
      }
    }
    signal.throwIfAborted()
    await client.query('commit')
    if (input.action === 'readNote') {
      // 最近访问记录在只读事务提交后异步落库，避免每次打开文档都争抢用户行排他锁。
      await databasePool
        .query(
          'insert into knowledge_recent(user_id,document_id) values($1,$2) on conflict(user_id,document_id) do update set visited_at=now()',
          [userId, input.documentId],
        )
        .catch(() => {})
    }
    return result
  } catch (error) {
    await client.query('rollback').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}
