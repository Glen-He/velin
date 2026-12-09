import 'server-only'

import { attachmentLimits } from '@velin/contracts/attachments'
import { truncateText } from '@velin/contracts/policy'
import { open } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import { meaningfulCharacterCount, normalizeDocumentText } from '../chat/text'

// 扫描页由远端 DeepSeek OCR 识别；引擎版本变化会使既有逐页缓存失效。
export const pdfOcrEngineVersion = 'deepseek-ocr-v1'
export const pdfOcrBudgetMs = attachmentLimits.pdfOcrBudgetMs
const pdfTextPageMinimumCharacters = 12
const require = createRequire(import.meta.url)

export class PdfOcrInputError extends Error {}

type PdfPageNode = {
  type?: string
  text?: string
  metadata?: {
    pageNumber?: number
  }
}

export type PdfOcrPageResult = {
  text: string
}

export type PdfPagePlan = {
  pageNumber: number
  type: 'text' | 'ocr' | 'outside' | 'empty'
  text: string
}

export type PdfPlan = {
  pageCount: number
  pages: PdfPagePlan[]
  processablePageCount: number
  thumbnail?: string
  truncated?: boolean
}

export function hasPdfHeader(bytes: Uint8Array) {
  const header = new TextDecoder('utf-8', { fatal: false }).decode(
    bytes.subarray(0, 1024),
  )
  return header.includes('%PDF-')
}

// 识别服务把版面坐标与引用标记写进正文；保留标记内的文字，只去掉标记与坐标框。
const boxMarkup = /<[|｜]box[|｜]>\s*\[\[[^\]]*\]\]\s*<[|｜]\/box[|｜]>/giu
const refMarkup = /<[|｜]\/?ref[|｜]>/giu

export function cleanRecognizedText(text: string) {
  return normalizeDocumentText(
    text.replace(boxMarkup, '').replace(refMarkup, ''),
  )
}

function pdfPageNodes(ast: { content?: unknown }): PdfPageNode[] {
  if (!Array.isArray(ast.content)) return []
  return (ast.content as PdfPageNode[])
    .filter(
      (node) =>
        node.type === 'page' && typeof node.metadata?.pageNumber === 'number',
    )
    .sort(
      (left, right) =>
        (left.metadata?.pageNumber ?? 0) - (right.metadata?.pageNumber ?? 0),
    )
}

function marginKey(line: string) {
  return line
    .normalize('NFKC')
    .replace(/\d+/g, '#')
    .replace(/\s+/gu, ' ')
    .trim()
    .toLowerCase()
}

