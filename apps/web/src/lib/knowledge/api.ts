import 'server-only'
import { withApiBoundary } from '../http/api-handler'
import { jsonResponse } from '../http/response'
import { auth } from '../auth/server'
import { isSessionActive } from '../auth/account-access'
import { config } from '../config'
import { EnterpriseError, requireEnterpriseAdmin } from '../enterprise/access'
import { attachmentUploadHeaders } from '@velin/contracts/attachments'
import { databasePool } from '../database/connection'
import { createRequestLimiter } from '../http/rate-limit'
import { rateLimitedResponse } from '../http/response'
const limit = createRequestLimiter(databasePool)

export function knowledgeApi<T = unknown>(
  handler: (request: Request, userId: string, context: T) => Promise<Response>,
  options: { rawBody?: boolean; admin?: boolean; workspace?: boolean } = {},
) {
  return withApiBoundary<T>(
    async (request, context) => {
      try {
        if (
          request.method !== 'GET' &&
          request.headers.get('origin') !== new URL(config.appUrl).origin
        )
          return jsonResponse({ message: '请求来源无效。' }, 403)
        if (
          request.method !== 'GET' &&
          !options.rawBody &&
          request.headers
            .get('content-type')
            ?.split(';', 1)[0]
            .trim()
            .toLowerCase() !== 'application/json'
        )
          return jsonResponse({ message: '请求格式无效。' }, 400)
        const session = await auth.api.getSession({ headers: request.headers })
        if (
          !session ||
          !(await isSessionActive(session.user.id, session.session.id))
        )
          return jsonResponse({ message: '请先登录。' }, 401)
        const intendedAccount = request.headers.get(
          attachmentUploadHeaders.accountId,
        )
        if (
          (request.method !== 'GET' || intendedAccount !== null) &&
          intendedAccount !== session.user.id
        )
          return jsonResponse(
            { message: '登录状态已变化，请刷新后再操作。' },
            409,
          )
        const quota = await limit(
          `${options.workspace ? 'workspace' : 'knowledge'}:${request.method === 'GET' ? 'read' : 'write'}:${session.user.id}`,
          {
            max: options.workspace ? 120 : request.method === 'GET' ? 120 : 30,
            windowMs: 60_000,
          },
        )
        if (!quota.allowed)
          return rateLimitedResponse(
            quota.retryAfterSeconds,
            '公司资料操作过于频繁，请稍后重试。',
          )
        try {
          if (options.admin !== false)
            await requireEnterpriseAdmin(session.user.id)
          const response = await handler(request, session.user.id, context)
          response.headers.set('Cache-Control', 'no-store')
          return response
        } catch (error) {
          if (error instanceof EnterpriseError)
            return jsonResponse(
              {
                message: error.message,
                ...(error.code ? { code: error.code } : {}),
              },
              error.status,
              {
                'Cache-Control': 'no-store',
              },
            )
          throw error
        }
      } finally {
        if (options.rawBody) void request.body?.cancel().catch(() => {})
      }
    },
    { rawBody: options.rawBody },
  )
}
