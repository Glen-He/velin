import type { Pool } from 'pg'
import { config } from '../config'
import { logger } from '../logging'
import { pruneAttachmentUploadFiles } from './attachment-temp'

// 也由普通 Node 启动入口调用，不引入只允许 Next 服务端打包的模块。
export async function pruneAttachmentUploads(database: Pick<Pool, 'query'>) {
  const uploads = await database.query<{ id: string }>(
    'select id::text from attachment_upload_lease where expires_at > now()',
  )
  await pruneAttachmentUploadFiles(
    new Set(uploads.rows.map((row) => row.id)),
    config.documents.uploadLeaseMs,
  )
  // 只回收失去上传所有权且尚未完成接收/解析的记录；已交给 OCR 的完整 PDF 保留供队列恢复。
  await database.query(
    `delete from chat_attachment a using attachment_upload_lease l
     where l.attachment_id = a.id and l.expires_at <= now() and a.message_id is null and a.status = 'processing'
       and (a.mime_type <> 'application/pdf' or exists (
         select 1 from chat_attachment_source s where s.attachment_id = a.id and s.chunk_count = 0
       ))`,
  )
  await database.query(
    'delete from attachment_upload_lease where expires_at <= now()',
  )
}

export function startAttachmentUploadCleanup(database: Pick<Pool, 'query'>) {
  let pending: Promise<void> | undefined
  let stopped = false
  const tick = () => {
    if (stopped || pending) return
    pending = pruneAttachmentUploads(database)
      .catch((error: unknown) =>
        logger.error('attachment.temp_prune_failed', { error }),
      )
      .finally(() => {
        pending = undefined
      })
  }
  tick()
  const timer = setInterval(tick, 60_000)
  timer.unref()
  return async () => {
    stopped = true
    clearInterval(timer)
    await pending
  }
}