export function stripRepeatedOcrMargins(
  results: Map<number, PdfOcrPageResult>,
) {
  if (results.size < 3) return

  const pages = [...results.entries()]
    .sort(([left], [right]) => left - right)
    .map(([pageNumber, result]) => {
      const lines = result.text.split('\n')
      const nonEmpty = lines
        .map((line, index) => ({ line, index, trimmed: line.trim() }))
        .filter((line) => line.trimmed.length > 0)
      // 只处理首行/末行的重复页眉页脚，避免误删靠近页边的表格数据行。
      const margin = new Set(
        [...nonEmpty.slice(0, 1), ...nonEmpty.slice(-1)].map(
          (line) => line.index,
        ),
      )
      const keys = new Set(
        [...margin]
          .filter((index) => !/\S {3,}\S/u.test(lines[index] ?? ''))
          .map((index) => marginKey(lines[index] ?? ''))
          .filter((key) => key.length >= 1 && key.length <= 80),
      )
      return { pageNumber, result, lines, margin, keys }
    })

  const threshold = Math.max(3, Math.ceil(pages.length * 0.6))
  const counts = new Map<string, number>()
  for (const page of pages) {
    for (const key of page.keys) {
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
  }
  const repeated = new Set(
    [...counts.entries()]
      .filter(([, count]) => count >= threshold)
      .map(([key]) => key),
  )
  if (repeated.size === 0) return

  for (const page of pages) {
    const text = normalizeDocumentText(
      page.lines
        .filter(
          (line, index) =>
            !(page.margin.has(index) && repeated.has(marginKey(line))),
        )
        .join('\n'),
    )
    if (text) results.set(page.pageNumber, { ...page.result, text })
  }
}

function officeParserPdfWorkerSrc() {
  try {
    const officeParserRequire = createRequire(require.resolve('officeparser'))
    return pathToFileURL(
      officeParserRequire.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs'),
    ).href
  } catch {
    return undefined
  }
}

async function pdfHeaderValid(filePath: string) {
  const handle = await open(filePath, 'r')
  try {
    const header = Buffer.alloc(1024)
    const { bytesRead } = await handle.read(header, 0, header.length, 0)
    return hasPdfHeader(header.subarray(0, bytesRead))
  } finally {
    await handle.close()
  }
}

async function parsePdf(filePath: string) {
  const { parseOffice } = await import('officeparser')
  const pdfWorkerSrc = officeParserPdfWorkerSrc()
  return parseOffice(filePath, {
    fileType: 'pdf',
    ocr: false,
    extractAttachments: false,
    allowRemoteAssets: false,
    ignoreHeadersAndFooters: true,
    pdfParserConfig: {
      spaceToleranceFactor: 0.6,
    },
    ...(pdfWorkerSrc ? { pdfWorkerSrc } : {}),
  })
}

function pdfResourceUrl(name: string) {
  return `${pathToFileURL(join(process.cwd(), 'node_modules', 'pdfjs-dist', name)).href}/`
}

async function openPdfDocument(filePath: string) {
  // 以 file:// URL 交给 pdfjs 的 Node 流实现，避免把 512MB 源文件整个复制进 data。
  const { getDocument, GlobalWorkerOptions } = await import(
    'pdfjs-dist/legacy/build/pdf.mjs'
  )
  const workerSource = officeParserPdfWorkerSrc()
  if (workerSource) GlobalWorkerOptions.workerSrc = workerSource
  return getDocument({
    url: pathToFileURL(filePath).href,
    useSystemFonts: false,
    stopAtErrors: true,
    standardFontDataUrl: pdfResourceUrl('standard_fonts'),
    cMapUrl: pdfResourceUrl('cmaps'),
    cMapPacked: true,
  })
}

async function renderPdfThumbnail(document: PDFDocumentProxy) {
  const page = await document.getPage(1)
  try {
    const base = page.getViewport({ scale: 1 })
    const scale = Math.min(360 / base.width, 1.5)
    const viewport = page.getViewport({ scale })
    const { createCanvas } = await import('@napi-rs/canvas')
    const canvas = createCanvas(
      Math.max(1, Math.round(viewport.width)),
      Math.max(1, Math.round(viewport.height)),
    )
    const context = canvas.getContext('2d')
    await page.render({
      canvas: null,
      canvasContext: context as unknown as CanvasRenderingContext2D,
      viewport,
    }).promise
    const jpeg = await canvas.encode('jpeg', 80)
    return `data:image/jpeg;base64,${jpeg.toString('base64')}`
  } finally {
    page.cleanup()
  }
}

async function renderPdfPageImage(page: PDFPageProxy) {
  const base = page.getViewport({ scale: 1 })
  const width = Math.max(1, base.width)
  const height = Math.max(1, base.height)
  // 长边控制在识别服务的高质量区间内，同时不越过像素上限。
  const scale = Math.min(
    attachmentLimits.pdfOcrPageImageDimension / Math.max(width, height),
    Math.sqrt(attachmentLimits.imagePixels / (width * height)),
    4,
  )
  const viewport = page.getViewport({ scale })
  const { createCanvas } = await import('@napi-rs/canvas')
  const canvas = createCanvas(
    Math.max(1, Math.round(viewport.width)),
    Math.max(1, Math.round(viewport.height)),
  )
  const context = canvas.getContext('2d')
  await page.render({
    canvas: null,
    canvasContext: context as unknown as CanvasRenderingContext2D,
    viewport,
  }).promise

  for (const quality of [85, 70, 55]) {
    const jpeg = await canvas.encode('jpeg', quality)
    if (jpeg.byteLength <= attachmentLimits.pdfOcrPageImageBytes) return jpeg
  }
  throw new PdfOcrInputError('PDF 页面图像过大，请精简后重试。')
}

export async function analyzePdf(
  filePath: string,
  requestedPages?: number[],
): Promise<PdfPlan> {
  if (!(await pdfHeaderValid(filePath))) {
    throw new PdfOcrInputError('PDF 文件格式无效。')
  }

  // 先读目录页数，再做逐页内容解析；此路径也运行在可终止的受限进程内。
  const documentTask = await openPdfDocument(filePath)
  let thumbnail: string | undefined
  try {
    const document = await documentTask.promise
    if (document.numPages > attachmentLimits.pdfPages) {
      throw new PdfOcrInputError(
        `PDF 页数过多，最多支持 ${attachmentLimits.pdfPages} 页。`,
      )
    }
    try {
      // 预览失败不影响文本与 OCR；卡片会退回文档占位。
      thumbnail = await renderPdfThumbnail(document)
    } catch {
      thumbnail = undefined
    }
  } catch (error) {
    if (error instanceof PdfOcrInputError) throw error
    throw new PdfOcrInputError('无法读取该 PDF，可能已加密或格式无效。')
  } finally {
    await documentTask.destroy()
  }

  let textAst: Awaited<ReturnType<typeof parsePdf>>
  try {
    textAst = await parsePdf(filePath)
  } catch {
    throw new PdfOcrInputError('无法读取该 PDF，可能已加密或格式无效。')
  }

  const pageNodes = pdfPageNodes(textAst)
  const pageCount = Math.max(
    typeof textAst.metadata?.pages === 'number' ? textAst.metadata.pages : 0,
    pageNodes.length,
  )
  if (pageCount === 0) {
    throw new PdfOcrInputError('PDF 没有可读取的页面。')
  }
  if (pageCount > attachmentLimits.pdfPages) {
    throw new PdfOcrInputError(
      `PDF 页数过多，最多支持 ${attachmentLimits.pdfPages} 页。`,
    )
  }
  if (requestedPages?.some((page) => page > pageCount)) {
    throw new PdfOcrInputError(`OCR 页码超出 PDF 范围（共 ${pageCount} 页）。`)
  }

  const pages = pageNodes.map((page) => ({
    pageNumber: page.metadata?.pageNumber ?? 0,
    text: normalizeDocumentText(page.text ?? ''),
  }))
  const candidates = pages.filter(
    (page) =>
      meaningfulCharacterCount(page.text) < pdfTextPageMinimumCharacters,
  )
  const selectedPages = requestedPages ? new Set(requestedPages) : null
  const ocrCandidates = selectedPages
    ? candidates.filter((page) => selectedPages.has(page.pageNumber))
    : candidates.slice(0, attachmentLimits.pdfOcrPages)
  const outsideRangePages = selectedPages
    ? candidates
        .filter((page) => !selectedPages.has(page.pageNumber))
        .map((page) => page.pageNumber)
    : []
  const ocrPageNumbers = new Set(ocrCandidates.map((page) => page.pageNumber))
  const outsideSet = new Set(outsideRangePages)

  const planPages: PdfPagePlan[] = pages.map((page) => {
    if (ocrPageNumbers.has(page.pageNumber)) {
      return {
        pageNumber: page.pageNumber,
        type: 'ocr',
        text: page.text,
      }
    }
    if (outsideSet.has(page.pageNumber)) {
      return {
        pageNumber: page.pageNumber,
        type: 'outside',
        text: page.text,
      }
    }
    return {
      pageNumber: page.pageNumber,
      type: page.text ? 'text' : 'empty',
      text: page.text,
    }
  })

  const processablePageCount = planPages.filter(
    (page) => page.type !== 'outside',
  ).length
  if (planPages.every((page) => page.type === 'empty')) {
    throw new PdfOcrInputError('PDF 没有可读取的文本内容。')
  }

  return {
    pageCount,
    pages: planPages,
    processablePageCount,
    ...(thumbnail ? { thumbnail } : {}),
  }
}

// 整页渲染为 JPEG：扫描页的版面、表格与印章都由识别服务整体理解，
// 不再依赖抽取嵌入图片与本地预处理。
export async function renderPdfPages(
  filePath: string,
  pageNumbers: number[],
): Promise<Map<number, Buffer>> {
  const images = new Map<number, Buffer>()
  if (pageNumbers.length === 0) return images

  const documentTask = await openPdfDocument(filePath)
  try {
    const document = await documentTask.promise
    for (const pageNumber of pageNumbers) {
      if (pageNumber > document.numPages) {
        throw new PdfOcrInputError('OCR 页码超出 PDF 范围。')
      }
      const page = await document.getPage(pageNumber)
      try {
        images.set(pageNumber, await renderPdfPageImage(page))
      } finally {
        page.cleanup()
      }
    }
    return images
  } catch (error) {
    if (error instanceof PdfOcrInputError) throw error
    throw new PdfOcrInputError('无法读取 PDF 页面内容。')
  } finally {
    await documentTask.destroy()
  }
}

export function assemblePdfText(input: {
  plan: PdfPlan
  results: Map<number, PdfOcrPageResult>
}) {
  const chunks: string[] = []
  for (const page of input.plan.pages) {
    if (page.type === 'text') {
      if (page.text) chunks.push(page.text)
      continue
    }
    if (page.type !== 'ocr') continue

    const result = input.results.get(page.pageNumber)
    if (
      result &&
      meaningfulCharacterCount(result.text) >
        meaningfulCharacterCount(page.text)
    ) {
      chunks.push(result.text)
      continue
    }
    if (page.text) chunks.push(page.text)
  }
  return normalizeDocumentText(chunks.join('\n\n'))
}

export function capPdfText(text: string) {
  return text.length > attachmentLimits.characters
    ? `${truncateText(text, attachmentLimits.characters)}\n\n[内容过长，已截断]`
    : text
}
