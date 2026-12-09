import 'server-only'
import type { Pool, PoolClient } from 'pg'
import { attachmentLimits } from '@velin/contracts/attachments'
import { databasePool } from '../database/connection'
import { config } from '../config'
import { logger } from '../logging'
import { consumeAttachmentBudget } from './attachment-budget'
import {
  AttachmentUploadUnavailableError,
  ChatAttachmentAccessError,
  ChatAttachmentQuotaError,
  ChatAttachmentValidationError,
} from './attachment-errors'

export const uploadLeaseDurationMs = config.documents.uploadLeaseMs
export type AttachmentUploadLease = {
  id: string
  userId: string
  sizeBytes: number
}

export async function reserveAttachmentUpload(
  userId: string,
  sizeBytes: number,
  conversationId?: string,
  pool: Pick<Pool, 'connect'> = databasePool,
): Promise<AttachmentUploadLease> {
  if (
    !Number.isSafeInteger(sizeBytes) ||
    sizeBytes <= 0 ||
    sizeBytes > attachmentLimits.fileBytes
  )
    throw new ChatAttachmentValidationError('附件内容长度无效或超出上限。')
  const client = await pool.connect()
  try {
    await client.query('begin')
    // 先等待账号，再取得全局短事务容量闸门，避免一个被锁账号阻塞其他上传。
    const user = await client.query(
      'select id from "user" where id = $1 and disabled_at is null for update',
      [userId],
    )
    if (!user.rowCount)
      throw new ChatAttachmentAccessError('账号不可用，请重新登录。')
    if (conversationId) {
      const conversation = await client.query(
        'select 1 from chat_conversation where id = $1 and user_id = $2',
        [conversationId, userId],
      )
      if (!conversation.rowCount)
        throw new ChatAttachmentAccessError('对话不存在或已经删除。')
    }
    await client.query('select pg_advisory_xact_lock(20261026, 1)')
    const capacity = await client.query<{
      count: number
      bytes: string
      own: number
      pending_count: number
      pending_bytes: string
    }>(
      `select count(*)::int as count, coalesce(sum(size_bytes),0)::text as bytes,
         count(*) filter (where user_id = $1)::int as own,
         count(*) filter (where user_id = $1 and attachment_id is null)::int as pending_count,
         coalesce(sum(size_bytes) filter (where user_id = $1 and attachment_id is null),0)::text as pending_bytes
       from attachment_upload_lease where expires_at > now()`,
      [userId],
    )
    const current = capacity.rows[0]
    if (current.own >= 2)
      throw new ChatAttachmentQuotaError(
        '同时上传的文件过多，请等待当前上传完成。',
      )
    if (
      current.count >= config.documents.uploadConcurrency ||
      Number(current.bytes) + sizeBytes > config.documents.uploadBytes
    )
      throw new ChatAttachmentQuotaError('文件上传繁忙，请稍后重试。')
    const pending = await client.query<{ count: number; bytes: string }>(
      `select count(*)::int as count, coalesce(sum(size_bytes),0)::text as bytes from chat_attachment
       where user_id = $1 and message_id is null and created_at >= now() - interval '24 hours'`,
      [userId],
    )
    if (
      pending.rows[0].count + current.pending_count >=
        attachmentLimits.maxFiles * 4 ||
      Number(pending.rows[0].bytes) +
        Number(current.pending_bytes) +
        sizeBytes >
        attachmentLimits.pendingBytes
    )
      throw new ChatAttachmentQuotaError('待发送附件占用过多，请先发送或移除。')
    if (!(await consumeAttachmentBudget(client, userId)))
      throw new ChatAttachmentQuotaError('文件处理次数过多，请一小时后重试。')
    const lease = { id: crypto.randomUUID(), userId, sizeBytes }
    await client.query(
      `insert into attachment_upload_lease(id,user_id,size_bytes,expires_at) values ($1,$2,$3,now()+make_interval(secs => $4))`,
      [lease.id, userId, sizeBytes, uploadLeaseDurationMs / 1000],
    )
    await client.query('commit')
    return lease
  } catch (error) {
    await client.query('rollback').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}

export async function claimAttachmentUpload(
  client: PoolClient,
  lease: AttachmentUploadLease,
  attachmentId: string,
) {
  const result = await client.query(
    `update attachment_upload_lease set attachment_id = $4
     where id = $1 and user_id = $2 and size_bytes = $3 and attachment_id is null and expires_at > now()
       and exists (select 1 from chat_attachment a where a.id = $4 and a.user_id = $2 and a.size_bytes = $3)`,
    [lease.id, lease.userId, lease.sizeBytes, attachmentId],
  )
  if (result.rowCount !== 1)
    throw new AttachmentUploadUnavailableError(
      '上传预留已失效，请重新添加附件。',
    )
}

export function keepAttachmentUpload(
  lease: AttachmentUploadLease,
  parent: AbortSignal,
  renewEveryMs = 60_000,
) {
  const controller = new AbortController()
  const signal = AbortSignal.any([parent, controller.signal])
  let running: Promise<void> | undefined
  let stopped = false
  const deadline = setTimeout(
    () => controller.abort('upload-timeout'),
    attachmentLimits.uploadTimeoutMs +
      attachmentLimits.documentProcessingTimeoutMs,
  )
  deadline.unref()
  const timer = setInterval(() => {
    if (stopped || running || signal.aborted) return
    running = databasePool
      .query(
        `update attachment_upload_lease l set expires_at = now()+make_interval(secs => $3)
       where id = $1 and user_id = $2 and expires_at > now()
         and exists (select 1 from "user" u where u.id = $2 and u.disabled_at is null)`,
        [lease.id, lease.userId, uploadLeaseDurationMs / 1000],
      )
      .then((result) => {
        if (!stopped && result.rowCount !== 1)
          controller.abort('upload-lease-unavailable')
      })
      .catch((error: unknown) => {
        if (!stopped) controller.abort('upload-lease-unavailable')
        logger.error('attachment.upload_lease_failed', { error })
      })
      .finally(() => {
        running = undefined
      })
  }, renewEveryMs)
  timer.unref()
  return {
    signal,
    async stop() {
      stopped = true
      clearInterval(timer)
      clearTimeout(deadline)
      await running
    },
  }
}

export async function releaseAttachmentUpload(lease: AttachmentUploadLease) {
  await databasePool.query(
    'delete from attachment_upload_lease where id = $1 and user_id = $2',
    [lease.id, lease.userId],
  )
}
