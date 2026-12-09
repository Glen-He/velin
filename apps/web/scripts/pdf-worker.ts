import { z } from 'zod'
import { attachmentLimits } from '@velin/contracts/attachments'
import { isAttachmentTempPath } from '../src/lib/chat/attachment-temp'
import {
  analyzePdf,
  PdfOcrInputError,
  renderPdfPages,
} from '../src/lib/ocr/pdf'

// 跨进程传递 PDF 文本页计划的总字符预算：支持数百页文本层 PDF 完整检索，同时防止极端文件撑爆 IPC。
const maxPlanCharacters = 2_000_000

const baseFields = {
  filePath: z.string().min(1).max(4096).refine(isAttachmentTempPath),
  sizeBytes: z.number().int().positive().max(attachmentLimits.fileBytes),
}

const schema = z.discriminatedUnion('task', [
  z
    .object({
      task: z.literal('analyze'),
      ...baseFields,
      pages: z
        .array(z.number().int().min(1).max(attachmentLimits.pdfPages))
        .max(attachmentLimits.pdfOcrPages)
        .optional(),
    })
    .strict(),
  z
    .object({
      task: z.literal('render'),
      ...baseFields,
      pages: z
        .array(z.number().int().min(1).max(attachmentLimits.pdfPages))
        .max(attachmentLimits.pdfOcrRenderPages)
        .optional(),
    })
    .strict(),
])

function sendResult(value: unknown) {
  return new Promise<void>((resolve, reject) => {
    if (!process.send) {
      reject(new Error('PDF result channel unavailable.'))
      return
    }
    process.send(value, (error) => (error ? reject(error) : resolve()))
  })
}

process.once('message', async (value: unknown) => {
  try {
    const input = schema.parse(value)
    if (input.task === 'analyze') {
      const plan = await analyzePdf(input.filePath, input.pages)
      // 按页与总预算双限制跨进程文本，超出预算时显式记录截断状态而非伪装完整提取。
      let remaining = maxPlanCharacters
      let truncated = false
      for (const page of plan.pages) {
        const limit = Math.min(
          attachmentLimits.characters,
          Math.max(remaining, 0),
        )
        if (page.text.length > limit) {
          page.text = page.text.slice(0, limit)
          truncated = true
        }
        remaining -= page.text.length
      }
      await sendResult({ ok: true, plan: { ...plan, truncated } })
    } else {
      const images = await renderPdfPages(input.filePath, input.pages ?? [])
      let total = 0
      for (const image of images.values()) total += image.byteLength
      if (
        total >
        attachmentLimits.pdfOcrRenderPages *
          attachmentLimits.pdfOcrPageImageBytes
      )
        throw new PdfOcrInputError('PDF 页面图像过大，请缩小后重试。')
      await sendResult({ ok: true, images })
    }
  } catch (error) {
    await sendResult({
      ok: false,
      inputError: error instanceof PdfOcrInputError,
      ...(error instanceof PdfOcrInputError ? { message: error.message } : {}),
    }).catch(() => {})
  } finally {
    process.disconnect?.()
  }
})
