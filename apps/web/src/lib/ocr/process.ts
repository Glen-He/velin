import 'server-only'

import { parseOcrPageRange } from '@velin/contracts/attachments'
import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import { databasePool } from '../database/connection'
import { logger } from '../logging'
import { attachmentLimits } from '@velin/contracts/attachments'
import {
  AttachmentSourceUnavailableError,
  materializeAttachmentSource,
} from '../chat/attachment-source'
import {
  createAttachmentTempPath,
  removeAttachmentTempFile,
} from '../chat/attachment-temp'
import {
  assemblePdfText,
  capPdfText,
  PdfOcrInputError,
  pdfOcrBudgetMs,
  pdfOcrEngineVersion,
  stripRepeatedOcrMargins,
  type PdfOcrPageResult,
  type PdfPagePlan,
} from './pdf'
import {
  OcrPageRejectedError,
  OcrServiceUnavailableError,
  recognizePdfPageImage,
} from './deepseek'
import { analyzePdfIsolated, renderPdfPagesIsolated } from './pdf-isolation'
import { prunePdfPageCache } from './cache'

class OcrAttemptStopped extends Error {}

type OcrAttempt = {
  attachmentId: string
  generation: string
  attemptId: string
  signal?: AbortSignal
}

type ProcessingAttachment = {
  userId: string
  sha256: string
  requestedPages: number[] | undefined
}

type PageRow = {
  page_number: number
  source: 'text' | 'ocr' | 'empty'
  text_content: string
}

function checkSignal(attempt: OcrAttempt) {
  if (attempt.signal?.aborted) throw new OcrAttemptStopped()
}

async function claimProcessingAttachment(
  attempt: OcrAttempt,
): Promise<ProcessingAttachment | null> {
  checkSignal(attempt)
  const result = await databasePool.query<{
    user_id: string
    ocr_page_range: string | null
    sha256: string
  }>(
    `with claimed as (
       update chat_attachment a
       set ocr_attempt_id = $3
       where a.id = $1 and a.ocr_generation = $2
         and a.message_id is null and a.status = 'processing'
         and a.mime_type = 'application/pdf'
         and exists (
           select 1 from chat_attachment_source s
           where s.attachment_id = a.id and s.chunk_count > 0
         )
       returning a.id, a.user_id, a.ocr_page_range
     )
     select a.user_id, a.ocr_page_range, s.sha256
     from claimed a
     join chat_attachment_source s on s.attachment_id = a.id`,
    [attempt.attachmentId, attempt.generation, attempt.attemptId],
  )
  checkSignal(attempt)
  const row = result.rows[0]
  if (!row) return null
  const range = row.ocr_page_range
    ? parseOcrPageRange(row.ocr_page_range)
    : null
  return {
    userId: row.user_id,
    sha256: row.sha256,
    requestedPages: range?.ok ? range.pages : undefined,
  }
}

async function withAttempt<T>(
  attempt: OcrAttempt,
  callback: (client: PoolClient) => Promise<T>,
): Promise<T> {
  checkSignal(attempt)
  const client = await databasePool.connect()
  let discardClient = false
  try {
    await client.query('begin')
    // 与取消、重新 OCR、下一次 claim 共用附件行锁，检查与写入不可分离。
    const current = await client.query(
      `select id from chat_attachment
       where id = $1 and ocr_generation = $2 and ocr_attempt_id = $3
         and status = 'processing' and message_id is null
       for update`,
      [attempt.attachmentId, attempt.generation, attempt.attemptId],
    )
    if (current.rows.length === 0) throw new OcrAttemptStopped()
    checkSignal(attempt)
    const result = await callback(client)
    checkSignal(attempt)
    await client.query('commit')
    return result
  } catch (error) {
    try {
      await client.query('rollback')
    } catch {
      discardClient = true
    }
    throw error
  } finally {
    client.release(discardClient)
  }
}

async function checkAttempt(attempt: OcrAttempt) {
  await withAttempt(attempt, async () => {})
}

