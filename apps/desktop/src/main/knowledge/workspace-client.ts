import {
  workspaceRequestSchema,
  workspaceResultSchema,
} from '@velin/contracts/knowledge-workspace'
import { UserFacingError } from '@velin/contracts/error-copy'
import { credentialScope, serviceUrl } from '../auth/auth-client'
import { attachmentUploadHeaders } from '@velin/contracts/attachments'

export async function requestKnowledgeWorkspace(
  value: unknown,
  onUnauthorized: () => void,
) {
  const input = workspaceRequestSchema.safeParse(value)
  if (!input.success) throw new UserFacingError('知识库请求无效。')
  const scope = credentialScope.capture()
  if (!scope.cookie) {
    onUnauthorized()
    throw new UserFacingError('请先登录。')
  }
  const response = await fetch(`${serviceUrl}/api/knowledge/workspace`, {
    method: 'POST',
    credentials: 'omit',
    redirect: 'error',
    headers: {
      Cookie: scope.cookie,
      Origin: serviceUrl,
      'Content-Type': 'application/json',
      [attachmentUploadHeaders.accountId]: input.data.accountId,
    },
    body: JSON.stringify(input.data.command),
    signal: AbortSignal.any([scope.signal, AbortSignal.timeout(25_000)]),
  })
  const body: unknown = await response.json().catch(() => null)
  if (!scope.isCurrent())
    throw new UserFacingError('登录状态已变化，请重新进入知识库。')
  if (response.status === 401) {
    onUnauthorized()
    throw new UserFacingError('请先登录。')
  }
  if (!response.ok) {
    const message =
      body &&
      typeof body === 'object' &&
      'message' in body &&
      typeof body.message === 'string' &&
      body.message.length < 250
        ? body.message
        : '知识库操作失败，请稍后重试。'
    throw new UserFacingError(message)
  }
  const result = workspaceResultSchema.safeParse(body)
  if (!result.success || result.data.action !== input.data.command.action)
    throw new UserFacingError('知识库数据不完整，请重新读取。')
  return result.data
}
