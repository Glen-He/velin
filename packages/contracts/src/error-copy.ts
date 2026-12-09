import { isRecord } from './value.js'
import { passwordPolicyMessage } from './policy.js'

export class UserFacingError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UserFacingError'
  }
}

const codeCopy: Readonly<Record<string, string>> = {
  INVALID_EMAIL: '请输入有效的邮箱地址。',
  PASSWORD_POLICY_VIOLATION: passwordPolicyMessage,
  INVALID_EMAIL_OR_PASSWORD: '邮箱或密码不正确。',
  INVALID_PASSWORD: '密码不正确，请重新输入。',
  INVALID_OTP: '验证码不正确，请重新输入。',
  OTP_EXPIRED: '验证码已过期，请重新发送。',
  TOO_MANY_REQUESTS: '尝试次数过多，请稍后再试。',
  USER_NOT_FOUND: '没有找到该账号。',
  USER_ALREADY_EXISTS: '该邮箱已注册，请直接登录。',
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: '该邮箱已注册，请直接登录。',
  PASSWORD_TOO_SHORT: '密码太短，请按密码要求重新输入。',
  PASSWORD_TOO_LONG: '密码太长，请按密码要求重新输入。',
  INVALID_CODE: '验证码不正确，请重新输入。',
  INVALID_BACKUP_CODE: '恢复码不正确，请重新输入。',
  TOO_MANY_ATTEMPTS: '验证错误次数过多，请重新获取验证码后再试。',
  TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE: '验证错误次数过多，请重新发起登录验证。',
  ACCOUNT_TEMPORARILY_LOCKED:
    '登录验证失败次数过多，账号已暂时锁定，请稍后再试。',
  INVALID_TWO_FACTOR_COOKIE: '双重认证已过期，请返回登录重试。',
  PASSWORD_COMPROMISED: '该密码已在公开泄露列表中出现，请更换其他密码。',
  EMAIL_ALREADY_IN_USE: '该邮箱已被其他账号使用，请更换邮箱。',
  EMAIL_IS_THE_SAME: '新邮箱与当前邮箱相同，请输入其他邮箱。',
  EMAIL_NOT_VERIFIED: '请先完成邮箱验证。',
  SESSION_EXPIRED: '登录已过期，请重新登录。',
  ACCOUNT_DISABLED: '该账号已停用，请联系公司管理员。',
  REGISTRATION_RESTRICTED: '当前未开放此账号注册，请联系公司管理员。',
}

const messageCopy: ReadonlyArray<readonly [RegExp, string]> = [
  [/too many requests|rate limit/i, codeCopy.TOO_MANY_REQUESTS],
  [/too many attempts/i, codeCopy.TOO_MANY_ATTEMPTS],
  [/temporarily locked/i, codeCopy.ACCOUNT_TEMPORARILY_LOCKED],
  [/invalid two[- ]factor cookie/i, codeCopy.INVALID_TWO_FACTOR_COOKIE],
  [/email already in use/i, codeCopy.EMAIL_ALREADY_IN_USE],
  [/email is the same/i, codeCopy.EMAIL_IS_THE_SAME],
  [/invalid email or password/i, codeCopy.INVALID_EMAIL_OR_PASSWORD],
  [/invalid password/i, codeCopy.INVALID_PASSWORD],
  [/invalid (?:otp|verification code)/i, codeCopy.INVALID_OTP],
  [/otp expired|verification code.*expired/i, codeCopy.OTP_EXPIRED],
  [/no account found/i, codeCopy.USER_NOT_FOUND],
  [/email or password is required/i, '请填写邮箱和密码。'],
  [/already pending/i, '上一次通行密钥请求还没有结束，请稍后重试。'],
]

// 两个界面共用显示边界；未知诊断不直接进入用户界面。
export function errorMessage(
  error: unknown,
  fallback = '操作没有完成，请稍后重试。',
): string {
  if (!isRecord(error)) return fallback
  if (typeof error.code === 'string' && codeCopy[error.code]) {
    return codeCopy[error.code]
  }
  const message = typeof error.message === 'string' ? error.message.trim() : ''
  if (!message || message.length > 500) return fallback
  for (const [pattern, copy] of messageCopy) {
    if (pattern.test(message)) return copy
  }
  return /\p{Script=Han}/u.test(message) ? message : fallback
}
