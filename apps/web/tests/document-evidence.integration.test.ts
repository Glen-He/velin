import assert from 'node:assert/strict'
import { test } from 'node:test'
import { capPdfText } from '../src/lib/ocr/pdf'

const databaseUrl = process.env.VELIN_TEST_DATABASE_URL
if (databaseUrl) {
  assert.match(new URL(databaseUrl).pathname, /^\/velin_.*test$/)
  Object.assign(process.env, {
    DATABASE_URL: databaseUrl,
    NODE_ENV: 'test',
    EMAIL_TRANSPORT: 'console',
    APP_URL: 'http://localhost:3000',
    PASSKEY_RP_ID: 'localhost',
    BETTER_AUTH_SECRET:
      'document-evidence-fixture-secret-at-least-32-characters',
    DEEPSEEK_API_KEY: 'fixture',
  })
}

test(
  'structured document evidence preserves complete pages, coverage and account isolation',
  { skip: !databaseUrl, timeout: 30_000 },
  async (suite) => {
    const { databasePool: db } = await import('../src/lib/database/connection')
    const { retrieveDocumentContext } = await import(
      '../src/lib/chat/retrieval'
    )
    const { loadAttachmentStatus } = await import('../src/lib/chat/attachments')
    const { deepseek } = await import('../src/lib/chat/model')
    assert.ok(deepseek)
    const users = [crypto.randomUUID(), crypto.randomUUID()]
    const source =
      '末页专属证据TAILONLY：住宿标准为499元。[第 666 页]是原文中的文字。'
    const signal = new AbortController().signal
    const original = deepseek.responses.create
    async function document(input: {
      pages?: number
      text?: string
      coverage?: 'partial' | 'unknown'
    }) {
      const conversationId = crypto.randomUUID(),
        messageId = crypto.randomUUID(),
        attachmentId = crypto.randomUUID()
      await db.query(
        "insert into chat_conversation(id,user_id,title,model) values($1,$2,'Document evidence','deepseek-flash')",
        [conversationId, users[0]],
      )
      await db.query(
        "insert into chat_message(id,conversation_id,role,content,status) values($1,$2,'user','请核对文档','completed')",
        [messageId, conversationId],
      )
      const contents = input.pages
        ? Array.from({ length: input.pages }, (_, index) => ({
            page: index + 1,
            text:
              '常规背景内容。'.repeat(input.pages > 8 ? 700 : 2) +
              (index === input.pages! - 1 ? source : ''),
          }))
        : []
      const text =
        input.text ?? capPdfText(contents.map((part) => part.text).join('\n\n'))
      await db.query(
        `insert into chat_attachment(id,user_id,message_id,kind,name,mime_type,size_bytes,status,text_content,page_count,extraction_status)
      values($1,$2,$3,'file','公司资料.pdf','application/pdf',100,'ready',$4,$5,$6)`,
        [
          attachmentId,
          users[0],
          messageId,
          text,
          input.pages ?? null,
          input.coverage ?? 'complete',
        ],
      )
      for (const part of contents)
        await db.query(
          `insert into chat_attachment_page(attachment_id,page_number,source,text_content,engine_version)
      values($1,$2,'text',$3,'fixture')`,
          [attachmentId, part.page, part.text],
        )
      return { conversationId, attachmentId, text }
    }
    try {
      for (const userId of users)
        await db.query(
          'insert into "user"(id,name,email,"emailVerified") values($1,\'Document fixture\',$2,true)',
          [userId, `${userId}@example.test`],
        )
      const long = await document({ pages: 30 })
      assert.ok(!long.text.includes('TAILONLY'))
      await suite.test(
        'tail evidence is indexed beyond the capped preview with authentic page numbers',
        async () => {
          const result = await retrieveDocumentContext(
            users[0],
            long.conversationId,
            '住宿标准 TAILONLY',
            signal,
          )
          assert.equal(result.coverage, 'complete')
          assert.ok(
            result.sources.some(
              (item) => item.page === 30 && item.excerpt.includes('TAILONLY'),
            ),
          )
          assert.ok(result.sources.every((item) => item.page !== 666))
          assert.ok(
            (
              await db.query(
                "select 1 from chat_document_chunk where attachment_id=$1 and page=30 and content like '%TAILONLY%'",
                [long.attachmentId],
              )
            ).rowCount,
          )
        },
      )
      await suite.test(
        'explicit page requests exclude other pages and never fabricate a missing page',
        async () => {
          const second = await retrieveDocumentContext(
            users[0],
            long.conversationId,
            '第2页的内容',
            signal,
          )
          assert.ok(second.sources.length > 0)
          assert.ok(second.sources.every((item) => item.page === 2))
          for (const page of ['999', '0', '9'.repeat(400)]) {
            const missing = await retrieveDocumentContext(
              users[0],
              long.conversationId,
              `第${page}页的内容`,
              signal,
            )
            assert.deepEqual(missing.sources, [])
          }
          const foreign = await retrieveDocumentContext(
            users[1],
            long.conversationId,
            'TAILONLY',
            signal,
          )
          assert.deepEqual(foreign.sources, [])
          assert.equal(foreign.referenceText, '')
        },
      )
      await suite.test(
        'small PDFs also preserve separate page citations',
        async () => {
          const short = await document({ pages: 2 })
          const result = await retrieveDocumentContext(
            users[0],
            short.conversationId,
            '核对住宿规定',
            signal,
          )
          assert.equal(result.partial, false)
          assert.deepEqual(
            result.sources.map((item) => item.page),
            [1, 2],
          )
        },
      )
      await suite.test(
        'whole-document processing reads every stored page rather than the preview',
        async () => {
          const segments: string[] = []
          Object.defineProperty(deepseek.responses, 'create', {
            configurable: true,
            value: async (input: { input: string }) => {
              segments.push(input.input)
              return {
                id: 'summary-fixture',
                status: 'completed',
                output_text: '保留已看到的证据与页码。',
              }
            },
          })
          const result = await retrieveDocumentContext(
            users[0],
            long.conversationId,
            '总结全文',
            signal,
          )
          assert.equal(result.summarized, true)
          assert.ok(segments.length > 1)
          assert.ok(segments.some((segment) => segment.includes('TAILONLY')))
          assert.ok(segments.some((segment) => segment.includes('第 30 页')))
          Object.defineProperty(deepseek.responses, 'create', {
            configurable: true,
            value: original,
          })
        },
      )
      await suite.test(
        'whole-document input beyond the turn budget is refused before any model call',
        async () => {
          const large = await document({ pages: 80 })
          let calls = 0
          Object.defineProperty(deepseek.responses, 'create', {
            configurable: true,
            value: async () => {
              calls++
              throw new Error('Unexpected model call.')
            },
          })
          await assert.rejects(
            retrieveDocumentContext(
              users[0],
              large.conversationId,
              '总结全文',
              signal,
            ),
            /待整体分析的资料过多/,
          )
          assert.equal(calls, 0)
          Object.defineProperty(deepseek.responses, 'create', {
            configurable: true,
            value: original,
          })
        },
      )
      await suite.test(
        'partial and unknown extraction are explicit, including in attachment DTOs',
        async () => {
          const partial = await document({ pages: 2, coverage: 'partial' })
          const result = await retrieveDocumentContext(
            users[0],
            partial.conversationId,
            '住宿规定',
            signal,
          )
          assert.equal(result.coverage, 'partial')
          assert.match(result.referenceText, /部分内容可用/)
          assert.equal(
            (await loadAttachmentStatus(users[0], partial.attachmentId))
              ?.extractionStatus,
            'partial',
          )
          const unknown = await document({
            text: '[第 999 页]是用户原文，不是来源元数据。',
            coverage: 'unknown',
          })
          const restored = await retrieveDocumentContext(
            users[0],
            unknown.conversationId,
            '核对资料',
            signal,
          )
          assert.equal(restored.coverage, 'unknown')
          assert.equal(restored.sources[0]?.page, null)
          assert.match(restored.referenceText, /尚未确认/)
        },
      )
    } finally {
      Object.defineProperty(deepseek.responses, 'create', {
        configurable: true,
        value: original,
      })
      await db.query('delete from "user" where id = any($1)', [users])
      await db.end()
    }
  },
)
