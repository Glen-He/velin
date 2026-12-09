import type { Pool } from 'pg'
import { createRequestLimiter } from '../http/rate-limit'

type Scope = 'send' | 'verify' | 'passkey-options'
const rules = {
  send: { max: 3, windowMs: 60_000 },
  verify: { max: 5, windowMs: 60_000 },
  'passkey-options': { max: 5, windowMs: 60_000 },
} as const

// 一次原子 upsert 在标签页、会话与进程之间累计尝试。
// 复用认证库的数据库计数器存储，以独立命名空间隔离。
export function createVerificationLimiter(database: Pick<Pool, 'query'>) {
  const attempt = createRequestLimiter(database)
  return {
    attempt(userId: string, scope: Scope) {
      return attempt(`velin:security:${scope}:${userId}`, rules[scope])
    },
  }
}
