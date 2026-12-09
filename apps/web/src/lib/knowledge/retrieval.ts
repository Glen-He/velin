import 'server-only'
import { rank } from './workspace-access'
import type { PoolClient } from 'pg'
import type { KnowledgeSource } from '@velin/contracts/knowledge'
import { knowledgePolicy } from '@velin/contracts/knowledge'
import { truncateText } from '@velin/contracts/policy'
import { databasePool } from '../database/connection'
import { retrievalTerms } from '../chat/context-policy'
import {
  EnterpriseError,
  requireEnterpriseAdmin,
  enterpriseRevision,
} from '../enterprise/access'

// 只把当前发布版本和当前授权范围内的候选交给后续模型。
export const knowledgeAccessSql = `d.deleted_at is null and exists(select 1 from "user" account where account.id=$1 and account.disabled_at is null and account."emailVerified")
  and exists(select 1 from knowledge_base b where b.id=d.base_id and b.scope='organization' and ${rank}>0 and (${rank}>=3 or (not b.archived and d.current_version_id=v.id)))`

type KnowledgeSearchRow = KnowledgeSource & {
  content: string
  score: number
  matchedTerms: string[]
}
function prepareKnowledgeQuery(question: string, queries: string[]) {
  const terms = [
    ...new Set([question, ...queries].flatMap(retrievalTerms)),
  ].slice(0, 96)
  const match = /第\s*(\d+)\s*页/u.exec(question)?.[1]
  const page = match ? Number(match) : null
  const pageNumber =
    page !== null && (!Number.isSafeInteger(page) || page < 1 || page > 1000)
      ? 0
      : page
  return { terms, pageNumber }
}
async function searchKnowledgeChunks(
  client: PoolClient,
  userId: string,
  terms: string[],
  pageNumber: number | null,
  baseId?: string,
) {
  return await client.query<KnowledgeSearchRow>(
    `with ranked as (
      select k.id as "chunkId",k.version_id as "versionId",d.id as "documentId",v.name as name,v.version_number as version,k.page,k.content,v.extraction_status as "extractionStatus",
        array(select term from unnest(k.terms) term where term=any($2::text[])) as "matchedTerms",
        (select count(*) from unnest(k.terms) term where term=any($2::text[]))::float/sqrt(greatest(1,cardinality(k.terms))) as score,
        row_number() over(partition by v.id order by (select count(*) from unnest(k.terms) term where term=any($2::text[])) desc,k.position) as rank
      from knowledge_chunk k join knowledge_version v on v.id=k.version_id join knowledge_document d on d.id=v.document_id
      where ($5::uuid is null or d.base_id=$5) and d.current_version_id=v.id and exists(select 1 from knowledge_base b where b.id=d.base_id and not b.archived) and ${knowledgeAccessSql} and k.terms && $2::text[] and ($3::int is null or k.page=$3)
    ) select * from ranked where rank<=2 order by score desc,"versionId","chunkId" limit $4`,
    [userId, terms, pageNumber, knowledgePolicy.sources, baseId ?? null],
  )
}
function sourceFromRow(row: KnowledgeSearchRow): KnowledgeSource {
  return {
    documentId: row.documentId,
    versionId: row.versionId,
    chunkId: row.chunkId,
    name: row.name,
    version: row.version,
    page: row.page,
    extractionStatus: row.extractionStatus,
    excerpt: truncateText(row.content, knowledgePolicy.sourceExcerptCharacters),
  }
}
type PersonalPageRow = {
  id: string
  title: string
  baseName: string
  scope: 'personal' | 'organization'
  text: string
  score: number
}

// 读取用户显式 @ 关联的知识库页面（支持个人空间与有权的团队空间），服务端独立复核权限。
async function readReferencedKnowledgePages(
  client: PoolClient,
  userId: string,
  documentIds: readonly string[],
) {
  if (!documentIds.length) return []
  const rows = await client.query<{
    id: string
    title: string
    baseName: string
    scope: 'personal' | 'organization'
    text: string
  }>(
    `select d.id,
        case when b.owner_user_id is null and ${rank}=1 then coalesce((select v.name from knowledge_version v where v.id=d.current_version_id),d.title) else d.title end as title,
        b.name as "baseName",
        b.scope,
        case
          when d.kind='file' then coalesce((select left(string_agg(k.content, E'\n\n' order by k.position), 12000) from knowledge_chunk k where k.version_id=d.current_version_id), '')
          when b.owner_user_id is null and ${rank}=1 then coalesce((select left(string_agg(k.content, E'\n\n' order by k.position), 12000) from knowledge_chunk k where k.version_id=d.current_version_id), '')
          else coalesce((select left(n.plain_text, 12000) from knowledge_note_content n where n.document_id=d.id), '')
        end as text
     from knowledge_document d
     join knowledge_base b on b.id=d.base_id
     where d.id=any($2::uuid[]) and d.deleted_at is null and not b.archived and ${rank}>0
       and (b.owner_user_id is not null or ${rank}>1 or d.current_version_id is not null)
     limit 3`,
    [userId, documentIds],
  )
  return rows.rows.filter((row) => row.text.trim().length > 0)
}

