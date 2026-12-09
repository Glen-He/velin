import 'server-only'

import {
  attachmentLimits,
  attachmentMimeType,
  formatOcrPageRange,
  isImageMimeType,
  parseOcrPageRange,
  type MessageAttachment,
  type MessageAttachmentKind,
  type MessageAttachmentStatus,
  type DocumentExtractionStatus,
} from '@velin/contracts/attachments'
import { readFile } from 'node:fs/promises'
import { isValidStorageText } from '@velin/contracts/policy'
import type { PoolClient } from 'pg'
import { databasePool } from '../database/connection'
import { config } from '../config'
import { DocumentProcessingError, processDocument } from '../documents/process'
import { hasPdfHeader } from '../ocr/pdf'
import { pruneUnreferencedPdfCache } from '../maintenance'
import { consumeAttachmentBudget } from './attachment-budget'
import {
  AttachmentSourceUnavailableError,
  hasAttachmentSource,
  writeAttachmentSourceChunks,
} from './attachment-source'
import {
  removeAttachmentTempFile,
  createAttachmentUploadTempFile,
} from './attachment-temp'
import { logger } from '../logging'

import {
  ChatAttachmentValidationError,
  ChatAttachmentQuotaError,
  ChatAttachmentAccessError,
  AttachmentUploadUnavailableError,
} from './attachment-errors'
export {
  ChatAttachmentValidationError,
  ChatAttachmentQuotaError,
  ChatAttachmentAccessError,
} from './attachment-errors'
import {
  receiveAttachmentStream,
  AttachmentUploadIncompleteError,
} from './attachment-upload'
import {
  reserveAttachmentUpload,
  keepAttachmentUpload,
  claimAttachmentUpload,
  releaseAttachmentUpload,
} from './attachment-upload-lease'
import type { AttachmentUploadLease } from './attachment-upload-lease'

const pendingAttachmentHours = 24

type AttachmentRow = {
  id: string
  message_id: string | null
  kind: MessageAttachmentKind
  name: string
  mime_type: string
  size_bytes: number
  thumbnail: string | null
  status: MessageAttachmentStatus
  extraction_status: DocumentExtractionStatus
  page_count: number | null
  ocr_page_range: string | null
  ocr_error: string | null
  ocr_completed_pages: number
  ocr_failed_pages: number
  ocr_total_pages: number | null
}

type AttachmentImageRow = {
  message_id: string
  data: Buffer
  mime_type: string
}

const attachmentColumns = `id, message_id, kind, name, mime_type, size_bytes,
  thumbnail, status, extraction_status, page_count, ocr_page_range, ocr_error,
  ocr_completed_pages, ocr_failed_pages, ocr_total_pages`

function toAttachment(row: AttachmentRow): MessageAttachment {
  const showsProgress =
    row.status === 'processing' ||
    row.status === 'failed' ||
    row.status === 'canceled'
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    status: row.status,
    ...(row.kind === 'file' ? { extractionStatus: row.extraction_status } : {}),
    ...(row.thumbnail ? { thumbnail: row.thumbnail } : {}),
    ...(row.page_count !== null ? { pageCount: row.page_count } : {}),
    ...(row.ocr_page_range ? { ocrPageRange: row.ocr_page_range } : {}),
    ...(row.ocr_error ? { ocrError: row.ocr_error } : {}),
    ...(showsProgress
      ? {
          progress: {
            completed: row.ocr_completed_pages,
            total: row.ocr_total_pages ?? 0,
            ...(row.ocr_failed_pages > 0
              ? { failed: row.ocr_failed_pages }
              : {}),
          },
        }
      : {}),
  }
}

function sanitizeName(value: string) {
  const filename = value.replace(/^.*[\\/]/, '').trim()
  return [...filename]
    .filter((character) => {
      const codePoint = character.codePointAt(0) ?? 0
      return (
        codePoint >= 0x20 && codePoint !== 0x7f && isValidStorageText(character)
      )
    })
    .slice(0, 200)
    .join('')
}

function hasBytes(bytes: Uint8Array, offset: number, values: number[]) {
  if (bytes.length < offset + values.length) return false
  return values.every((value, index) => bytes[offset + index] === value)
}

