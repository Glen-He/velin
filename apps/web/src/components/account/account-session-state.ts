import { isRecord } from '@velin/contracts/value'

// 网络或服务故障不能等同于服务端明确返回的未登录。
export function accountSessionState({
  authenticated,
  pending,
  error,
  retrying = false,
}: {
  authenticated: boolean
  pending: boolean
  error: unknown
  retrying?: boolean
}) {
  if (authenticated) return 'ready'
  if (retrying) return 'unavailable'
  if (pending) return 'pending'
  if (error && !(isRecord(error) && error.status === 401)) return 'unavailable'
  return 'signedOut'
}
