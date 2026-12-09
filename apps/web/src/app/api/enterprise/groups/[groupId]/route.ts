import { z } from 'zod'
import {
  enterpriseGroupUpdateSchema,
  enterpriseGroupDeleteSchema,
} from '@velin/contracts/knowledge'
import { knowledgeApi } from '@/lib/knowledge/api'
import { jsonResponse } from '@/lib/http/response'
import {
  readEnterpriseGroup,
  updateEnterpriseGroup,
  deleteEnterpriseGroup,
} from '@/lib/enterprise/groups'
import { EnterpriseError } from '@/lib/enterprise/access'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
function groupId(request: Request) {
  const parsed = z
    .uuid()
    .safeParse(new URL(request.url).pathname.split('/').at(-1))
  if (!parsed.success) throw new EnterpriseError('权限组地址无效。', 400)
  return parsed.data.toLowerCase()
}
export const GET = knowledgeApi(async (request, userId) =>
  jsonResponse(await readEnterpriseGroup(userId, groupId(request))),
)
export const PATCH = knowledgeApi(async (request, userId) => {
  const input = enterpriseGroupUpdateSchema.safeParse(
    await request.json().catch(() => null),
  )
  if (!input.success)
    return jsonResponse({ message: '权限组设置无效，请核对后重试。' }, 400)
  await updateEnterpriseGroup(userId, groupId(request), input.data)
  return jsonResponse({ ok: true })
})
export const DELETE = knowledgeApi(async (request, userId) => {
  const input = enterpriseGroupDeleteSchema.safeParse(
    await request.json().catch(() => null),
  )
  if (!input.success)
    return jsonResponse({ message: '请刷新权限组后再试。' }, 400)
  await deleteEnterpriseGroup(
    userId,
    groupId(request),
    input.data.expectedRevision,
  )
  return jsonResponse({ ok: true })
})
