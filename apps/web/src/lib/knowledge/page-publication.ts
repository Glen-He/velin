import 'server-only'
import { createHash } from 'node:crypto'
import type { PoolClient } from 'pg'
import type {
  WorkspaceCommand,
  WorkspaceDocument,
  WorkspacePublication,
  WorkspaceResult,
} from '@velin/contracts/knowledge-workspace'
import { workspaceResultSchema } from '@velin/contracts/knowledge-workspace'
import { knowledgePolicy } from '@velin/contracts/knowledge'
import {
  pageContentSchema,
  pageContentKey,
  pagePlainText,
} from '@velin/contracts/page-content'
import {
  changeEnterpriseState,
  EnterpriseError,
  requireRevision,
} from '../enterprise/access'
import { documentColumns, requireBase } from './workspace-access'
import { indexKnowledgeVersion, requireKnowledgeBudget } from './write-version'

type PublicationCommand = Extract<
  WorkspaceCommand,
  { action: 'publishPage' | 'setPublication' }
>

export async function readPagePublication(
  client: PoolClient,
  userId: string,
  baseId: string,
  documentId: string,
): Promise<WorkspacePublication> {
  const base = await requireBase(client, userId, baseId, 3)
  if (base.scope !== 'organization')
    throw new EnterpriseError('个人空间不向公司 AI 发布资料。', 400)
  const result = await client.query<
    WorkspaceDocument & { currentVersionId: string | null }
  >(
    `select ${documentColumns()},d.current_version_id as "currentVersionId" from knowledge_document d where d.id=$1 and d.base_id=$2 and d.kind='note' and d.deleted_at is null`,
    [documentId, baseId],
  )
  const row = result.rows[0]
  if (!row) throw new EnterpriseError('页面不存在或已移入回收站。', 404)
  const versions = await client.query<WorkspacePublication['versions'][number]>(
    'select id,version_number as version,name,floor(extract(epoch from created_at)*1000)::float8 as "createdAt" from knowledge_version where document_id=$1 order by version_number desc',
    [documentId],
  )
  const content = await client.query<{
    body: unknown
    snapshot: unknown
    name: string | null
  }>(
    'select n.body,s.body as snapshot,v.name from knowledge_note_content n left join knowledge_page_snapshot s on s.version_id=$2 left join knowledge_version v on v.id=$2 where n.document_id=$1',
    [documentId, row.currentVersionId],
  )
  const working = pageContentSchema.safeParse(content.rows[0]?.body)
  if (!working.success)
    throw new EnterpriseError('页面结构不完整，请联系管理员恢复。', 409)
  const snapshot = pageContentSchema.safeParse(content.rows[0]?.snapshot)
  if (row.currentVersionId && !snapshot.success)
    throw new EnterpriseError('发布快照不完整，请联系管理员恢复。', 409)
  const { currentVersionId, ...document } = row
  return {
    document,
    currentVersionId,
    archived: base.archived,
    versions: versions.rows,
    draftChanged:
      !snapshot.success ||
      content.rows[0]?.name !== row.title ||
      pageContentKey(working.data) !== pageContentKey(snapshot.data),
  }
}

export async function executePagePublication(
  client: PoolClient,
  userId: string,
  input: PublicationCommand,
  signal: AbortSignal,
): Promise<WorkspaceResult> {
  await client.query('select pg_advisory_xact_lock(20261026,3)')
  await requireBase(client, userId, input.baseId, 3, true)
  const state = await readPagePublication(
    client,
    userId,
    input.baseId,
    input.documentId,
  )
  const replay = await client.query<{
    request: PublicationCommand
    result: unknown
  }>(
    'select request,result from knowledge_workspace_operation where user_id=$1 and mutation_id=$2',
    [userId, input.mutationId],
  )
  if (replay.rows[0]) {
    // JSONB 的键顺序不稳定；逐字段绑定回执，不能用客户端生成的标识绕过请求校验。
    const previous = replay.rows[0].request
    if (
      previous.action !== input.action ||
      previous.baseId !== input.baseId ||
      previous.documentId !== input.documentId ||
      previous.expectedRevision !== input.expectedRevision ||
      (previous.action === 'setPublication' &&
        input.action === 'setPublication' &&
        previous.versionId !== input.versionId)
    )
      throw new EnterpriseError('该操作标识已用于其他请求。', 409)
    return workspaceResultSchema.parse(replay.rows[0].result)
  }
  requireRevision(state.document.revision, input.expectedRevision)
  if (
    state.archived &&
    (input.action === 'publishPage' || input.versionId !== null)
  )
    throw new EnterpriseError('知识库已归档，恢复后才能发布。', 409)
  let versionId =
    input.action === 'setPublication' ? input.versionId : state.currentVersionId
  if (input.action === 'publishPage' && state.draftChanged) {
    if (state.versions.length >= knowledgePolicy.versions)
      throw new EnterpriseError(
        '保留的发布版本已达到上限，请联系管理员归档。',
        409,
      )
    const stored = await client.query<{ body: unknown }>(
      'select body from knowledge_note_content where document_id=$1',
      [input.documentId],
    )
    const body = pageContentSchema.parse(stored.rows[0]?.body)
    const text = pagePlainText(body)
    if (!text.trim())
      throw new EnterpriseError('页面没有可发布的文本内容。', 400)
    const bytes = Buffer.from(JSON.stringify(body), 'utf8')
    const snapshotSize = await client.query<{ bytes: number }>(
      'select octet_length(($1::jsonb)::text)::int as bytes',
      [JSON.stringify(body)],
    )
    await requireKnowledgeBudget(
      client,
      bytes.length + snapshotSize.rows[0].bytes,
    )
    versionId = crypto.randomUUID()
    await client.query(
      `insert into knowledge_version(id,document_id,version_number,name,mime_type,size_bytes,sha256,extraction_status,created_by) values($1,$2,$3,$4,'application/vnd.velin.page+json',$5,$6,'complete',$7)`,
      [
        versionId,
        input.documentId,
        (state.versions[0]?.version ?? 0) + 1,
        state.document.title,
        bytes.length,
        createHash('sha256').update(bytes).digest('hex'),
        userId,
      ],
    )
    await client.query(
      'insert into knowledge_source_chunk(version_id,chunk_index,data) values($1,0,$2)',
      [versionId, bytes],
    )
    await client.query(
      'insert into knowledge_page_snapshot(version_id,body) values($1,$2::jsonb)',
      [versionId, JSON.stringify(body)],
    )
    await indexKnowledgeVersion(
      client,
      versionId,
      [{ text, page: null }],
      signal,
    )
  } else if (versionId) {
    const selected = await client.query(
      'select 1 from knowledge_page_snapshot s join knowledge_version v on v.id=s.version_id where v.id=$1 and v.document_id=$2',
      [versionId, input.documentId],
    )
    if (!selected.rowCount)
      throw new EnterpriseError('页面版本不存在或归属不匹配。', 404)
  }
  if (versionId !== state.currentVersionId) {
    await client.query(
      'update knowledge_document set current_version_id=$2,revision=revision+1,updated_at=now() where id=$1',
      [input.documentId, versionId],
    )
    await changeEnterpriseState(
      client,
      userId,
      versionId ? 'knowledge.page_published' : 'knowledge.page_withdrawn',
      input.documentId,
    )
  }
  signal.throwIfAborted()
  const result = {
    action: input.action,
    publication: await readPagePublication(
      client,
      userId,
      input.baseId,
      input.documentId,
    ),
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