async function loadPageRows(attempt: OcrAttempt) {
  return withAttempt(attempt, async (client) => {
    const rows = await client.query<PageRow>(
      `select page_number, source, text_content
       from chat_attachment_page
       where attachment_id = $1 and engine_version = $2`,
      [attempt.attachmentId, pdfOcrEngineVersion],
    )
    return new Map(rows.rows.map((row) => [row.page_number, row]))
  })
}

async function loadPageCache(
  attempt: OcrAttempt,
  userId: string,
  sha256: string,
  pageNumbers: number[],
) {
  return withAttempt(attempt, async (client) => {
    if (pageNumbers.length === 0) return new Map<number, PageRow>()
    const rows = await client.query<PageRow>(
      `select page_number, source, text_content
       from chat_pdf_page_cache
       where user_id = $1 and sha256 = $2 and engine_version = $3
         and page_number = any($4::int[])
         and source = 'ocr' and text_content <> ''`,
      [userId, sha256, pdfOcrEngineVersion, pageNumbers],
    )
    return new Map(rows.rows.map((row) => [row.page_number, row]))
  })
}

async function writePageRow(
  client: PoolClient,
  attachmentId: string,
  pageNumber: number,
  source: PageRow['source'],
  text: string,
) {
  await client.query(
    `insert into chat_attachment_page
       (attachment_id, page_number, source, text_content, engine_version)
     values ($1, $2, $3, $4, $5)
     on conflict (attachment_id, page_number) do update set
       source = excluded.source,
       text_content = excluded.text_content,
       engine_version = excluded.engine_version,
       retrieval_text = null,
       updated_at = now()`,
    [attachmentId, pageNumber, source, text, pdfOcrEngineVersion],
  )
}

async function writePageCache(
  client: PoolClient,
  userId: string,
  sha256: string,
  pageNumber: number,
  result: PdfOcrPageResult,
) {
  await client.query(
    `insert into chat_pdf_page_cache
       (user_id, sha256, engine_version, page_number, source, text_content)
     values ($1, $2, $3, $4, 'ocr', $5)
     on conflict (user_id, sha256, engine_version, page_number) do update set
       source = excluded.source,
       text_content = excluded.text_content,
       updated_at = now()`,
    [userId, sha256, pdfOcrEngineVersion, pageNumber, result.text],
  )
}

async function updateProgress(
  attempt: OcrAttempt,
  completedPages: number,
  failedPages: number,
  totalPages: number,
) {
  await withAttempt(attempt, async (client) => {
    await client.query(
      `update chat_attachment
       set ocr_completed_pages = $2, ocr_failed_pages = $3,
           ocr_total_pages = $4
       where id = $1`,
      [attempt.attachmentId, completedPages, failedPages, totalPages],
    )
  })
}

async function setPageCount(
  attempt: OcrAttempt,
  pageCount: number,
  totalPages: number,
  thumbnail?: string,
) {
  await withAttempt(attempt, async (client) => {
    await client.query(
      `update chat_attachment
       set page_count = $2, ocr_total_pages = $3,
           thumbnail = coalesce($4, thumbnail),
           ocr_completed_pages = 0, ocr_failed_pages = 0
       where id = $1`,
      [attempt.attachmentId, pageCount, totalPages, thumbnail ?? null],
    )
  })
}

