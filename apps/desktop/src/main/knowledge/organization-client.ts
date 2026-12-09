import {
  organizationRequestSchema,
  organizationResultSchema,
  organizationEndpoint,
} from '@velin/contracts/organization'
import { UserFacingError } from '@velin/contracts/error-copy'
import { attachmentUploadHeaders } from '@velin/contracts/attachments'
import { credentialScope, serviceUrl } from '../auth/auth-client'

export async function requestOrganization(
  value: unknown,
  onUnauthorized: () => void,
) {
  const input = organizationRequestSchema.safeParse(value)
  if (!input.success) throw new UserFacingError('组织管理请求无效。')
  const scope = credentialScope.capture(),
    endpoint = organizationEndpoint(input.data.command)
  if (!scope.cookie) {
    onUnauthorized()
    throw new UserFacingError('请先登录。')
  }
  const response = await fetch(`${serviceUrl}${endpoint.path}`, {
    method: endpoint.method,
    credentials: 'omit',
    redirect: 'error',
    headers: {
      Cookie: scope.cookie,
      Origin: serviceUrl,
      'Content-Type': 'application/json',
      [attachmentUploadHeaders.accountId]: input.data.accountId,
    },
    ...('body' in endpoint ? { body: JSON.stringify(endpoint.body) } : {}),
    signal: AbortSignal.any([scope.signal, AbortSignal.timeout(20_000)]),
  })
  const body: unknown = await response.json().catch(() => null)
  if (!scope.isCurrent())
    throw new UserFacingError('登录状态已变化，请重新进入组织管理。')
  if (response.status === 401) {
    onUnauthorized()
    throw new UserFacingError('请先登录。')
  }
  if (response.status === 403)
    return organizationResultSchema.parse({ action: 'accessDenied' })
  if (!response.ok) {
    const message =
      body &&
      typeof body === 'object' &&
      'message' in body &&
      typeof body.message === 'string' &&
      body.message.length < 250
        ? body.message
        : '组织管理操作失败，请稍后重试。'
    throw new UserFacingError(message)
  }
  const command = input.data.command
  const result = organizationResultSchema.safeParse(
    command.action === 'readOrganization'
      ? { action: command.action, organization: body }
      : command.action === 'readGroup'
        ? { action: command.action, group: body }
        : body && typeof body === 'object'
          ? { ...body, action: command.action }
          : null,
  )
  if (!result.success)
    throw new UserFacingError('组织管理数据不完整，请重新读取。')
  return result.data
}
