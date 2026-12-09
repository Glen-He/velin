import 'server-only'

import { z } from 'zod'
import { config } from '../config'
import { logger } from '../logging'
import { normalizeDocumentText } from '../chat/text'
import { cleanRecognizedText } from './pdf'

const ocrEndpoint = new URL('/v1/tools/ocr', config.ocr.baseUrl).href
// 上游单次任务总时长上限为 180 秒；超时按可重试处理。
const ocrRequestTimeoutMs = 180_000
const ocrMaxAttempts = 3
const ocrRetryBaseMs = 2_000
const ocrRetryMaxDelayMs = 30_000

// 服务整体不可用（未配置、凭据或余额问题）时，整个附件都不能继续识别。
export class OcrServiceUnavailableError extends Error {
  constructor(
    message: string,
    readonly permanent: boolean,
  ) {
    super(message)
  }
}

// 单页被上游拒绝或内容不完整；该页记为失败，不影响其他页。
export class OcrPageRejectedError extends Error {}

class RetryableOcrError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly retryAfterMs?: number,
  ) {
    super(message)
  }
}

const pageSchema = z.looseObject({
  text: z.string(),
  finish_reason: z.string().nullish(),
})

const responseSchema = z.looseObject({
  pages: z.array(pageSchema).min(1).optional(),
  error: z
    .looseObject({
      type: z.string().optional(),
      code: z.string().optional(),
      message: z.string().optional(),
    })
    .optional(),
})

function retryableStatus(status: number) {
  return status === 408 || status === 429 || status >= 500
}

function retryDelayMs(attempt: number, retryAfterMs?: number) {
  const backoff = Math.min(ocrRetryMaxDelayMs, ocrRetryBaseMs * 2 ** attempt)
  return Math.min(ocrRetryMaxDelayMs, Math.max(backoff, retryAfterMs ?? 0))
}

function retryAfterMs(response: Response) {
  const header = response.headers.get('retry-after')
  if (!header) return undefined
  const seconds = Number(header)
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1_000 : undefined
}

function delay(milliseconds: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort)
      resolve()
    }, milliseconds)
    function abort() {
      clearTimeout(timer)
      reject(new Error('OCR request aborted.'))
    }
    if (signal?.aborted) {
      abort()
      return
    }
    signal?.addEventListener('abort', abort, { once: true })
  })
}

async function requestOcr(
  apiKey: string,
  image: Buffer,
  fileName: string,
  signal?: AbortSignal,
) {
  const form = new FormData()
  // purpose 必须先于 file 提交，上游按字段顺序决定解析方式。
  form.append('purpose', 'text_recognition')
  form.append(
    'file',
    new Blob([new Uint8Array(image)], { type: 'image/jpeg' }),
    fileName,
  )

  const timeout = AbortSignal.timeout(ocrRequestTimeoutMs)
  let response: Response
  try {
    response = await fetch(ocrEndpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
  } catch (error) {
    // 调用方主动取消（取消识别或 worker 关闭）必须直接传播，不得误判为可重试或单页失败。
    if (signal?.aborted) {
      throw error instanceof Error ? error : new Error('OCR request aborted.')
    }
    // 网络中断、超时与上游 5xx 同属暂时性故障，交给上层重试。
    throw new RetryableOcrError('OCR request could not be completed.')
  }

  if (
    response.status === 401 ||
    response.status === 402 ||
    response.status === 403
  ) {
    void response.body?.cancel().catch(() => {})
    throw new OcrServiceUnavailableError(
      'OCR service rejected the request credentials or balance.',
      true,
    )
  }
  if (retryableStatus(response.status)) {
    const retryAfter = retryAfterMs(response)
    void response.body?.cancel().catch(() => {})
    throw new RetryableOcrError(
      `OCR request failed with status ${response.status}.`,
      response.status,
      retryAfter,
    )
  }
  if (!response.ok) {
    void response.body?.cancel().catch(() => {})
    throw new OcrPageRejectedError(
      `OCR request rejected with status ${response.status}.`,
    )
  }

  const parsed = responseSchema.safeParse(
    await response.json().catch(() => null),
  )
  if (!parsed.success) {
    throw new RetryableOcrError('OCR response could not be parsed.')
  }
  const { pages, error } = parsed.data
  if (error) {
    // 识别开始后 HTTP 已是 200，失败只能从响应体判断。
    const reason = `${error.type ?? ''} ${error.code ?? ''}`.toLowerCase()
    if (reason.includes('invalid') || reason.includes('unsupported')) {
      throw new OcrPageRejectedError('OCR service rejected the page image.')
    }
    throw new RetryableOcrError('OCR service reported a transient failure.')
  }
  if (!pages) throw new RetryableOcrError('OCR response contained no pages.')

  const texts: string[] = []
  for (const page of pages) {
    if (page.finish_reason === 'length') {
      // 文本被截断时不能当作完整页面写入，否则会静默丢失内容。
      throw new OcrPageRejectedError('OCR page text was truncated.')
    }
    const text = cleanRecognizedText(page.text)
    if (text) texts.push(text)
  }
  const text = normalizeDocumentText(texts.join('\n\n'))
  if (!text) throw new OcrPageRejectedError('OCR page contained no text.')
  return text
}

export async function recognizePdfPageImage(
  image: Buffer,
  options: { fileName: string; signal?: AbortSignal },
): Promise<string> {
  const apiKey = config.chat.deepseekApiKey
  if (!apiKey) {
    throw new OcrServiceUnavailableError('OCR service is not configured.', true)
  }

  let lastError: RetryableOcrError | undefined
  for (let attempt = 0; attempt < ocrMaxAttempts; attempt += 1) {
    if (attempt > 0) {
      await delay(
        retryDelayMs(attempt - 1, lastError?.retryAfterMs),
        options.signal,
      )
    }
    try {
      return await requestOcr(apiKey, image, options.fileName, options.signal)
    } catch (error) {
      if (options.signal?.aborted) throw error
      if (
        error instanceof OcrServiceUnavailableError ||
        error instanceof OcrPageRejectedError
      ) {
        throw error
      }
      if (!(error instanceof RetryableOcrError)) throw error
      lastError = error
      logger.error('ocr.remote_request_failed', {
        error,
        ...(error.status ? { status: error.status } : {}),
      })
    }
  }
  // 重试耗尽仍失败：该页记为失败，附件可以在 OCR 页码中重新识别。
  throw new OcrPageRejectedError('OCR page could not be recognized.')
}
