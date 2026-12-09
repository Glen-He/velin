import 'server-only'
import type { PoolClient } from 'pg'
import { knowledgePolicy } from '@velin/contracts/knowledge'
import { databasePool } from '../database/connection'
import {
  EnterpriseError,
  enterpriseRevision,
  requireEnterpriseAdmin,
} from '../enterprise/access'
import { splitDocument } from '../chat/context-policy'

// 文件入库在短事务中授权与提交；容量和索引规则同时供结构化页面发布使用。
export async function writeKnowledgeVersion(
  userId: string,
  signal: AbortSignal,
  task: (client: PoolClient, revision: string) => Promise<void>,
) {
  signal.throwIfAborted()
  const client = await databasePool.connect()
  try {
    await client.query('begin')
    await client.query('select id from "user" where id=$1 for update', [userId])
    const revision = await enterpriseRevision(client, true)
    await requireEnterpriseAdmin(userId, client)
    await client.query('select pg_advisory_xact_lock(20261026,3)')
    await task(client, revision)
    signal.throwIfAborted()
    await client.query('commit')
  } catch (error) {
    await client.query('rollback').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}

export async function requireWritableBase(client: PoolClient, baseId: string) {
  const base = await client.query<{ archived: boolean }>(
    'select archived from knowledge_base where id=$1 and owner_user_id is null for share',
    [baseId],
  )
  if (!base.rows[0])
    throw new EnterpriseError('知识库不存在，请刷新后重新选择。', 404)
  if (base.rows[0].archived)
    throw new EnterpriseError('知识库已归档，请先恢复后再保存资料。', 409)
}

const personalKnowledgeStorageBytes = 512 * 1024 * 1024

export async function requireKnowledgeBudget(
  client: PoolClient,
  bytes: number,
  ownerUserId: string | null = null,
) {
  if (bytes > knowledgePolicy.fileBytes)
    throw new EnterpriseError('单个资料超出容量上限。', 409)
  if (ownerUserId) {
    // 个人空间按账号独立核算容量，避免单个用户挤占全公司知识库配额。
    const personal = await client.query<{ bytes: string; documents: number }>(
      `select (
         (select coalesce(sum(octet_length(n.body::text)),0) from knowledge_note_content n join knowledge_document d on d.id=n.document_id join knowledge_base b on b.id=d.base_id where b.owner_user_id=$1)
         +(select coalesce(sum(a.size_bytes),0) from knowledge_asset a join knowledge_base b on b.id=a.base_id where b.owner_user_id=$1)
       )::text as bytes,
       (select count(*)::int from knowledge_document d join knowledge_base b on b.id=d.base_id where b.owner_user_id=$1) as documents`,
      [ownerUserId],
    )
    if (Number(personal.rows[0].bytes) + bytes > personalKnowledgeStorageBytes)
      throw new EnterpriseError('个人资料存储已达到上限，请清理后再试。', 409)
    return personal.rows[0].documents
  }
  const budget = await client.query<{ bytes: string; documents: number }>(
    `select (
       (select coalesce(sum(v.size_bytes),0) from knowledge_version v join knowledge_document d on d.id=v.document_id join knowledge_base b on b.id=d.base_id where b.owner_user_id is null)
       +(select coalesce(sum(octet_length(n.body::text)),0) from knowledge_note_content n join knowledge_document d on d.id=n.document_id join knowledge_base b on b.id=d.base_id where b.owner_user_id is null)
       +(select coalesce(sum(octet_length(s.body::text)),0) from knowledge_page_snapshot s join knowledge_version v on v.id=s.version_id join knowledge_document d on d.id=v.document_id join knowledge_base b on b.id=d.base_id where b.owner_user_id is null)
       +(select coalesce(sum(octet_length(content)),0) from knowledge_page_migration_backup)
       +(select coalesce(sum(a.size_bytes),0) from knowledge_asset a join knowledge_base b on b.id=a.base_id where b.owner_user_id is null)
     )::text as bytes,
     (select count(*)::int from knowledge_document d join knowledge_base b on b.id=d.base_id where b.owner_user_id is null) as documents`,
  )
  if (Number(budget.rows[0].bytes) + bytes > knowledgePolicy.storageBytes)
    throw new EnterpriseError('公司资料存储已达到上限，请联系运维处理。', 409)
  return budget.rows[0].documents
}

export async function indexKnowledgeVersion(
  client: PoolClient,
  versionId: string,
  parts:
    | AsyncIterable<{ text: string; page: number | null }>
    | Iterable<{ text: string; page: number | null }>,
  signal: AbortSignal,
) {
  let position = 0
  for await (const part of parts) {
    const chunks = splitDocument(part.text, part.page).map((chunk) => ({
      ...chunk,
      id: crypto.randomUUID(),
      position: position++,
    }))
    for (let start = 0; start < chunks.length; start += 100) {
      signal.throwIfAborted()
      await client.query(
        `insert into knowledge_chunk(id,version_id,position,page,content,terms) select x.id,$1,x.position,x.page,x.content,x.terms from jsonb_to_recordset($2::jsonb) x(id uuid,position int,page int,content text,terms text[])`,
        [versionId, JSON.stringify(chunks.slice(start, start + 100))],
      )
    }
  }
  if (!position) throw new EnterpriseError('资料没有可发布的文本内容。', 400)
}
