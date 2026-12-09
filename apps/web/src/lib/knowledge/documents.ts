import 'server-only'
import type { KnowledgeDocument } from '@velin/contracts/knowledge'
import { knowledgePolicy } from '@velin/contracts/knowledge'
import {
  indexKnowledgeVersion,
  requireKnowledgeBudget,
  requireWritableBase,
  writeKnowledgeVersion,
} from './write-version'
import { readDocumentParts } from '../chat/document-content'
import { databasePool } from '../database/connection'
import {
  changeEnterpriseState,
  EnterpriseError,
  enterpriseMutation,
  requireEnterpriseAdmin,
  requireRevision,
} from '../enterprise/access'

const documentColumns = `d.id,d.base_id as "baseId",d.kind,d.title,d.revision::text,d.current_version_id as "currentVersionId",
    coalesce((select jsonb_agg(jsonb_build_object('id',v.id,'version',v.version_number,'name',v.name,'extractionStatus',v.extraction_status,'createdAt',floor(extract(epoch from v.created_at)*1000)) order by v.version_number desc) from knowledge_version v where v.document_id=d.id),'[]') as versions`

export async function listKnowledgeDocuments(
  userId: string,
  before?: string,
  baseId?: string,
  search = '',
) {
  await requireEnterpriseAdmin(userId)
  const result = await databasePool.query<KnowledgeDocument>(
    `select ${documentColumns} from knowledge_document d
    where d.deleted_at is null and exists(select 1 from knowledge_base b where b.id=d.base_id and b.owner_user_id is null) and ($2::uuid is null or d.base_id=$2) and ($1::uuid is null or (d.created_at,d.id)<(select created_at,id from knowledge_document where id=$1 and ($2::uuid is null or base_id=$2)))
    and ($3='' or strpos(lower(d.title),lower($3))>0)
    order by d.created_at desc,d.id desc limit 51`,
    [before ?? null, baseId ?? null, search],
  )
  return {
    documents: result.rows.slice(0, 50),
    nextCursor: result.rows.length > 50 ? result.rows[49].id : null,
  }
}

