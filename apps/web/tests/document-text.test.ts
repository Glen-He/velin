import assert from 'node:assert/strict'
import { test } from 'node:test'
import { attachmentLimits } from '@velin/contracts/attachments'
import { isValidStorageText } from '@velin/contracts/policy'
import { extractAttachmentText } from '../src/lib/documents/extract'
import { normalizeDocumentText } from '../src/lib/chat/text'

test('document extraction safely truncates an emoji at the text budget boundary', async () => {
  const prefix = 'a'.repeat(attachmentLimits.characters - 1)
  const extracted = await extractAttachmentText(
    'text/plain',
    new TextEncoder().encode(`${prefix}😀tail`),
  )
  assert.equal(extracted.text, prefix)
  assert.equal(extracted.extractionStatus, 'partial')
  assert.equal(isValidStorageText(extracted.text), true)
  assert.equal(
    normalizeDocumentText('  \n中文😀\u0000\uD800\uDC01\uDC00\r\n'),
    '中文😀�𐀁�',
  )
})

test('literal truncation notices in source text cannot determine extraction coverage', async () => {
  const source = '这是文件原文：[内容过长，已截断]'
  const result = await extractAttachmentText(
    'text/plain',
    new TextEncoder().encode(source),
  )
  assert.equal(result.text, source)
  assert.equal(result.extractionStatus, 'complete')
})

test('an oversized spreadsheet cell reports partial extraction', async () => {
  const ExcelJS = (await import('exceljs')).default
  const book = new ExcelJS.Workbook()
  book.addWorksheet('数据').getCell('A1').value = '值'.repeat(
    attachmentLimits.xlsxCellCharacters + 1,
  )
  const bytes = await book.xlsx.writeBuffer()
  const result = await extractAttachmentText(
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    new Uint8Array(bytes),
  )
  assert.equal(result.extractionStatus, 'partial')
  assert.ok(
    result.text.includes('值'.repeat(attachmentLimits.xlsxCellCharacters)),
  )
  assert.ok(
    !result.text.includes('值'.repeat(attachmentLimits.xlsxCellCharacters + 1)),
  )
})

test('the isolated text worker reports unread bytes even when the prefix trims to a short document', async () => {
  const { writeFile } = await import('node:fs/promises')
  const { createAttachmentTempPath, removeAttachmentTempFile } = await import(
    '../src/lib/chat/attachment-temp'
  )
  const { processDocument } = await import('../src/lib/documents/process')
  const path = await createAttachmentTempPath()
  const bytes = Buffer.from('开头' + ' '.repeat(500_000) + '结尾证据')
  try {
    await writeFile(path, bytes, { mode: 0o600, flag: 'wx' })
    const result = await processDocument('text/plain', path, bytes.length)
    assert.equal(result.extractionStatus, 'partial')
    assert.equal(result.text, '开头')
  } finally {
    await removeAttachmentTempFile(path)
  }
})
