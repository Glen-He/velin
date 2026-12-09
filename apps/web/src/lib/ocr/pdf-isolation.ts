import 'server-only'
import { fork } from 'node:child_process'
import { resolve } from 'node:path'
import { attachmentLimits } from '@velin/contracts/attachments'
import { z } from 'zod'
import { PdfOcrInputError, type PdfPlan } from './pdf'

const planSchema = z.object({
  pageCount: z.number().int().min(1).max(attachmentLimits.pdfPages),
  pages: z
    .array(
      z.object({
        pageNumber: z.number().int().min(1).max(attachmentLimits.pdfPages),
        type: z.enum(['text', 'ocr', 'outside', 'empty']),
        text: z.string().max(attachmentLimits.characters),
      }),
    )
    .max(attachmentLimits.pdfPages),
  processablePageCount: z.number(),
  thumbnail: z.string().max(attachmentLimits.thumbnailCharacters).optional(),
  truncated: z.boolean().optional(),
})

// pdfjs 以文件流读取源文件，但 officeparser 仍会持有整份 PDF；按文件大小给子进程留出余量。
function pdfWorkerHeapMb(sizeBytes: number) {
  return Math.min(
    6144,
    Math.max(1024, 512 + Math.ceil(sizeBytes / (1024 * 1024)) * 4),
  )
}

function runPdfWorker(
  task: 'analyze' | 'render',
  filePath: string,
  sizeBytes: number,
  pages: number[] | undefined,
  signal?: AbortSignal,
): Promise<unknown> {
  return new Promise((resolveResult, reject) => {
    if (signal?.aborted) {
      reject(new Error('PDF processing aborted.'))
      return
    }
    const child = fork(resolve(process.cwd(), 'scripts/pdf-worker.ts'), [], {
      execArgv: [
        `--max-old-space-size=${pdfWorkerHeapMb(sizeBytes)}`,
        '--conditions=react-server',
        '--import',
        'tsx',
      ],
      env: {
        NODE_ENV: process.env.NODE_ENV,
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        TMPDIR: process.env.TMPDIR,
        TEMP: process.env.TEMP,
      },
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    })
    let settled = false
    const finish = (error?: Error, result?: unknown) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      child.kill('SIGKILL')
      if (error) reject(error)
      else resolveResult(result)
    }
    const abort = () => finish(new Error('PDF processing aborted.'))
    const timer = setTimeout(
      () => finish(new PdfOcrInputError('PDF 解析超时，请精简后重试。')),
      attachmentLimits.pdfProcessingTimeoutMs,
    )
    signal?.addEventListener('abort', abort, { once: true })
    child.once('message', (value: unknown) => finish(undefined, value))
    child.once('error', () => finish(new Error('PDF process unavailable.')))
    child.once('exit', () =>
      finish(
        new PdfOcrInputError('PDF 超出解析资源限制或格式无效，请精简后重试。'),
      ),
    )
    child.send({ task, filePath, sizeBytes, pages }, (error) => {
      if (error) finish(new Error('PDF process IPC failed.'))
    })
  })
}

export async function analyzePdfIsolated(
  filePath: string,
  sizeBytes: number,
  pages?: number[],
  signal?: AbortSignal,
): Promise<PdfPlan> {
  const value = await runPdfWorker(
    'analyze',
    filePath,
    sizeBytes,
    pages,
    signal,
  )
  if (
    z
      .object({ ok: z.literal(false), inputError: z.literal(false) })
      .safeParse(value).success
  )
    throw new Error('PDF analysis process failed.')
  const inputFailure = z
    .object({
      ok: z.literal(false),
      inputError: z.literal(true),
      message: z.string().min(1).max(300).optional(),
    })
    .safeParse(value)
  if (inputFailure.success)
    throw new PdfOcrInputError(
      inputFailure.data.message ?? '无法读取该 PDF，可能已加密或格式无效。',
    )
  const result = z
    .object({ ok: z.literal(true), plan: planSchema })
    .safeParse(value)
  if (!result.success)
    throw new PdfOcrInputError('无法读取该 PDF，可能已加密或格式无效。')
  return result.data.plan
}

export async function renderPdfPagesIsolated(
  filePath: string,
  sizeBytes: number,
  pages: number[],
  signal?: AbortSignal,
) {
  const value = await runPdfWorker('render', filePath, sizeBytes, pages, signal)
  if (
    z
      .object({ ok: z.literal(false), inputError: z.literal(false) })
      .safeParse(value).success
  )
    throw new Error('PDF render process failed.')
  const inputFailure = z
    .object({
      ok: z.literal(false),
      inputError: z.literal(true),
      message: z.string().min(1).max(300).optional(),
    })
    .safeParse(value)
  if (inputFailure.success)
    throw new PdfOcrInputError(
      inputFailure.data.message ?? '无法读取 PDF 页面图像。',
    )
  const result = z
    .object({
      ok: z.literal(true),
      images: z.map(z.number(), z.instanceof(Uint8Array)),
    })
    .safeParse(value)
  if (!result.success) throw new PdfOcrInputError('无法读取 PDF 页面图像。')
  return new Map(
    [...result.data.images].map(([page, image]) => [page, Buffer.from(image)]),
  )
}
