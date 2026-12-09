import { z } from 'zod'
import { isValidStorageText } from '@velin/contracts/policy'
import {
  knowledgeImportSchema,
  knowledgePublicationSchema,
} from '@velin/contracts/knowledge'
import { knowledgeApi } from '@/lib/knowledge/api'
import { jsonResponse } from '@/lib/http/response'
import {
  importKnowledgeVersion,
  listKnowledgeDocuments,
  publishKnowledgeDocument,
} from '@/lib/knowledge/documents'
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const GET = knowledgeApi(async (request, userId) => {
  const url = new URL(request.url)
  const before = z
    .uuid()
    .optional()
    .safeParse(url.searchParams.get('before') ?? undefined)
  const base = z
    .uuid()
    .optional()
    .safeParse(url.searchParams.get('baseId') ?? undefined)
  if (!base.success || url.searchParams.getAll('baseId').length > 1)
    return jsonResponse({ message: '知识库参数无效。' }, 400)
  if (!before.success || url.searchParams.getAll('before').length > 1)
    return jsonResponse({ message: '分页参数无效。' }, 400)
  const search = z
    .string()
    .trim()
    .max(200)
    .refine(isValidStorageText)
    .safeParse(url.searchParams.get('search') ?? '')
  if (!search.success || url.searchParams.getAll('search').length > 1)
    return jsonResponse({ message: '搜索条件无效。' }, 400)
  return jsonResponse(
    await listKnowledgeDocuments(userId, before.data, base.data, search.data),
  )
})
export const POST = knowledgeApi(async (request, userId) => {
  const input = knowledgeImportSchema.safeParse(
    await request.json().catch(() => null),
  )
  if (!input.success)
    return jsonResponse({ message: '文件版本资料无效。' }, 400)
  await importKnowledgeVersion(
    userId,
    input.data,
    AbortSignal.any([request.signal, AbortSignal.timeout(60_000)]),
  )
  return jsonResponse({ ok: true })
})
export const PATCH = knowledgeApi(async (request, userId) => {
  const input = knowledgePublicationSchema.safeParse(
    await request.json().catch(() => null),
  )
  if (!input.success) return jsonResponse({ message: '发布资料无效。' }, 400)
  await publishKnowledgeDocument(userId, input.data)
  return jsonResponse({ ok: true })
})
