import 'server-only'
import type { Pool, PoolClient } from 'pg'
import type { DocumentExtractionStatus } from '@velin/contracts/attachments'
import { UserFacingError } from '@velin/contracts/error-copy'
import { databasePool } from '../database/connection'
import { splitDocument } from './context-policy'

type DocumentDatabase = Pick<Pool | PoolClient, 'query'>
export type ConversationDocument = {
  id: string
  name: string
  mimeType: string
  extractionStatus: DocumentExtractionStatus
  bytes: number
  parts: number
  storedPages: number
}

export async function listConversationDocuments(
  userId: string,
  conversationId: string,
) {
  const result = await databasePool.query<ConversationDocument>(
    `select a.id, a.name, a.mime_type as "mimeType", a.extraction_status as "extractionStatus",
       case when p.pages > 0 then p.bytes else octet_length(a.text_content) end::int as bytes,
       case when p.pages > 0 then p.parts else 1 end::int as parts,
       p.pages::int as "storedPages"
     from chat_attachment a join chat_message m on m.id = a.message_id
     join chat_conversation c on c.id = m.conversation_id
     left join lateral (
       select count(*) as pages, coalesce(sum(octet_length(coalesce(retrieval_text,text_content))) filter (where retrieval_included),0) as bytes,
         count(*) filter (where retrieval_included and length(trim(coalesce(retrieval_text,text_content))) > 0) as parts
       from chat_attachment_page where attachment_id = a.id and a.mime_type = 'application/pdf'
     ) p on true
     where c.id = $1 and c.user_id = $2 and m.active and a.kind = 'file' and a.status = 'ready'
     order by m.sequence, a.id`,
    [conversationId, userId],
  )
  return result.rows
}

// 逐页读取完整原文，预览用的十万字符汇总不参与 PDF 检索范围判断。
export async function* readDocumentParts(
  database: DocumentDatabase,
  file: Pick<ConversationDocument, 'id' | 'mimeType' | 'storedPages'>,
) {
  let after = 0
  if (file.mimeType === 'application/pdf' && file.storedPages > 0) {
    while (true) {
      const result = await database.query<{
        page_number: number
        text_content: string
      }>(
        `select page_number, coalesce(retrieval_text,text_content) as text_content from chat_attachment_page
         where attachment_id = $1 and page_number > $2 and retrieval_included order by page_number limit 16`,
        [file.id, after],
      )
      for (const row of result.rows) {
        after = row.page_number
        if (row.text_content.trim())
          yield { page: row.page_number, text: row.text_content }
      }
      if (result.rows.length < 16) break
    }
    return
  }
  // 未保留逐页原文的附件仍可提供已有文字，页码与覆盖范围不能凭正文猜测。
  const result = await database.query<{ text_content: string }>(
    'select text_content from chat_attachment where id = $1',
    [file.id],
  )
  const text = result.rows[0]?.text_content
  if (text?.trim()) yield { page: null, text }
}

export async function indexConversationDocuments(
  userId: string,
  files: ConversationDocument[],
  signal: AbortSignal,
) {
  for (const file of files) {
    signal.throwIfAborted()
    const client = await databasePool.connect()
    try {
      await client.query('begin')
      const current = await client.query(
        `select id from chat_attachment where id = $1 and user_id = $2 and status = 'ready' for update`,
        [file.id, userId],
      )
      if (!current.rowCount)
        throw new UserFacingError('资料已变化，请重新发送。')
      const indexed = await client.query(
        'select 1 from chat_document_index where attachment_id = $1',
        [file.id],
      )
      if (!indexed.rowCount) {
        await client.query(
          'delete from chat_document_chunk where attachment_id = $1',
          [file.id],
        )
        let position = 0
        for await (const part of readDocumentParts(client, file)) {
          const chunks = splitDocument(part.text, part.page).map((chunk) => ({
            ...chunk,
            position: position++,
          }))
          for (let start = 0; start < chunks.length; start += 100) {
            signal.throwIfAborted()
            await client.query(
              `insert into chat_document_chunk(attachment_id, position, page, content, terms)
               select $1, x.position, x.page, x.content, x.terms
               from jsonb_to_recordset($2::jsonb) as x(position int, page int, content text, terms text[])`,
              [file.id, JSON.stringify(chunks.slice(start, start + 100))],
            )
          }
        }
        signal.throwIfAborted()
        await client.query(
          'insert into chat_document_index(attachment_id) values ($1)',
          [file.id],
        )
      }
      await client.query('commit')
    } catch (error) {
      await client.query('rollback').catch(() => {})
      throw error
    } finally {
      client.release()
    }
  }
}
