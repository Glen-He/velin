import { z } from 'zod'
import { attachmentLimits, isImageMimeType } from '@velin/contracts/attachments'
import { open, readFile } from 'node:fs/promises'
import { isAttachmentTempPath } from '../src/lib/chat/attachment-temp'
import {
  extractAttachmentText,
  needsFullDocumentBytes,
} from '../src/lib/documents/extract'

const textPrefixBytes = attachmentLimits.characters * 4 + 16_384

const inputSchema = z
  .object({
    mimeType: z.string().max(100),
    filePath: z.string().min(1).max(4096).refine(isAttachmentTempPath),
    sizeBytes: z.number().int().positive().max(attachmentLimits.fileBytes),
  })
  .strict()

function sendResult(value: unknown) {
  return new Promise<void>((resolve, reject) => {
    if (!process.send) {
      reject(new Error('Document result channel unavailable.'))
      return
    }
    process.send(value, (error) => (error ? reject(error) : resolve()))
  })
}

async function readTextPrefix(filePath: string, sizeBytes: number) {
  const handle = await open(filePath, 'r')
  try {
    const length = Math.min(sizeBytes, textPrefixBytes)
    const buffer = Buffer.alloc(length)
    const { bytesRead } = await handle.read(buffer, 0, length, 0)
    return buffer.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

process.once('message', async (value: unknown) => {
  try {
    const input = inputSchema.parse(value)
    if (isImageMimeType(input.mimeType)) {
      if (input.sizeBytes > attachmentLimits.imageBytes)
        throw new Error('图片过大，单张不能超过 5 MB。')
      const bytes = await readFile(input.filePath)
      const sharp = (await import('sharp')).default
      const image = sharp(bytes, {
        limitInputPixels: attachmentLimits.imagePixels,
        failOn: 'error',
      })
      const meta = await image.metadata()
      const expected =
        input.mimeType === 'image/jpeg' ? 'jpeg' : input.mimeType.slice(6)
      if (
        meta.format !== expected ||
        !meta.width ||
        !meta.height ||
        meta.width > attachmentLimits.imageDimension ||
        meta.height > attachmentLimits.imageDimension ||
        (meta.pages ?? 1) > 1
      )
        throw new Error('图片格式或尺寸无效，请缩小后重试。')
      const thumbnail = await image
        .rotate()
        .resize({
          width: 240,
          height: 240,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .jpeg({ quality: 82 })
        .toBuffer()
      await sendResult({
        ok: true,
        text: '',
        extractionStatus: 'complete',
        thumbnail: `data:image/jpeg;base64,${thumbnail.toString('base64')}`,
      })
    } else {
      const bytes = needsFullDocumentBytes(input.mimeType)
        ? await readFile(input.filePath)
        : await readTextPrefix(input.filePath, input.sizeBytes)
      if (bytes.length > attachmentLimits.fileBytes)
        throw new Error('文件超出处理上限。')
      const extracted = await extractAttachmentText(input.mimeType, bytes)
      await sendResult({
        ok: true,
        ...extracted,
        extractionStatus:
          bytes.length < input.sizeBytes
            ? 'partial'
            : extracted.extractionStatus,
      })
    }
  } catch {
    // 子进程只返回固定文案，不跨进程传播库的错误对象或输入片段。
    await sendResult({
      ok: false,
      message: '文件无法安全解析，可能过大、已加密或格式无效。',
    }).catch(() => {})
  } finally {
    process.disconnect?.()
  }
})