function imageSignatureValid(mimeType: string, bytes: Uint8Array) {
  if (mimeType === 'image/png') {
    return hasBytes(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  }
  if (mimeType === 'image/jpeg') {
    return hasBytes(bytes, 0, [0xff, 0xd8, 0xff])
  }
  if (mimeType === 'image/webp') {
    return (
      hasBytes(bytes, 0, [0x52, 0x49, 0x46, 0x46]) &&
      hasBytes(bytes, 8, [0x57, 0x45, 0x42, 0x50])
    )
  }
  return false
}

function parsePageRange(value: string | undefined) {
  if (value === undefined) return { requested: undefined, normalized: null }
  const parsed = parseOcrPageRange(value)
  if (parsed && !parsed.ok) {
    throw new ChatAttachmentValidationError(
      parsed.error === 'limit'
        ? `OCR 页码最多 ${attachmentLimits.pdfOcrPages} 页。`
        : 'OCR 页码格式无效，请使用如 1-3,7 的格式。',
    )
  }
  if (!parsed?.ok) return { requested: undefined, normalized: null }
  return {
    requested: parsed.pages,
    normalized: formatOcrPageRange(parsed.pages),
  }
}

type StoreAttachmentInput = {
  name: string
  sizeBytes: number
  request: Request
  pageRange?: string
  conversationId?: string
  purpose?: 'knowledge'
}

export async function storeAttachment(
  userId: string,
  input: StoreAttachmentInput,
): Promise<MessageAttachment> {
  const name = sanitizeName(input.name)
  const mimeType = attachmentMimeType(name)
  if (!mimeType) throw new ChatAttachmentValidationError('不支持这种文件类型。')
  if (
    isImageMimeType(mimeType) &&
    input.sizeBytes > attachmentLimits.imageBytes
  )
    throw new ChatAttachmentValidationError('图片过大，单张不能超过 5 MB。')
  if (input.pageRange !== undefined && mimeType !== 'application/pdf')
    throw new ChatAttachmentValidationError('OCR 页码仅适用于 PDF。')
  const pageRange = parsePageRange(input.pageRange)
  if (input.request.signal.aborted)
    throw new AttachmentUploadIncompleteError(
      'Attachment reception was interrupted.',
      true,
    )
  const lease = await reserveAttachmentUpload(
    userId,
    input.sizeBytes,
    input.conversationId,
  )
  const active = keepAttachmentUpload(lease, input.request.signal)
  let temporary:
    | Awaited<ReturnType<typeof createAttachmentUploadTempFile>>
    | undefined
  try {
    active.signal.throwIfAborted()
    temporary = await createAttachmentUploadTempFile(lease.id)
    const received = await receiveAttachmentStream(
      input.request,
      temporary.handle,
      input.sizeBytes,
      active.signal,
    )
    // 写完临时文件即关闭写句柄，避免在后续数分钟文档解析期间长期占用文件描述符。
    await temporary.handle.close().catch(() => {})
    return await storeReceivedAttachment(
      userId,
      {
        name,
        mimeType,
        pageRange,
        conversationId: input.conversationId,
        ...received,
        filePath: temporary.path,
        signal: active.signal,
        purpose: input.purpose ?? 'chat',
      },
      lease,
    )
  } catch (error) {
    if (active.signal.reason === 'upload-lease-unavailable')
      throw new AttachmentUploadUnavailableError(
        '暂时无法维持上传预留，请稍后重新添加。',
      )
    if (active.signal.aborted)
      throw new AttachmentUploadIncompleteError(
        'Attachment upload was interrupted.',
        true,
      )
    throw error
  } finally {
    await active.stop()
    let removed = true
    if (temporary) {
      await temporary.handle.close().catch(() => {})
      await removeAttachmentTempFile(temporary.path).catch((error: unknown) => {
        removed = false
        logger.error('attachment.temp_cleanup_failed', { error })
      })
    }
    // 删除失败时保留租约占用，等待维护任务处理，避免立即复用仍占用磁盘的预算。
    if (removed)
      await releaseAttachmentUpload(lease).catch((error: unknown) =>
        logger.error('attachment.upload_lease_failed', { error }),
      )
  }
}

async function storeReceivedAttachment(
  userId: string,
  input: {
    name: string
    mimeType: string
    pageRange: ReturnType<typeof parsePageRange>
    conversationId?: string
    signal: AbortSignal
    filePath: string
    sizeBytes: number
    sha256: string
    headerBytes: Uint8Array
    purpose: 'chat' | 'knowledge'
  },
  uploadLease: AttachmentUploadLease,
): Promise<MessageAttachment> {
  const { name, mimeType, sizeBytes, pageRange } = input
  const kind: MessageAttachmentKind = isImageMimeType(mimeType)
    ? 'image'
    : 'file'
  const isPdf = mimeType === 'application/pdf'

  let textContent = ''
  let thumbnail: string | null = null
  let imageData: Buffer | null = null
  let status: MessageAttachmentStatus = 'ready'
  let sha256: string | null = null
  const generation = crypto.randomUUID()

  if (kind === 'image') {
    const bytes = await readFile(input.filePath)
    if (!imageSignatureValid(mimeType, bytes)) {
      throw new ChatAttachmentValidationError('图片文件格式无效。')
    }
    imageData = Buffer.from(bytes)
  } else if (isPdf) {
    const header = input.headerBytes
    if (!hasPdfHeader(header)) {
      throw new ChatAttachmentValidationError('PDF 文件格式无效。')
    }
    sha256 = input.sha256
  }
  if (isPdf) status = 'processing'
  const retainSource = isPdf || input.purpose === 'knowledge'
  if (retainSource) sha256 = input.sha256

  const sourcePath = input.filePath

  const client = await databasePool.connect()
  const leaseId = crypto.randomUUID()
  let attachmentId: string | undefined
  let row: AttachmentRow

  try {
    await client.query('begin')
    const owner = await client.query(
      'select id from "user" where id = $1 and disabled_at is null for update',
      [userId],
    )
    if (!owner.rowCount)
      throw new ChatAttachmentAccessError('账号不可用，请重新登录。')
    input.signal.throwIfAborted()
    if (input.conversationId) {
      const conversation = await client.query(
        `select 1 from chat_conversation where id = $1 and user_id = $2`,
        [input.conversationId, userId],
      )
      if (conversation.rowCount !== 1) {
        throw new ChatAttachmentAccessError('对话不存在或已经删除。')
      }
    }
    await client.query(
      `delete from chat_attachment
         where user_id = $1 and message_id is null
           and created_at < now() - ($2 || ' hours')::interval`,
      [userId, pendingAttachmentHours],
    )
    if (!isPdf) {
      // 短事务只预留容量；解析在提交后进入受限子进程，不能占住用户行锁。
      await client.query('select pg_advisory_xact_lock(20261022, 2)')
      await client.query(
        'delete from document_processing_lease where expires_at <= now()',
      )
      const leases = await client.query<{ total: number; own: number }>(
        'select count(*)::int as total, count(*) filter (where user_id = $1)::int as own from document_processing_lease',
        [userId],
      )
      if (
        leases.rows[0].own ||
        leases.rows[0].total >= config.documents.concurrency
      ) {
        throw new ChatAttachmentQuotaError('文件处理繁忙，请稍后再添加。')
      }
      await client.query(
        `insert into document_processing_lease (user_id, lease_id, expires_at)
           values ($1, $2, now() + make_interval(secs => $3))`,
        [
          userId,
          leaseId,
          Math.ceil(attachmentLimits.documentProcessingTimeoutMs / 1000) + 60,
        ],
      )
      status = 'processing'
    }

    const id = crypto.randomUUID()
    const inserted = await client.query<AttachmentRow>(
      `insert into chat_attachment
           (id, user_id, kind, name, mime_type, size_bytes, text_content,
            data, thumbnail, status, ocr_page_range, ocr_generation,
            draft_conversation_id, source_sha256, purpose)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
         returning ${attachmentColumns}`,
      [
        id,
        userId,
        kind,
        name,
        mimeType,
        sizeBytes,
        textContent,
        imageData,
        thumbnail,
        status,
        pageRange.normalized,
        generation,
        input.conversationId ?? null,
        sha256,
        input.purpose,
      ],
    )
    row = inserted.rows[0]
    if (!row) throw new Error('Attachment insert did not return a row.')
    attachmentId = id
    await claimAttachmentUpload(client, uploadLease, id)

    if (retainSource && sha256) {
      await client.query(
        `insert into chat_attachment_source
             (attachment_id, user_id, sha256, size_bytes, chunk_count)
           values ($1, $2, $3, $4, 0)`,
        [id, userId, sha256, sizeBytes],
      )
    }

    await client.query('commit')
  } catch (error) {
    await client.query('rollback').catch(() => {})
    throw error
  } finally {
    client.release()
  }

  if (isPdf) {
    try {
      await writeAttachmentSourceChunks({
        attachmentId: attachmentId!,
        userId,
        filePath: sourcePath,
        sizeBytes,
        signal: input.signal,
      })
      input.signal.throwIfAborted()
    } catch (error) {
      await databasePool
        .query(
          'delete from chat_attachment where id = $1 and user_id = $2 and message_id is null',
          [attachmentId, userId],
        )
        .catch((cause: unknown) =>
          logger.error('attachment.cleanup_failed', { error: cause }),
        )
      if (error instanceof AttachmentSourceUnavailableError)
        throw new ChatAttachmentAccessError(
          '附件上传已中断或已移除，请重新添加。',
        )
      throw error
    }
    // 分块已完整提交；投递失败不影响上传结果，worker 的兜底扫描会重新投递。
    try {
      const { enqueuePdfOcr } = await import('../ocr/queue')
      await enqueuePdfOcr(attachmentId!, generation)
    } catch (error) {
      logger.error('ocr.enqueue_failed', {
        error,
        attachmentId: attachmentId!,
      })
    }
    return toAttachment(row!)
  }

  try {
    if (retainSource)
      await writeAttachmentSourceChunks({
        attachmentId: attachmentId!,
        userId,
        filePath: sourcePath,
        sizeBytes,
        signal: input.signal,
      })
    const parsed = await processDocument(
      mimeType,
      sourcePath,
      sizeBytes,
      input.signal,
    )
    input.signal.throwIfAborted()
    textContent = parsed.text
    thumbnail = parsed.thumbnail ?? null
    const updated = await databasePool.query<AttachmentRow>(
      `update chat_attachment set text_content = $3, thumbnail = $4, status = 'ready', extraction_status = $5
         where id = $1 and user_id = $2 and status = 'processing' and message_id is null
           and exists (select 1 from attachment_upload_lease l join "user" u on u.id = l.user_id
             where l.id = $6 and l.user_id = $2 and l.expires_at > now() and u.disabled_at is null)
         returning ${attachmentColumns}`,
      [
        attachmentId,
        userId,
        textContent,
        thumbnail,
        parsed.extractionStatus,
        uploadLease.id,
      ],
    )
    if (!updated.rows[0])
      throw new ChatAttachmentAccessError('附件已移除或处理已取消。')
    return toAttachment(updated.rows[0])
  } catch (error) {
    // 清理失败属于次要问题，不能覆盖文件处理自身的原因。
    await databasePool
      .query(
        "delete from chat_attachment where id = $1 and user_id = $2 and message_id is null and status = 'processing'",
        [attachmentId, userId],
      )
      .catch((cause: unknown) =>
        logger.error('attachment.cleanup_failed', { error: cause }),
      )
    if (error instanceof DocumentProcessingError)
      throw new ChatAttachmentValidationError(error.message)
    throw error
  } finally {
    await databasePool
      .query(
        'delete from document_processing_lease where user_id = $1 and lease_id = $2',
        [userId, leaseId],
      )
      .catch((cause: unknown) =>
        logger.error('attachment.lease_release_failed', { error: cause }),
      )
  }
}

export async function reprocessAttachment(
  userId: string,
  attachmentId: string,
  pageRangeValue: string,
) {
  const pageRange = parsePageRange(pageRangeValue)
  const generation = crypto.randomUUID()
  let row: AttachmentRow | undefined

  const client = await databasePool.connect()
  try {
    await client.query('begin')
    await client.query('select id from "user" where id = $1 for update', [
      userId,
    ])
    if (!(await consumeAttachmentBudget(client, userId))) {
      throw new ChatAttachmentQuotaError('文件处理次数过多，请一小时后重试。')
    }
    const existing = await client.query<{
      kind: MessageAttachmentKind
      mime_type: string
      status: MessageAttachmentStatus
      message_id: string | null
      page_count: number | null
    }>(
      `select kind, mime_type, status, message_id, page_count
       from chat_attachment
       where id = $1 and user_id = $2
       for update`,
      [attachmentId, userId],
    )
    const current = existing.rows[0]
    if (!current || current.message_id) {
      throw new ChatAttachmentAccessError('附件不存在或已经发送。')
    }
    if (current.kind !== 'file' || current.mime_type !== 'application/pdf') {
      throw new ChatAttachmentValidationError('OCR 页码仅适用于 PDF。')
    }
    if (current.status === 'processing') {
      throw new ChatAttachmentAccessError('附件正在识别中，请稍候。')
    }
    if (
      current.page_count !== null &&
      pageRange.requested?.some((page) => page > current.page_count!)
    ) {
      throw new ChatAttachmentValidationError(
        `OCR 页码超出 PDF 范围（共 ${current.page_count} 页）。`,
      )
    }
    if (!(await hasAttachmentSource(client, attachmentId))) {
      throw new ChatAttachmentAccessError(
        'PDF 源文件不可用，请移除后重新添加。',
      )
    }

    const updated = await client.query<AttachmentRow>(
      `update chat_attachment
       set status = 'processing', text_content = '', extraction_status = 'unknown', ocr_page_range = $3,
           ocr_completed_pages = 0, ocr_failed_pages = 0, ocr_total_pages = null,
           ocr_error = null, ocr_generation = $4, ocr_attempt_id = null
       where id = $1 and user_id = $2
       returning ${attachmentColumns}`,
      [attachmentId, userId, pageRange.normalized, generation],
    )
    row = updated.rows[0]
    if (!row) throw new Error('Attachment update did not return a row.')
    await client.query('commit')
  } catch (error) {
    await client.query('rollback').catch(() => {})
    throw error
  } finally {
    client.release()
  }

  // 重新识别已经提交；队列不可用时由 worker 兜底扫描。
  try {
    const { enqueuePdfOcr } = await import('../ocr/queue')
    await enqueuePdfOcr(attachmentId, generation)
  } catch (error) {
    logger.error('ocr.enqueue_failed', { error, attachmentId })
  }
  return toAttachment(row!)
}

export async function listPendingAttachments(
  userId: string,
  conversationId?: string,
  purpose: 'chat' | 'knowledge' = 'chat',
) {
  const result = await databasePool.query<AttachmentRow>(
    `select ${attachmentColumns}
     from chat_attachment
     where user_id = $1 and message_id is null and purpose = $3
       and draft_conversation_id is not distinct from $2::uuid
     order by created_at asc, id asc
     limit 100`,
    [userId, conversationId ?? null, purpose],
  )
  return result.rows.map(toAttachment)
}

export async function loadAttachmentStatus(
  userId: string,
  attachmentId: string,
) {
  const result = await databasePool.query<AttachmentRow>(
    `select ${attachmentColumns}
     from chat_attachment
     where id = $1 and user_id = $2`,
    [attachmentId, userId],
  )
  const row = result.rows[0]
  return row ? toAttachment(row) : null
}

export async function cancelAttachmentProcessing(
  userId: string,
  attachmentId: string,
) {
  const result = await databasePool.query(
    `update chat_attachment
     set status = 'canceled', text_content = '', ocr_error = null,
         ocr_attempt_id = null
     where id = $1 and user_id = $2 and message_id is null
       and status = 'processing'`,
    [attachmentId, userId],
  )
  return result.rowCount === 1
}

export async function deletePendingAttachment(
  userId: string,
  attachmentId: string,
) {
  const client = await databasePool.connect()
  try {
    await client.query('begin')
    await client.query('select id from "user" where id = $1 for update', [
      userId,
    ])
    const result = await client.query(
      `delete from chat_attachment where id = $1 and user_id = $2 and message_id is null`,
      [attachmentId, userId],
    )
    await pruneUnreferencedPdfCache(client, userId)
    await client.query('commit')
    return result.rowCount === 1
  } catch (error) {
    await client.query('rollback').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}

export async function bindAttachments(
  client: PoolClient,
  userId: string,
  messageId: string,
  attachmentIds: string[],
  allowImages: boolean,
  conversationId: string,
) {
  if (attachmentIds.length === 0) return

  const bound = await client.query<{
    id: string
    kind: MessageAttachmentKind
    status: MessageAttachmentStatus
    draft_conversation_id: string | null
    message_id: string | null
  }>(
    `select id, kind, status, draft_conversation_id, message_id from chat_attachment
     where id = any($1::uuid[]) and user_id = $2 and purpose = 'chat' and (message_id is null or message_id = $3)
     for update`,
    [attachmentIds, userId, messageId],
  )
  if (bound.rowCount !== attachmentIds.length) {
    throw new ChatAttachmentAccessError('附件不存在或已经发送。')
  }
  if (bound.rows.some((row) => row.status !== 'ready')) {
    throw new ChatAttachmentAccessError('附件仍在识别中，请稍候再发送。')
  }
  const existingCounts = await client.query<{ images: number; files: number }>(
    `select count(*) filter (where kind = 'image')::int as images,
      count(*) filter (where kind = 'file')::int as files
      from chat_attachment where message_id = $1`,
    [messageId],
  )
  const additions = bound.rows.filter((row) => !row.message_id)
  if (
    additions.filter((row) => row.kind === 'image').length +
      existingCounts.rows[0].images >
      attachmentLimits.maxImages ||
    additions.length +
      existingCounts.rows[0].files +
      existingCounts.rows[0].images >
      attachmentLimits.maxFiles
  ) {
    throw new ChatAttachmentValidationError('单条消息的附件数量超出限制。')
  }
  if (!allowImages && bound.rows.some((row) => row.kind === 'image')) {
    throw new ChatAttachmentAccessError('当前模型不支持图片附件。')
  }
  if (
    bound.rows.some(
      (row) =>
        row.draft_conversation_id !== null &&
        row.draft_conversation_id !== conversationId,
    )
  ) {
    throw new ChatAttachmentAccessError('附件属于其他对话草稿。')
  }

  await client.query(
    `update chat_attachment
     set message_id = $1, draft_conversation_id = null
     where id = any($2::uuid[])`,
    [messageId, attachmentIds],
  )
  await client.query(
    `delete from chat_attachment_source
     where attachment_id = any($1::uuid[])`,
    [attachmentIds],
  )
}

export async function loadAttachmentsByMessage(
  messageIds: string[],
  database: Pick<PoolClient, 'query'> = databasePool,
): Promise<Map<string, MessageAttachment[]>> {
  const attachments = new Map<string, MessageAttachment[]>()
  if (messageIds.length === 0) return attachments

  const result = await database.query<AttachmentRow>(
    `select ${attachmentColumns}
     from chat_attachment
     where message_id = any($1::uuid[])
     order by created_at asc, id asc`,
    [messageIds],
  )
  for (const row of result.rows) {
    if (!row.message_id) continue
    const list = attachments.get(row.message_id) ?? []
    list.push(toAttachment(row))
    attachments.set(row.message_id, list)
  }
  return attachments
}

export async function loadImageDataByMessage(
  client: PoolClient,
  messageIds: string[],
  allowImages = true,
): Promise<{ images: Map<string, string[]>; limited: boolean }> {
  const images = new Map<string, string[]>()
  if (messageIds.length === 0) return { images, limited: false }

  if (!allowImages) {
    const existing = await client.query(
      `select 1 from chat_attachment
       where message_id = any($1::uuid[]) and kind = 'image' limit 1`,
      [messageIds],
    )
    if (existing.rowCount) {
      throw new ChatAttachmentAccessError(
        '当前对话包含图片，请选择支持图片的模型。',
      )
    }
    return { images, limited: false }
  }

  const result = await client.query<
    AttachmentImageRow & { total_count: number }
  >(
    `with candidates as (
       select a.id, a.size_bytes,
         row_number() over (order by m.position desc, a.created_at, a.id) as priority
       from unnest($1::uuid[]) with ordinality as m(message_id, position)
       join chat_attachment a on a.message_id = m.message_id
       where a.kind = 'image'
     ), selected as (
       select id, priority, sum(size_bytes) over (order by priority) as total_bytes
       from candidates where priority <= $2
     )
     select a.message_id, a.data, a.mime_type, (select count(*)::int from candidates) as total_count
     from selected s join chat_attachment a on a.id = s.id
     where s.total_bytes <= $3 order by s.priority`,
    [
      messageIds,
      attachmentLimits.maxPromptImages,
      attachmentLimits.promptImageBytes,
    ],
  )
  for (const row of result.rows) {
    if (!row.data) continue
    const list = images.get(row.message_id) ?? []
    list.push(`data:${row.mime_type};base64,${row.data.toString('base64')}`)
    images.set(row.message_id, list)
  }
  return {
    images,
    limited: (result.rows[0]?.total_count ?? 0) > result.rows.length,
  }
}
