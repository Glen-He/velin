import 'server-only'
import { z } from 'zod'
import type { PoolClient } from 'pg'
import { getOcrQueue, pgBossDb } from '../ocr/queue'
import { databasePool } from '../database/connection'
import { learnMemory } from './memory-learning'
import { ensureSummary } from './context'
import { deepseek } from './model'
import { logger } from '../logging'
import { selectRecentTurns, type ContextMessage } from './context-policy'

export const contextQueueName = 'chat-context-maintenance'
const jobSchema = z
  .object({
    conversationId: z.uuid(),
    sourceMessageId: z.uuid(),
    revision: z.string().regex(/^\d+$/),
    throughSequence: z.string().regex(/^\d+$/),
    requestId: z.uuid().optional(),
  })
  .strict()
export async function queueContextJob(
  client: PoolClient,
  conversationId: string,
  messageId: string,
) {
  await client.query(
    `insert into chat_context_outbox (message_id, conversation_id)
     values ($1, $2) on conflict (message_id) do nothing`,
    [messageId, conversationId],
  )
}

async function enqueueContextJob(
  client: PoolClient,
  conversationId: string,
  messageId: string,
) {
  const result = await client.query<{
    conversation_id: string
    source_message_id: string
    revision: string
    through_sequence: string
    request_id: string | null
  }>(
    `select c.id as conversation_id, c.context_revision::text as revision, a.sequence::text as through_sequence, a.request_id,
    (select id from chat_context_message chat_message where conversation_id = c.id and active and role = 'user' and sequence < a.sequence order by sequence desc limit 1) as source_message_id
    from chat_conversation c join chat_context_message a on a.conversation_id = c.id where c.id = $1 and a.id = $2 and a.active`,
    [conversationId, messageId],
  )
  const row = result.rows[0]
  if (!row?.source_message_id) return
  const boss = await getOcrQueue()
  await boss.send(
    contextQueueName,
    {
      conversationId,
      sourceMessageId: row.source_message_id,
      revision: row.revision,
      throughSequence: row.through_sequence,
      ...(row.request_id ? { requestId: row.request_id } : {}),
    },
    { id: messageId, db: pgBossDb(client) },
  )
}

const maxOutboxAttempts = 10

// 只把未投递的 outbox 行交给 pg-boss；使用 FOR UPDATE SKIP LOCKED + 事务原子投递，
// 并按尝试次数优先排序且设置上限，避免多实例竞态或毒丸行永久队头阻塞新对话。
export async function drainContextOutbox(limit = 50) {
  let dispatched = 0
  for (let index = 0; index < limit; index += 1) {
    const client = await databasePool.connect()
    try {
      await client.query('begin')
      const locked = await client.query<{
        message_id: string
        conversation_id: string
      }>(
        `select message_id::text, conversation_id::text
         from chat_context_outbox
         where dispatched_at is null and attempts < $1
         order by attempts asc, created_at asc
         limit 1
         for update skip locked`,
        [maxOutboxAttempts],
      )
      const row = locked.rows[0]
      if (!row) {
        await client.query('rollback')
        break
      }
      try {
        await enqueueContextJob(client, row.conversation_id, row.message_id)
        await client.query(
          `update chat_context_outbox
           set dispatched_at = now(), attempts = attempts + 1, last_error = null
           where message_id = $1 and dispatched_at is null`,
          [row.message_id],
        )
        await client.query('commit')
        dispatched += 1
      } catch (error) {
        await client.query('rollback').catch(() => {})
        await databasePool
          .query(
            `update chat_context_outbox
             set attempts = attempts + 1, last_error = left($2, 500)
             where message_id = $1 and dispatched_at is null`,
            [
              row.message_id,
              error instanceof Error ? error.message : String(error),
            ],
          )
          .catch(() => {})
        logger.error('chat.context_outbox_dispatch_failed', {
          error,
          messageId: row.message_id,
        })
      }
    } catch (error) {
      await client.query('rollback').catch(() => {})
      throw error
    } finally {
      client.release()
    }
  }
  return dispatched
}

export function startContextOutboxDrainer(intervalMs = 5_000) {
  let stopped = false
  let running: Promise<void> | null = null
  const tick = () => {
    if (stopped || running) return
    running = drainContextOutbox()
      .then(() => undefined)
      .catch((error: unknown) => {
        logger.error('chat.context_outbox_drain_failed', { error })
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

export async function startContextWorker() {
  const boss = await getOcrQueue()
  await boss.work(
    contextQueueName,
    { localConcurrency: 1, batchSize: 1 },
    async (jobs) => {
      for (const job of jobs) {
        const startedAt = performance.now()
        try {
          const data = jobSchema.parse(job.data)
          const signal = AbortSignal.any([
            job.signal,
            AbortSignal.timeout(360_000),
          ])
          const owner = await databasePool.query<{ user_id: string }>(
            'select user_id from chat_conversation where id = $1 and context_revision = $2',
            [data.conversationId, data.revision],
          )
          if (!owner.rows[0]) continue
          if (!deepseek) throw new Error('Model service is not configured.')
          await learnMemory({ ...data, signal })
          const rows = await databasePool.query<ContextMessage>(
            `select * from (select id, sequence::text, role, content, status from chat_context_message chat_message where conversation_id = $1 and active and sequence <= $2 order by chat_message.sequence desc limit 64) recent order by sequence::bigint`,
            [data.conversationId, data.throughSequence],
          )
          const first = selectRecentTurns(rows.rows)[0]
          if (first)
            await ensureSummary({
              conversationId: data.conversationId,
              revision: data.revision,
              userId: owner.rows[0].user_id,
              before: first.sequence,
              signal,
              requestId: data.requestId,
            })
          logger.info('chat.context_finished', {
            generationId: data.requestId,
            durationMs: Math.round(performance.now() - startedAt),
            outcome: 'completed',
          })
        } catch (error) {
          logger.error('chat.context_failed', {
            error,
            durationMs: Math.round(performance.now() - startedAt),
          })
          throw error
        }
      }
    },
  )
}
