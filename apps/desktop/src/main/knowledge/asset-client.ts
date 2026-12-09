import { readFile, stat, writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { BrowserWindow, dialog } from 'electron'
import { attachmentUploadHeaders } from '@velin/contracts/attachments'
import {
  knowledgeAssetHeaders,
  knowledgeAssetLimits,
  knowledgeAssetReadRequestSchema,
  knowledgeAssetSaveRequestSchema,
  knowledgeAssetSizeLimit,
  knowledgeAssetUploadResultSchema,
  knowledgeAssetUploadSchema,
  type KnowledgeAssetData,
} from '@velin/contracts/knowledge-asset'
import { UserFacingError, errorMessage } from '@velin/contracts/error-copy'
import { credentialScope, serviceUrl } from '../auth/auth-client'

function messageFrom(body: unknown, fallback: string) {
  return errorMessage(body, fallback)
}

export async function uploadKnowledgeAsset(
  value: unknown,
  onUnauthorized: () => void,
) {
  const input = knowledgeAssetUploadSchema.safeParse(value)
  if (!input.success) throw new UserFacingError('页面附件请求无效。')
  const scope = credentialScope.capture()
  if (!scope.cookie) {
    onUnauthorized()
    throw new UserFacingError('请先登录。')
  }
  const limit = knowledgeAssetSizeLimit(input.data.kind)
  let bytes: Uint8Array
  if (input.data.bytes) {
    if (input.data.bytes.byteLength > limit)
      throw new UserFacingError(
        input.data.kind === 'image'
          ? '图片不能超过 5 MB。'
          : '文件不能超过 50 MB。',
      )
    bytes = input.data.bytes
  } else {
    const filePath = input.data.filePath!
    const details = await stat(filePath).catch(() => null)
    if (!details?.isFile())
      throw new UserFacingError('所选文件已移动或不可读取。')
    if (details.size <= 0 || details.size > limit)
      throw new UserFacingError(
        input.data.kind === 'image'
          ? '图片不能超过 5 MB。'
          : '文件不能超过 50 MB。',
      )
    bytes = await readFile(filePath)
    if (bytes.byteLength !== details.size || bytes.byteLength > limit)
      throw new UserFacingError('文件大小已经变化，请重新选择。')
  }

  let response: Response
  try {
    response = await fetch(`${serviceUrl}/api/knowledge/assets`, {
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      headers: {
        Cookie: scope.cookie,
        Origin: serviceUrl,
        'Content-Type': 'application/octet-stream',
        [attachmentUploadHeaders.accountId]: input.data.accountId,
        [attachmentUploadHeaders.fileName]: encodeURIComponent(input.data.name),
        [knowledgeAssetHeaders.baseId]: input.data.baseId,
        [knowledgeAssetHeaders.documentId]: input.data.documentId,
        [knowledgeAssetHeaders.kind]: input.data.kind,
      },
      body: bytes,
      signal: AbortSignal.any([scope.signal, AbortSignal.timeout(120_000)]),
    })
  } catch {
    throw new UserFacingError('上传页面附件失败，请检查网络后重试。')
  }
  const body: unknown = await response.json().catch(() => null)
  if (!scope.isCurrent())
    throw new UserFacingError('登录状态已变化，请重新进入知识库。')
  if (response.status === 401) {
    onUnauthorized()
    throw new UserFacingError('请先登录。')
  }
  if (!response.ok)
    throw new UserFacingError(
      messageFrom(body, '上传页面附件失败，请稍后重试。'),
    )
  const result = knowledgeAssetUploadResultSchema.safeParse(body)
  if (!result.success)
    throw new UserFacingError('页面附件数据不完整，请重新上传。')
  return result.data.asset
}

export async function readKnowledgeAsset(
  value: unknown,
  onUnauthorized: () => void,
): Promise<KnowledgeAssetData> {
  const input = knowledgeAssetReadRequestSchema.safeParse(value)
  if (!input.success) throw new UserFacingError('页面附件请求无效。')
  const scope = credentialScope.capture()
  if (!scope.cookie) {
    onUnauthorized()
    throw new UserFacingError('请先登录。')
  }
  let response: Response
  try {
    response = await fetch(
      `${serviceUrl}/api/knowledge/assets/${input.data.assetId}`,
      {
        redirect: 'error',
        credentials: 'omit',
        headers: {
          Cookie: scope.cookie,
          Origin: serviceUrl,
          [attachmentUploadHeaders.accountId]: input.data.accountId,
        },
        signal: AbortSignal.any([scope.signal, AbortSignal.timeout(60_000)]),
      },
    )
  } catch {
    throw new UserFacingError('加载页面附件失败，请稍后重试。')
  }
  if (!scope.isCurrent())
    throw new UserFacingError('登录状态已变化，请重新进入知识库。')
  if (response.status === 401) {
    await response.body?.cancel().catch(() => {})
    onUnauthorized()
    throw new UserFacingError('请先登录。')
  }
  if (response.status === 404) {
    await response.body?.cancel().catch(() => {})
    throw new UserFacingError('页面附件不存在或无权读取。')
  }
  const mimeType = response.headers
    .get('content-type')
    ?.split(';', 1)[0]
    .trim()
    .toLowerCase()
  if (!response.ok || !response.body || !mimeType) {
    await response.body?.cancel().catch(() => {})
    throw new UserFacingError('加载页面附件失败，请稍后重试。')
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { value: chunk, done } = await reader.read()
      if (done) break
      size += chunk.byteLength
      if (size > knowledgeAssetLimits.fileBytes)
        throw new UserFacingError('页面附件超过可读取大小。')
      chunks.push(chunk)
    }
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw error
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { bytes, mimeType, sizeBytes: size }
}

export async function saveKnowledgeAsset(
  value: unknown,
  onUnauthorized: () => void,
  parentWindow?: BrowserWindow | null,
) {
  const input = knowledgeAssetSaveRequestSchema.safeParse(value)
  if (!input.success) throw new UserFacingError('页面附件请求无效。')
  const defaultName = [...basename(input.data.name)]
    .filter((character) => {
      const codePoint = character.codePointAt(0) ?? 0
      return codePoint >= 0x20 && codePoint !== 0x7f
    })
    .join('')
  const dialogOptions = {
    defaultPath: defaultName || '附件',
    title: '保存页面附件',
  }
  // 先由用户选择保存位置再拉取文件内容，取消时不浪费网络与内存。
  const target = parentWindow
    ? await dialog.showSaveDialog(parentWindow, dialogOptions)
    : await dialog.showSaveDialog(dialogOptions)
  if (target.canceled || !target.filePath) return false
  const data = await readKnowledgeAsset(
    { accountId: input.data.accountId, assetId: input.data.assetId },
    onUnauthorized,
  )
  await writeFile(target.filePath, data.bytes)
  return true
}
