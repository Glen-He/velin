import { z } from 'zod'
import { attachmentMimeType, isImageMimeType } from './attachments.js'
import { isValidStorageText } from './policy.js'

export const knowledgeAssetKinds = ['image', 'video', 'file'] as const
export type KnowledgeAssetKind = (typeof knowledgeAssetKinds)[number]

export const knowledgeAssetLimits = {
  imageBytes: 5 * 1024 ** 2,
  videoBytes: 50 * 1024 ** 2,
  fileBytes: 50 * 1024 ** 2,
  assetsPerDocument: 100,
} as const

const videoTypes = [
  { mimeType: 'video/mp4', extensions: ['mp4'] },
  { mimeType: 'video/webm', extensions: ['webm'] },
] as const

function extension(name: string) {
  const separator = name.lastIndexOf('.')
  return separator > 0 ? name.slice(separator + 1).toLowerCase() : ''
}

export function knowledgeAssetMimeType(
  name: string,
  kind: KnowledgeAssetKind,
): string | null {
  if (kind === 'video')
    return (
      videoTypes.find((type) =>
        type.extensions.some((value) => value === extension(name)),
      )?.mimeType ?? null
    )
  const mimeType = attachmentMimeType(name)
  if (!mimeType) return null
  if (kind === 'image') return isImageMimeType(mimeType) ? mimeType : null
  return isImageMimeType(mimeType) ||
    videoTypes.some((type) => type.mimeType === mimeType)
    ? null
    : mimeType
}

export function knowledgeAssetSizeLimit(kind: KnowledgeAssetKind) {
  return kind === 'image'
    ? knowledgeAssetLimits.imageBytes
    : knowledgeAssetLimits.fileBytes
}

const knowledgeAssetSourcePattern =
  /^\/api\/knowledge\/assets\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i

export function knowledgeAssetSource(assetId: string) {
  return `/api/knowledge/assets/${assetId}`
}

export function knowledgeAssetIdFromSource(value: string) {
  const id = knowledgeAssetSourcePattern.exec(value)?.[1]
  return id && z.uuid().safeParse(id).success ? id : null
}

export const knowledgeAssetKindSchema = z.enum(knowledgeAssetKinds)

export const knowledgeAssetSchema = z
  .object({
    id: z.uuid(),
    kind: knowledgeAssetKindSchema,
    name: z.string().trim().min(1).max(200).refine(isValidStorageText),
    mimeType: z.string().trim().min(1).max(100),
    sizeBytes: z.number().int().positive().max(knowledgeAssetLimits.fileBytes),
    src: z.string().min(1).max(2048),
  })
  .strict()
export type KnowledgeAsset = z.infer<typeof knowledgeAssetSchema>

export const knowledgeAssetUploadResultSchema = z
  .object({ asset: knowledgeAssetSchema })
  .strict()

const accountId = z.string().min(1).max(200)
const assetName = z.string().trim().min(1).max(200).refine(isValidStorageText)

export const knowledgeAssetUploadSchema = z
  .object({
    accountId,
    baseId: z.uuid(),
    documentId: z.uuid(),
    kind: knowledgeAssetKindSchema,
    name: assetName,
    filePath: z.string().min(1).max(4096).optional(),
    bytes: z
      .instanceof(Uint8Array)
      .refine(
        (value) =>
          value.byteLength > 0 &&
          value.byteLength <= knowledgeAssetLimits.fileBytes,
      )
      .optional(),
  })
  .strict()
  .refine(
    (value) => (value.filePath === undefined) !== (value.bytes === undefined),
    '必须提供文件路径或文件内容。',
  )
export type KnowledgeAssetUploadRequest = z.infer<
  typeof knowledgeAssetUploadSchema
>

export const knowledgeAssetReadRequestSchema = z
  .object({ accountId, assetId: z.uuid() })
  .strict()
export type KnowledgeAssetReadRequest = z.infer<
  typeof knowledgeAssetReadRequestSchema
>

export const knowledgeAssetSaveRequestSchema = z
  .object({ accountId, assetId: z.uuid(), name: assetName })
  .strict()
export type KnowledgeAssetSaveRequest = z.infer<
  typeof knowledgeAssetSaveRequestSchema
>

export type KnowledgeAssetData = {
  bytes: Uint8Array<ArrayBuffer>
  mimeType: string
  sizeBytes: number
}

export const knowledgeAssetHeaders = {
  baseId: 'x-velin-base-id',
  documentId: 'x-velin-document-id',
  kind: 'x-velin-asset-kind',
} as const

export const knowledgeAssetIpcChannels = {
  upload: 'knowledge:asset-upload',
  read: 'knowledge:asset-read',
  save: 'knowledge:asset-save',
} as const
