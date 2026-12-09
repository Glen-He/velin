import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  analyzePdf,
  assemblePdfText,
  cleanRecognizedText,
  type PdfPlan,
} from '../src/lib/ocr/pdf'

function plan(overrides: Partial<PdfPlan> = {}): PdfPlan {
  return {
    pageCount: 2,
    pages: [
      { pageNumber: 1, type: 'text', text: '第一页内容' },
      { pageNumber: 2, type: 'text', text: '第二页内容' },
    ],
    processablePageCount: 2,
    ...overrides,
  }
}

test('PDF analysis renders a first-page preview for the attachment card', async () => {
  const plan = await analyzePdf(
    fileURLToPath(
      new URL('./fixtures/sample-scan-3pages.pdf', import.meta.url),
    ),
  )
  assert.ok(plan.thumbnail?.startsWith('data:image/jpeg;base64,'))
  assert.ok((plan.thumbnail?.length ?? 0) > 1_000)
})

test('assemblePdfText joins page content without internal markers', () => {
  const text = assemblePdfText({ plan: plan(), results: new Map() })

  assert.equal(text, '第一页内容\n\n第二页内容')
  assert.doesNotMatch(text, /PDF 共|第 \d+ 页｜OCR|OCR 页/)
})

test('assemblePdfText prefers recognized text for scanned pages', () => {
  const text = assemblePdfText({
    plan: plan({
      pages: [
        { pageNumber: 1, type: 'text', text: '第一页内容' },
        { pageNumber: 2, type: 'ocr', text: '页眉' },
      ],
    }),
    results: new Map([[2, { text: '扫描页识别结果' }]]),
  })

  assert.equal(text, '第一页内容\n\n扫描页识别结果')
})

test('cleanRecognizedText keeps page text and drops layout markers', () => {
  const text = cleanRecognizedText(
    '<｜ref｜>季度收入<｜/ref｜><｜box｜>[[12,34,56,78]]<｜/box｜>\n第二行',
  )

  assert.equal(text, '季度收入\n第二行')
})
