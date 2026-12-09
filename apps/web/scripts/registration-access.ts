import { userInfo } from 'node:os'
import { databasePool } from '../src/lib/database/connection'
import {
  registrationEmailSchema,
  updateRegistrationAccess,
} from '../src/lib/auth/registration-access'

// 运维命令只使用显式配置的数据库；不提供面向公众的管理员入口。
const [action, rawEmail, rawDays, ...extra] = process.argv.slice(2)
try {
  const email = registrationEmailSchema.safeParse(rawEmail)
  const days = rawDays === undefined ? 7 : Number(rawDays)
  if (
    (action !== 'allow' && action !== 'revoke') ||
    !email.success ||
    extra.length ||
    (action === 'revoke' && rawDays !== undefined) ||
    !Number.isInteger(days) ||
    days < 1 ||
    days > 30
  ) {
    throw new Error(
      'Usage: registration:access allow <email> [days:1-30] | revoke <email>',
    )
  }
  const result = await updateRegistrationAccess({
    action,
    email: email.data,
    days,
    actor: userInfo().username,
  })
  process.stdout.write(
    JSON.stringify({
      event: 'registration.access_changed',
      action,
      ...result,
    }) + '\n',
  )
} finally {
  await databasePool.end()
}