async function markReady(
  attempt: OcrAttempt,
  text: string,
  pageCount: number,
  totalPages: number,
  completedPages: number,
  failedPages: number,
  warning: string | null,
  cleanedPages: Map<number, PdfOcrPageResult>,
  includedPages: number[],
  truncated: boolean,
) {
  await withAttempt(attempt, async (client) => {
    await client.query(
      'update chat_attachment_page set retrieval_included = (page_number = any($2::int[])) where attachment_id = $1',
      [attempt.attachmentId, includedPages],
    )
    const pages = [...cleanedPages].map(([page, result]) => ({
      page,
      text: result.text,
    }))
    for (let start = 0; start < pages.length; start += 100) {
      await client.query(
        `update chat_attachment_page p set retrieval_text = x.text
         from jsonb_to_recordset($2::jsonb) as x(page int, text text)
         where p.attachment_id = $1 and p.page_number = x.page`,
        [attempt.attachmentId, JSON.stringify(pages.slice(start, start + 100))],
      )
    }
    await client.query(
      `update chat_attachment
       set text_content = $2, status = 'ready', page_count = $3,
           ocr_total_pages = $4, ocr_completed_pages = $5,
           ocr_failed_pages = $6, ocr_error = $7, ocr_attempt_id = null,
           extraction_status = case when not $8::boolean and (
             select count(*) from chat_attachment_page p
             where p.attachment_id = $1 and p.page_number <= $3 and p.retrieval_included
           ) = $3 then 'complete' else 'partial' end
       where id = $1`,
      [
        attempt.attachmentId,
        text,
        pageCount,
        totalPages,
        completedPages,
        failedPages,
        warning,
        truncated,
      ],
    )
  })
}

async function markCanceled(
  attempt: OcrAttempt,
  totalPages: number,
  completedPages: number,
  failedPages: number,
) {
  await withAttempt(attempt, async (client) => {
    await client.query(
      `update chat_attachment
       set text_content = '', status = 'canceled', ocr_total_pages = $2,
           ocr_completed_pages = $3, ocr_failed_pages = $4, ocr_error = $5,
           ocr_attempt_id = null
       where id = $1`,
      [
        attempt.attachmentId,
        totalPages,
        completedPages,
        failedPages,
        '识别时间过长，已暂停；可继续识别。',
      ],
    )
  })
}

async function markFailed(attempt: OcrAttempt, message: string) {
  await withAttempt(attempt, async (client) => {
    await client.query(
      `update chat_attachment
       set text_content = '', status = 'failed', ocr_error = $2,
           ocr_attempt_id = null
       where id = $1`,
      [attempt.attachmentId, message],
    )
  })
}

function pageResultFromRow(row: PageRow): PdfOcrPageResult {
  return { text: row.text_content }
}

export async function processPdfAttachment(
  attachmentId: string,
  generation: string,
  signal?: AbortSignal,
) {
  const startedAt = performance.now()
  const attempt: OcrAttempt = {
    attachmentId,
    generation,
    attemptId: randomUUID(),
    signal,
  }
  let claimedUserId: string | null = null
  try {
    const attachment = await claimProcessingAttachment(attempt)
    if (!attachment) return
    claimedUserId = attachment.userId
    try {
      await processPdfAttachmentInternal(attempt, attachment)
    } catch (error) {
      if (error instanceof PdfOcrInputError) {
        await markFailed(attempt, error.message)
        return
      }
      // 识别服务整体不可用时继续重试只会重复计费与占用并发，直接给出明确终态。
      if (error instanceof OcrServiceUnavailableError) {
        await markFailed(
          attempt,
          error.permanent
            ? 'OCR 服务未配置或额度不足，请联系管理员。'
            : 'OCR 服务暂时不可用，请稍后重试。',
        )
        return
      }
      throw error
    }
  } catch (error) {
    if (error instanceof OcrAttemptStopped) return
    logger.error('ocr.processing_failed', {
      error,
      attachmentId,
      generationId: generation,
      attemptId: attempt.attemptId,
    })
    // 系统与数据库故障交给 pg-boss 重试，耗尽重试后由 DLQ 收敛终态。
    throw error
  } finally {
    if (claimedUserId) {
      await prunePdfPageCache(claimedUserId).catch((error: unknown) => {
        logger.error('ocr.cache_prune_failed', { error })
      })
      logger.info('ocr.processing_finished', {
        attachmentId,
        generationId: generation,
        attemptId: attempt.attemptId,
        durationMs: Math.round(performance.now() - startedAt),
      })
    }
  }
}

