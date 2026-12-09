import 'server-only'
import type { PoolClient } from 'pg'
import { databasePool } from '../database/connection'
import { EnterpriseError } from '../enterprise/access'
import { knowledgeAccessSql } from './retrieval'

export async function readKnowledgeSourcePage(
  client: PoolClient,
  userId: string,
  versionId: string,
  page: number | null,
  after: number,
) {
  const result = await client.query<{
    name: string
    version: number
    extractionStatus: string
    chunkCount: number
    characterCount: number
  }>(
    `select v.name,v.version_number as version,v.extraction_status as "extractionStatus",
      (select count(*)::int from knowledge_chunk where version_id=v.id) as "chunkCount",
      (select coalesce(sum(length(content)),0)::int from knowledge_chunk where version_id=v.id) as "characterCount" from knowledge_version v join knowledge_document d on d.id=v.document_id where v.id=$2 and ${knowledgeAccessSql}`,
    [userId, versionId],
  )
  if (!result.rows[0])
    throw new EnterpriseError('资料不存在、已撤回或无权访问。', 404)
  const chunks = await client.query<{
    position: number
    page: number | null
    content: string
  }>(
    `select position,page,content from knowledge_chunk where version_id=$1 and position>$2 and ($3::int is null or page=$3) order by position limit 21`,
    [versionId, after, page],
  )
  return {
    ...result.rows[0],
    chunks: chunks.rows.slice(0, 20),
    next: chunks.rows.length > 20 ? chunks.rows[19].position : null,
  }
}
export async function readKnowledgeSource(
  userId: string,
  versionId: string,
  page: number | null,
  after = -1,
) {
  const client = await databasePool.connect()
  try {
    await client.query('begin isolation level repeatable read read only')
    const result = await readKnowledgeSourcePage(
      client,
      userId,
      versionId,
      page,
      after,
    )
    await client.query('commit')
    return result
  } catch (error) {
    await client.query('rollback').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}
export async function downloadKnowledgeSource(
  userId: string,
  versionId: string,
  signal: AbortSignal,
) {
  const metadata = await databasePool.query<{
    name: string
    size_bytes: string
    kind: string
    mime_type: string
  }>(
    `select v.name,v.size_bytes::text,d.kind,v.mime_type from knowledge_version v join knowledge_document d on d.id=v.document_id where v.id=$2 and ${knowledgeAccessSql}`,
    [userId, versionId],
  )
  const source = metadata.rows[0]
  if (!source) throw new EnterpriseError('资料不存在、已撤回或无权访问。', 404)
  let index = 0,
    total = 0,
    closed = false
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (closed || signal.aborted) {
        closed = true
        controller.close()
        return
      }
      try {
        const result = await databasePool.query<{ data: Buffer }>(
          `select s.data from knowledge_source_chunk s join knowledge_version v on v.id=s.version_id join knowledge_document d on d.id=v.document_id where v.id=$2 and s.chunk_index=$3 and ${knowledgeAccessSql}`,
          [userId, versionId, index],
        )
        if (closed || signal.aborted) {
          closed = true
          controller.close()
          return
        }
        const chunk = result.rows[0]?.data
        if (!chunk || total + chunk.length > Number(source.size_bytes))
          throw new EnterpriseError('资料已变化或下载未完成，请重新读取。', 409)
        index++
        total += chunk.length
        controller.enqueue(chunk)
        if (total === Number(source.size_bytes)) {
          closed = true
          controller.close()
        }
      } catch (error) {
        if (!closed) {
          closed = true
          controller.error(error)
        }
      }
    },
    cancel() {
      closed = true
    },
  })
  return new Response(body, {
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Length': source.size_bytes,
      'Content-Disposition': `attachment; filename="document"; filename*=UTF-8''${encodeURIComponent(source.kind === 'note' ? `${source.name}${source.mime_type === 'application/vnd.velin.page+json' ? '.page.json' : '.txt'}` : source.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}
