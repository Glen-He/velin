import 'server-only'
import { createHash } from 'node:crypto'
import {
  knowledgeAssetLimits,
  knowledgeAssetMimeType,
  knowledgeAssetSizeLimit,
  knowledgeAssetSource,
  type KnowledgeAsset,
  type KnowledgeAssetKind,
} from '@velin/contracts/knowledge-asset'
import { isValidStorageText } from '@velin/contracts/policy'
import { databasePool } from '../database/connection'
import { EnterpriseError } from '../enterprise/access'
import { requireBase, rank } from './workspace-access'
import { requireKnowledgeBudget } from './write-version'

function sanitizeName(value: string) {
  const filename = value.replace(/^.*[\\/]/, '').trim()
  return [...filename]
    .filter((character) => {
      const codePoint = character.codePointAt(0) ?? 0
      return (
        codePoint >= 0x20 && codePoint !== 0x7f && isValidStorageText(character)
      )
    })
    .slice(0, 200)
    .join('')
}

function hasBytes(bytes: Uint8Array, offset: number, values: number[]) {
  if (bytes.length < offset + values.length) return false
  return values.every((value, index) => bytes[offset + index] === value)
}

function imageSignatureValid(mimeType: string, bytes: Uint8Array) {
  if (mimeType === 'image/png')
    return hasBytes(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  if (mimeType === 'image/jpeg') return hasBytes(bytes, 0, [0xff, 0xd8, 0xff])
  if (mimeType === 'image/webp')
    return (
      hasBytes(bytes, 0, [0x52, 0x49, 0x46, 0x46]) &&
      hasBytes(bytes, 8, [0x57, 0x45, 0x42, 0x50])
    )
  return false
}

function videoSignatureValid(mimeType: string, bytes: Uint8Array) {
  if (mimeType === 'video/webm')
    return hasBytes(bytes, 0, [0x1a, 0x45, 0xdf, 0xa3])
  if (mimeType === 'video/mp4')
    return (
      bytes.length >= 12 &&
      String.fromCharCode(...bytes.subarray(4, 8)) === 'ftyp'
    )
  return false
}

function fileSignatureValid(mimeType: string, bytes: Uint8Array) {
  if (mimeType === 'application/pdf')
    return hasBytes(bytes, 0, [0x25, 0x50, 0x44, 0x46, 0x2d])
  return true
}

const assetReadTimeoutMs = 120_000

async function readLimitedBody(
  request: Request,
  limit: number,
  message: string,
) {
  if (!request.body) throw new EnterpriseError('文件内容为空。', 400)
  const signal = AbortSignal.any([
    request.signal,
    AbortSignal.timeout(assetReadTimeoutMs),
  ])
  const reader = request.body.getReader()
  const onAbort = () => {
    void reader.cancel().catch(() => {})
  }
  signal.addEventListener('abort', onAbort, { once: true })
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      if (signal.aborted) {
        throw new EnterpriseError('文件上传已中断或超时，请重试。', 408)
      }
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) {
        await reader.cancel().catch(() => {})
        throw new EnterpriseError(message, 413)
      }
      chunks.push(value)
    }
  } finally {
    signal.removeEventListener('abort', onAbort)
    reader.releaseLock()
  }
  const bytes = Buffer.allocUnsafe(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

export async function storeKnowledgeAsset(
  userId: string,
  input: {
    name: string
    baseId: string
    documentId: string
    kind: KnowledgeAssetKind
    request: Request
  },
): Promise<KnowledgeAsset> {
  const name = sanitizeName(input.name)
  if (!name) throw new EnterpriseError('文件名无效。', 400)
  const mimeType = knowledgeAssetMimeType(name, input.kind)
  if (!mimeType)
    throw new EnterpriseError(
      input.kind === 'image'
        ? '请选择 PNG、JPEG 或 WebP 图片。'
        : input.kind === 'video'
          ? '请选择 MP4 或 WebM 视频。'
          : '请选择受支持的文件。',
      400,
    )
  const maximum = knowledgeAssetSizeLimit(input.kind)
  const sizeMessage =
    input.kind === 'image' ? '图片不能超过 5 MB。' : '文件不能超过 50 MB。'
  const declared = Number(input.request.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maximum)
    throw new EnterpriseError(sizeMessage, 413)

  // 读取大文件请求体前先校验空间写权限与页面归属，防止无权用户借 50MB 缓冲耗尽内存。
  const precheck = await databasePool.connect()
  try {
    const base = await requireBase(precheck, userId, input.baseId, 2)
    if (base.archived)
      throw new EnterpriseError('知识库已归档，恢复后才能插入内容。', 409)
    const document = await precheck.query(
      `select 1 from knowledge_document where id=$1 and base_id=$2 and kind='note' and deleted_at is null`,
      [input.documentId, input.baseId],
    )
    if (!document.rowCount)
      throw new EnterpriseError('页面不存在或已经移入回收站。', 404)
  } finally {
    precheck.release()
  }

  const bytes = await readLimitedBody(input.request, maximum, sizeMessage)
  if (!bytes.length) throw new EnterpriseError('文件内容为空。', 400)
  const valid =
    input.kind === 'image'
      ? imageSignatureValid(mimeType, bytes)
      : input.kind === 'video'
        ? videoSignatureValid(mimeType, bytes)
        : fileSignatureValid(mimeType, bytes)
  if (!valid)
    throw new EnterpriseError(
      input.kind === 'image' ? '图片文件格式无效。' : '文件格式无效。',
      400,
    )
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const id = crypto.randomUUID()
  const sizeBytes = bytes.byteLength

  const client = await databasePool.connect()
  try {
    await client.query('begin')
    await client.query('select pg_advisory_xact_lock(20261026,3)')
    const base = await requireBase(client, userId, input.baseId, 2, true)
    if (base.archived)
      throw new EnterpriseError('知识库已归档，恢复后才能插入内容。', 409)
    const document = await client.query(
      `select 1 from knowledge_document where id=$1 and base_id=$2 and kind='note' and deleted_at is null`,
      [input.documentId, input.baseId],
    )
    if (!document.rowCount)
      throw new EnterpriseError('页面不存在或已经移入回收站。', 404)
    const assets = await client.query<{ count: number }>(
      'select count(*)::int as count from knowledge_asset where document_id=$1',
      [input.documentId],
    )
    if (assets.rows[0].count >= knowledgeAssetLimits.assetsPerDocument)
      throw new EnterpriseError('当前页面的附件数量已达到上限。', 409)
    await requireKnowledgeBudget(client, sizeBytes, base.ownerUserId)
    await client.query(
      `insert into knowledge_asset(id,user_id,base_id,document_id,kind,name,mime_type,size_bytes,sha256,data)
       values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        id,
        userId,
        input.baseId,
        input.documentId,
        input.kind,
        name,
        mimeType,
        sizeBytes,
        sha256,
        bytes,
      ],
    )
    await client.query('commit')
  } catch (error) {
    await client.query('rollback').catch(() => {})
    throw error
  } finally {
    client.release()
  }

  return {
    id,
    kind: input.kind,
    name,
    mimeType,
    sizeBytes,
    src: knowledgeAssetSource(id),
  }
}

export async function readKnowledgeAsset(userId: string, assetId: string) {
  const result = await databasePool.query<{
    data: Buffer
    mime_type: string
    size_bytes: string
    name: string
  }>(
    `select a.data,a.mime_type,a.size_bytes::text,a.name
     from knowledge_asset a
     join knowledge_document d on d.id=a.document_id and d.base_id=a.base_id
     join knowledge_base b on b.id=a.base_id
     where a.id=$2 and d.deleted_at is null and (${rank})>0
       and (b.owner_user_id is not null or (${rank})>1 or d.current_version_id is not null)`,
    [userId, assetId],
  )
  const row = result.rows[0]
  if (!row) return null
  if (Number(row.size_bytes) !== row.data.length)
    throw new EnterpriseError('页面附件不完整，请联系管理员恢复。', 409)
  return row
}