async function processPdfAttachmentInternal(
  attempt: OcrAttempt,
  attachment: ProcessingAttachment,
) {
  const temporaryPath = await createAttachmentTempPath()
  try {
    const source = await materializeAttachmentSource(
      attempt.attachmentId,
      attachment.userId,
      temporaryPath,
    )
    if (!source) {
      throw new PdfOcrInputError('PDF 源文件不可用，请移除后重新添加。')
    }
    await processMaterializedPdf(
      attempt,
      attachment,
      temporaryPath,
      source.sizeBytes,
    )
  } catch (error) {
    if (error instanceof AttachmentSourceUnavailableError)
      throw new PdfOcrInputError('PDF 源文件不可用，请移除后重新添加。')
    throw error
  } finally {
    await removeAttachmentTempFile(temporaryPath).catch((error: unknown) =>
      logger.error('ocr.temp_cleanup_failed', { error }),
    )
  }
}

async function processMaterializedPdf(
  attempt: OcrAttempt,
  attachment: ProcessingAttachment,
  filePath: string,
  sizeBytes: number,
) {
  await checkAttempt(attempt)
  const plan = await analyzePdfIsolated(
    filePath,
    sizeBytes,
    attachment.requestedPages,
    attempt.signal,
  )
  await setPageCount(
    attempt,
    plan.pageCount,
    plan.processablePageCount,
    plan.thumbnail,
  )

  const existingPages = await loadPageRows(attempt)
  const existingOcrPages = new Map(
    [...existingPages].filter(
      ([, row]) => row.source === 'ocr' && row.text_content.length > 0,
    ),
  )
  const results = new Map<number, PdfOcrPageResult>()
  const failures = new Set<number>()
  let completedPages = 0

  const ocrPages = plan.pages.filter((page) => page.type === 'ocr')
  const missingOcrPages = ocrPages
    .filter((page) => !existingOcrPages.has(page.pageNumber))
    .map((page) => page.pageNumber)
  const cachedPages = await loadPageCache(
    attempt,
    attachment.userId,
    attachment.sha256,
    missingOcrPages,
  )

  await withAttempt(attempt, async (client) => {
    for (const page of plan.pages) {
      if (page.type !== 'text' && page.type !== 'empty') continue
      if (!existingPages.has(page.pageNumber)) {
        await writePageRow(
          client,
          attempt.attachmentId,
          page.pageNumber,
          page.type,
          page.type === 'text' ? page.text : '',
        )
      }
      completedPages += 1
    }
    for (const page of ocrPages) {
      const existing = existingOcrPages.get(page.pageNumber)
      const cached = cachedPages.get(page.pageNumber)
      const row = existing ?? cached
      if (!row) continue
      if (!existing) {
        await writePageRow(
          client,
          attempt.attachmentId,
          page.pageNumber,
          'ocr',
          row.text_content,
        )
      }
      results.set(page.pageNumber, pageResultFromRow(row))
      completedPages += 1
    }
  })

  await updateProgress(
    attempt,
    completedPages,
    failures.size,
    plan.processablePageCount,
  )
  const pendingOcrPages = ocrPages.filter(
    (page) =>
      !existingOcrPages.has(page.pageNumber) &&
      !cachedPages.has(page.pageNumber),
  )

  let timedOut = false
  const deadline = Date.now() + pdfOcrBudgetMs

  for (
    let batchStart = 0;
    batchStart < pendingOcrPages.length;
    batchStart += attachmentLimits.pdfOcrRenderPages
  ) {
    await checkAttempt(attempt)
    if (Date.now() >= deadline) {
      timedOut = true
      break
    }

    const batch = pendingOcrPages.slice(
      batchStart,
      batchStart + attachmentLimits.pdfOcrRenderPages,
    )
    const batchNumbers = batch.map((page) => page.pageNumber)
    let pageImages: Map<number, Buffer>
    try {
      pageImages = await renderPdfPagesIsolated(
        filePath,
        sizeBytes,
        batchNumbers,
        attempt.signal,
      )
    } catch (error) {
      if (!(error instanceof PdfOcrInputError)) throw error
      for (const page of batch) {
        failures.add(page.pageNumber)
        completedPages += 1
      }
      await updateProgress(
        attempt,
        completedPages,
        failures.size,
        plan.processablePageCount,
      )
      continue
    }

    // 单批内按有界并发提交识别请求；每页完成即落库，进度更新串行化防止乱序回退。
    let nextIndex = 0
    let stopped = false
    let progressChain: Promise<void> = Promise.resolve()
    const syncProgress = () => {
      const completed = completedPages
      const failed = failures.size
      progressChain = progressChain.then(() =>
        updateProgress(attempt, completed, failed, plan.processablePageCount),
      )
      return progressChain
    }
    const recognizePage = async (page: PdfPagePlan) => {
      await checkAttempt(attempt)
      if (Date.now() >= deadline) {
        timedOut = true
        return
      }

      const image = pageImages.get(page.pageNumber)
      const recordFailure = async () => {
        failures.add(page.pageNumber)
        completedPages += 1
        await syncProgress()
      }
      if (!image) {
        // 页面渲染失败是本次失败，不写 empty，下一次仍可重试。
        await recordFailure()
        return
      }

      let text: string
      try {
        text = await recognizePdfPageImage(image, {
          fileName: `page-${page.pageNumber}.jpg`,
          ...(attempt.signal ? { signal: attempt.signal } : {}),
        })
      } catch (error) {
        checkSignal(attempt)
        if (error instanceof OcrServiceUnavailableError) {
          stopped = true
          throw error
        }
        if (!(error instanceof OcrPageRejectedError)) throw error
        await recordFailure()
        return
      }

      const recognized: PdfOcrPageResult = { text }
      // 页结果与缓存共用同一授权边界；数据库异常必须触发队列重试。
      await withAttempt(attempt, async (client) => {
        await writePageRow(
          client,
          attempt.attachmentId,
          page.pageNumber,
          'ocr',
          recognized.text,
        )
        await writePageCache(
          client,
          attachment.userId,
          attachment.sha256,
          page.pageNumber,
          recognized,
        )
      })
      results.set(page.pageNumber, recognized)
      completedPages += 1
      await syncProgress()
    }

    const workers = Array.from(
      {
        length: Math.min(attachmentLimits.pdfOcrConcurrency, batch.length),
      },
      async () => {
        while (!stopped && nextIndex < batch.length) {
          const page = batch[nextIndex]
          nextIndex += 1
          if (page) await recognizePage(page)
        }
      },
    )
    const outcomes = await Promise.allSettled(workers)
    // 服务不可用与取消必须终止整个任务，不能被当成单页失败吞掉。
    const rejected = outcomes.find(
      (outcome): outcome is PromiseRejectedResult =>
        outcome.status === 'rejected',
    )
    if (rejected) throw rejected.reason
    if (timedOut) break
  }

  if (timedOut) {
    await markCanceled(
      attempt,
      plan.processablePageCount,
      completedPages,
      failures.size,
    )
    return
  }

  // 去页眉只影响本次组装，页表与跨附件缓存永久保留单页原始识别文本。
  stripRepeatedOcrMargins(results)
  const hasUsableText =
    plan.pages.some((page) => page.type === 'text' && page.text) ||
    results.size > 0
  if (!hasUsableText) {
    await markFailed(
      attempt,
      ocrPages.length > 0
        ? '扫描版 PDF 未能识别出文本，请确认扫描清晰度。'
        : 'PDF 没有可读取的文本内容。',
    )
    return
  }

  const assembled = assemblePdfText({ plan, results })
  const text = capPdfText(assembled)
  if (!text) {
    await markFailed(attempt, 'PDF 没有可读取的文本内容。')
    return
  }

  await markReady(
    attempt,
    text,
    plan.pageCount,
    plan.processablePageCount,
    completedPages,
    failures.size,
    failures.size > 0
      ? `部分页面 OCR 失败（${failures.size} 页），可在 OCR 页码中重试。`
      : null,
    results,
    [
      ...new Set([
        ...plan.pages
          .filter((page) => page.type === 'text' || page.type === 'empty')
          .map((page) => page.pageNumber),
        ...results.keys(),
      ]),
    ],
    Boolean(plan.truncated),
  )
}
