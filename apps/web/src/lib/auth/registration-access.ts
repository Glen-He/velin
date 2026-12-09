import 'server-only'
import { APIError } from 'better-auth/api'
import { z } from 'zod'
import { config } from '../config'
import { databasePool } from '../database/connection'

export const registrationEmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email())

// 只控制新账号准入，不把邮箱审批当成对现有账号或公司资料的授权。
export async function assertRegistrationAllowed(email: string) {
  if (config.registrationMode === 'open') return
  const parsed = registrationEmailSchema.safeParse(email)
  if (config.registrationMode === 'allowlist' && parsed.success) {
    const result = await databasePool.query(
      'select 1 from registration_access where email=$1 and expires_at > CURRENT_TIMESTAMP',
      [parsed.data],
    )
    if (result.rowCount) return
  }
  throw APIError.fromStatus('FORBIDDEN', {
    code: 'REGISTRATION_RESTRICTED',
    message: '当前未开放此账号注册，请联系公司管理员。',
  })
}

export async function updateRegistrationAccess(input: {
  email: string
  action: 'allow' | 'revoke'
  actor: string
  days?: number
}) {
  const email = registrationEmailSchema.parse(input.email)
  const actor = z.string().trim().min(1).max(128).parse(input.actor)
  const days = z
    .number()
    .int()
    .min(1)
    .max(30)
    .parse(input.days ?? 7)
  const client = await databasePool.connect()
  try {
    await client.query('begin')
    let expiresAt: Date | null = null
    if (input.action === 'allow') {
      const result = await client.query<{ expires_at: Date }>(
        `insert into registration_access(email,expires_at) values($1,now()+$2*interval '1 day')
         on conflict(email) do update set expires_at=excluded.expires_at,updated_at=now()
         returning expires_at`,
        [email, days],
      )
      expiresAt = result.rows[0].expires_at
    } else {
      await client.query('delete from registration_access where email=$1', [
        email,
      ])
    }
    await client.query(
      'insert into registration_access_audit(email,action,actor,expires_at) values($1,$2,$3,$4)',
      [email, input.action, actor, expiresAt],
    )
    await client.query('commit')
    return { email, expiresAt }
  } catch (error) {
    await client.query('rollback').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}
