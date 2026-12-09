import 'server-only'

import { attachmentLimits } from '@velin/contracts/attachments'
import { PgBoss } from 'pg-boss'
import type { Db } from 'pg-boss'
import type { PoolClient } from 'pg'
import { config } from '../config'
import { databasePool } from '../database/connection'
import { logger } from '../logging'

export const ocrQueueName = 'chat-pdf-ocr'
export const ocrDeadLetterQueueName = 'chat-pdf-ocr-failed'

export type OcrJobData = {
  attachmentId: string
  generation: string
}

// 任务租约必须覆盖完整 OCR 预算；心跳继续证明进程存活，避免长任务被重复领取。
const ocrJobExpireSeconds =
  Math.ceil(attachmentLimits.pdfOcrBudgetMs / 1000) + 300

const runtime = globalThis as typeof globalThis & {
  velinOcrQueue?: Promise<PgBoss>
}

async function createQueue() {
  const boss = new PgBoss({
    connectionString: config.databaseUrl,
    application_name: 'velin-ocr-queue',
    schema: 'pgboss',
    max: 5,
  })
  boss.on('error', (error: unknown) => {
    logger.error('ocr.queue_error', { error })
  })
  try {
    const started = await boss.start()
    await started.createQueue('chat-context-maintenance', {
      retryLimit: 3,
      retryDelay: 15,
      retryBackoff: true,
      expireInSeconds: 420,
      deleteAfterSeconds: 86400,
    })
    await started.createQueue(ocrDeadLetterQueueName)
    const options = {
      retryLimit: 1,
      retryDelay: 30,
      retryBackoff: true,
      expireInSeconds: ocrJobExpireSeconds,
      heartbeatSeconds: 60,
      deleteAfterSeconds: 60 * 60,
      deadLetter: ocrDeadLetterQueueName,
    }
    await started.createQueue(ocrQueueName, options)
    await started.updateQueue(ocrQueueName, options)
    return started
  } catch (error) {
    await boss.stop({ graceful: false, close: true }).catch(() => {})
    throw error
  }
}

export function getOcrQueue() {
  if (!runtime.velinOcrQueue) {
    const pending = createQueue()
    runtime.velinOcrQueue = pending
    void pending.catch(() => {
      if (runtime.velinOcrQueue === pending) runtime.velinOcrQueue = undefined
    })
  }
  return runtime.velinOcrQueue
}

export function pgBossDb(client: PoolClient): Db {
  return {
    executeSql: async (text, values) => {
      const result = await client.query(text, values)
      return { rows: result.rows }
    },
  }
}

export async function enqueuePdfOcr(
  attachmentId: string,
  generation: string,
  client?: PoolClient,
) {
  const boss = await getOcrQueue()
  const data: OcrJobData = { attachmentId, generation }
  return boss.send(ocrQueueName, data, {
    id: generation,
    retryLimit: 1,
    retryDelay: 30,
    retryBackoff: true,
    expireInSeconds: ocrJobExpireSeconds,
    ...(client ? { db: pgBossDb(client) } : {}),
  })
}

// 上传/重新识别提交后可能投递失败；worker 定期扫描仍是 processing 的 PDF，
// 用同一 generation 作为 job id，pg-boss 会自然去重。
async function drainPendingPdfOcr(limit = 20) {
  const rows = await databasePool.query<{
    id: string
    ocr_generation: string
  }>(
    `select a.id::text, a.ocr_generation::text
     from chat_attachment a
     join chat_attachment_source s on s.attachment_id = a.id
     where a.status = 'processing' and a.message_id is null
       and a.mime_type = 'application/pdf'
       and a.ocr_attempt_id is null and s.chunk_count > 0
     order by a.created_at
     limit $1`,
    [limit],
  )
  let enqueued = 0
  for (const row of rows.rows) {
    try {
      await enqueuePdfOcr(row.id, row.ocr_generation)
      enqueued += 1
    } catch (error) {
      logger.error('ocr.outbox_dispatch_failed', {
        error,
        attachmentId: row.id,
      })
    }
  }
  return enqueued
}

export function startPdfOcrOutboxDrainer(intervalMs = 5_000) {
  let stopped = false
  let running: Promise<void> | null = null
  const tick = () => {
    if (stopped || running) return
    running = drainPendingPdfOcr()
      .then(() => undefined)
      .catch((error: unknown) => {
        logger.error('ocr.outbox_drain_failed', { error })
      })
      .finally(() => {
        running = null
      })
  }
  void tick()
  const timer = setInterval(tick, intervalMs)
  timer.unref()
  return async () => {
    stopped = true
    clearInterval(timer)
    await running
  }
}

export async function stopOcrQueue() {
  const pending = runtime.velinOcrQueue
  runtime.velinOcrQueue = undefined
  if (!pending) return
  const boss = await pending.catch(() => null)
  await boss
    ?.stop({ graceful: true, timeout: 10_000, close: true })
    .catch(() => {})
}