// 检索当前用户个人空间（我的资料）中的相关页面；严格限定 owner_user_id=$1，不与公司权限交叉。
async function searchPersonalKnowledgePages(
  client: PoolClient,
  userId: string,
  terms: string[],
  excludeIds: readonly string[],
): Promise<PersonalPageRow[]> {
  if (!terms.length) return []
  const keywords = terms.slice(0, 12)
  const rows = await client.query<PersonalPageRow>(
    `select d.id, d.title, b.name as "baseName", b.scope, left(n.plain_text, 4000) as text,
       (select count(*)::int from unnest($2::text[]) kw
        where position(lower(kw) in lower(d.title || ' ' || n.plain_text)) > 0) as score
     from knowledge_document d
     join knowledge_base b on b.id=d.base_id
     join knowledge_note_content n on n.document_id=d.id
     where b.owner_user_id=$1 and b.scope='personal' and not b.archived
       and d.deleted_at is null and d.kind='note'
       and not (d.id=any($3::uuid[]))
       and exists(
         select 1 from unnest($2::text[]) kw
         where position(lower(kw) in lower(d.title || ' ' || n.plain_text)) > 0
       )
     order by score desc, d.updated_at desc
     limit 3`,
    [userId, keywords, excludeIds],
  )
  return rows.rows.filter((row) => row.score > 0 && row.text.trim().length > 0)
}

export async function retrieveKnowledgeContext(
  userId: string,
  question: string,
  queries: string[],
  signal: AbortSignal,
  documentIds: readonly string[] = [],
) {
  signal.throwIfAborted()
  const client = await databasePool.connect()
  try {
    await client.query('begin isolation level repeatable read read only')
    const revision = await enterpriseRevision(client)
    const { terms, pageNumber } = prepareKnowledgeQuery(question, queries)
    const [result, referencedPages, personalPages] = await Promise.all([
      searchKnowledgeChunks(client, userId, terms, pageNumber),
      readReferencedKnowledgePages(client, userId, documentIds),
      searchPersonalKnowledgePages(client, userId, terms, documentIds),
    ])
    const sources = result.rows.map(sourceFromRow)
    await client.query('commit')
    signal.throwIfAborted()
    const personalSections: string[] = []
    for (const page of referencedPages) {
      personalSections.push(
        `[用户指定参考页面｜${page.baseName} / ${page.title}｜${page.scope === 'personal' ? '个人资料' : '团队资料'}]\n${JSON.stringify(page.text)}`,
      )
    }
    for (const page of personalPages) {
      personalSections.push(
        `[个人知识库｜${page.baseName} / ${page.title}]\n${JSON.stringify(page.text)}`,
      )
    }
    return {
      revision,
      sources,
      referencedOrganization: referencedPages.some(
        (page) => page.scope === 'organization',
      ),
      personalReferenceText: personalSections.join('\n\n'),
      referenceText: result.rows
        .map(
          (row, index) =>
            `[公司${index + 1}｜${row.name}｜版本${row.version}${row.page ? `｜第${row.page}页` : ''}｜${row.extractionStatus === 'complete' ? '已完整提取' : '仅能确认已提取内容'}]\n${JSON.stringify(row.content)}`,
        )
        .join('\n\n'),
    }
  } catch (error) {
    await client.query('rollback').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}

// 与聊天复用同一候选查询、权限过滤、每文档配额和排序；测试仅限定当前知识库。
export async function testKnowledgeRetrieval(
  userId: string,
  baseId: string,
  query: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  const started = performance.now()
  const client = await databasePool.connect()
  try {
    await client.query('begin isolation level repeatable read read only')
    await requireEnterpriseAdmin(userId, client)
    const base = await client.query<{ archived: boolean; scope: string }>(
      'select archived,scope from knowledge_base where id=$1',
      [baseId],
    )
    if (!base.rows[0] || base.rows[0].scope !== 'organization')
      throw new EnterpriseError('知识库不存在。', 404)
    if (base.rows[0].archived)
      throw new EnterpriseError('知识库已归档，请恢复后再测试检索。', 409)
    const revision = await enterpriseRevision(client)
    const { terms, pageNumber } = prepareKnowledgeQuery(query, [])
    const stats = await client.query<{
      publishedDocuments: number
      indexedChunks: number
    }>(
      `select count(distinct d.id)::int as "publishedDocuments",count(k.id)::int as "indexedChunks"
      from knowledge_document d left join knowledge_chunk k on k.version_id=d.current_version_id
      where d.base_id=$1 and d.deleted_at is null and d.current_version_id is not null`,
      [baseId],
    )
    const result = await searchKnowledgeChunks(
      client,
      userId,
      terms,
      pageNumber,
      baseId,
    )
    await client.query('commit')
    signal.throwIfAborted()
    return {
      revision,
      mode: 'lexical' as const,
      query,
      elapsedMs: Math.round(performance.now() - started),
      ...stats.rows[0],
      terms,
      results: result.rows.map((row) => ({
        source: sourceFromRow(row),
        content: row.content,
        score: row.score,
        matchedTerms: row.matchedTerms,
      })),
    }
  } catch (error) {
    await client.query('rollback').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}