export async function importKnowledgeVersion(
  userId: string,
  input: {
    baseId: string
    documentId: string
    versionId: string
    attachmentId: string
    expectedRevision: string
  },
  signal: AbortSignal,
) {
  await writeKnowledgeVersion(userId, signal, async (client, revision) => {
    const repeated = await client.query<{
      document_id: string
      deleted_at: Date | null
      staging_id: string | null
      created_by: string | null
      base_id: string
    }>(
      'select d.deleted_at,v.document_id,v.staging_id,v.created_by,d.base_id from knowledge_version v join knowledge_document d on d.id=v.document_id where v.id=$1',
      [input.versionId],
    )
    if (repeated.rows[0]) {
      const row = repeated.rows[0]
      if (row.deleted_at)
        throw new EnterpriseError('文件已移入回收站，请先恢复。', 409)
      if (
        row.document_id !== input.documentId ||
        row.base_id !== input.baseId ||
        row.staging_id !== input.attachmentId ||
        row.created_by !== userId
      )
        throw new EnterpriseError('版本标识已被使用，请刷新后再试。', 409)
      return
    }
    await requireWritableBase(client, input.baseId)
    const staged = await client.query<{
      id: string
      name: string
      mime_type: string
      size_bytes: string
      sha256: string
      extraction_status: 'complete' | 'partial' | 'unknown'
      pages: number
      chunk_count: number
    }>(
      `select a.id,a.name,a.mime_type,a.size_bytes::text,s.sha256,a.extraction_status,s.chunk_count,
      (select count(*)::int from chat_attachment_page where attachment_id=a.id) as pages
      from chat_attachment a join chat_attachment_source s on s.attachment_id=a.id
      where a.id=$1 and a.user_id=$2 and a.purpose='knowledge' and a.message_id is null and a.status='ready' and s.chunk_count>0 for update of a`,
      [input.attachmentId, userId],
    )
    const source = staged.rows[0]
    if (!source)
      throw new EnterpriseError(
        '文件尚未处理完成、已过期或无权使用，请重新上传。',
        409,
      )
    if (Number(source.size_bytes) > knowledgePolicy.fileBytes)
      throw new EnterpriseError('公司文件不能超过 50 MiB。', 413)
    const documentCount = await requireKnowledgeBudget(
      client,
      Number(source.size_bytes),
    )
    const document = await client.query<{
      deleted_at: Date | null
      revision: string
      base_id: string
      kind: string
    }>(
      'select deleted_at,revision::text,base_id,kind from knowledge_document where id=$1 for update',
      [input.documentId],
    )
    if (document.rows[0]?.deleted_at)
      throw new EnterpriseError('文件已移入回收站，请先恢复。', 409)
    if (!document.rows[0]) {
      requireRevision('0', input.expectedRevision)
      if (documentCount >= knowledgePolicy.documents)
        throw new EnterpriseError('公司资料数量已达到上限。', 409)
      await client.query(
        'insert into knowledge_document(id,title,base_id) values($1,$2,$3)',
        [input.documentId, source.name, input.baseId],
      )
    } else {
      if (document.rows[0].kind !== 'file')
        throw new EnterpriseError(
          '知识条目请通过编辑正文更新，不能导入文件版本。',
          409,
        )
      if (document.rows[0].base_id !== input.baseId)
        throw new EnterpriseError('目标文件不属于该知识库。', 409)
      requireRevision(document.rows[0].revision, input.expectedRevision)
    }
    const versions = await client.query<{ count: number }>(
      'select count(*)::int as count from knowledge_version where document_id=$1',
      [input.documentId],
    )
    if (versions.rows[0].count >= knowledgePolicy.versions)
      throw new EnterpriseError(
        '该文件的保留版本已达到上限，请联系运维归档。',
        409,
      )
    await client.query(
      `insert into knowledge_version(id,document_id,version_number,name,mime_type,size_bytes,sha256,extraction_status,created_by,staging_id)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        input.versionId,
        input.documentId,
        versions.rows[0].count + 1,
        source.name,
        source.mime_type,
        source.size_bytes,
        source.sha256,
        source.extraction_status,
        userId,
        input.attachmentId,
      ],
    )
    await client.query(
      'insert into knowledge_source_chunk(version_id,chunk_index,data) select $1,chunk_index,data from chat_attachment_source_chunk where attachment_id=$2',
      [input.versionId, input.attachmentId],
    )
    const copied = await client.query<{ bytes: string; count: number }>(
      'select coalesce(sum(octet_length(data)),0)::text as bytes,count(*)::int as count from knowledge_source_chunk where version_id=$1',
      [input.versionId],
    )
    if (
      copied.rows[0].bytes !== source.size_bytes ||
      copied.rows[0].count !== source.chunk_count
    )
      throw new EnterpriseError('文件原文不完整，请重新上传。', 409)
    await indexKnowledgeVersion(
      client,
      input.versionId,
      readDocumentParts(client, {
        id: source.id,
        mimeType: source.mime_type,
        storedPages: source.pages,
      }),
      signal,
    )
    await client.query(
      'update knowledge_document set revision=revision+1,updated_at=now() where id=$1',
      [input.documentId],
    )
    await client.query(
      "insert into enterprise_audit(actor_id,action,target_id,revision) values($1,'knowledge.imported',$2,$3)",
      [userId, input.versionId, revision],
    )
    await client.query('delete from chat_attachment where id=$1', [
      input.attachmentId,
    ])
    signal.throwIfAborted()
  })
}

export async function publishKnowledgeDocument(
  userId: string,
  input: {
    documentId: string
    versionId: string | null
    expectedRevision: string
  },
) {
  await enterpriseMutation(userId, async (client) => {
    const result = await client.query<{
      revision: string
      current_version_id: string | null
      archived: boolean
    }>(
      `select d.revision::text,d.current_version_id,b.archived from knowledge_document d join knowledge_base b on b.id=d.base_id where d.id=$1 and d.deleted_at is null and b.owner_user_id is null and d.kind='file' for update of d`,
      [input.documentId],
    )
    const doc = result.rows[0]
    if (!doc) throw new EnterpriseError('知识资料不存在。', 404)
    if (doc.current_version_id === input.versionId) return
    if (input.versionId && doc.archived)
      throw new EnterpriseError('知识库已归档，请先恢复后再发布。', 409)
    requireRevision(doc.revision, input.expectedRevision)
    if (input.versionId) {
      const version = await client.query(
        'select 1 from knowledge_version where id=$1 and document_id=$2',
        [input.versionId, input.documentId],
      )
      if (!version.rowCount) throw new EnterpriseError('文件版本不存在。', 404)
    }
    await client.query(
      'update knowledge_document set current_version_id=$2,revision=revision+1,updated_at=now() where id=$1',
      [input.documentId, input.versionId],
    )
    await changeEnterpriseState(
      client,
      userId,
      input.versionId ? 'knowledge.published' : 'knowledge.withdrawn',
      input.documentId,
    )
  })
}
