import { pageFromMarkdown } from '@velin/contracts/page-markdown'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { enterpriseGroupDetailsSchema } from '@velin/contracts/knowledge'
import { attachmentUploadHeaders } from '@velin/contracts/attachments'
import { hashPassword } from 'better-auth/crypto'

const databaseUrl = process.env.VELIN_TEST_DATABASE_URL
if (databaseUrl) assert.match(new URL(databaseUrl).pathname, /^\/velin_.*test$/)

test(
  'authenticated Next.js pages complete SSR without a client-rendering bailout',
  { skip: !databaseUrl, timeout: 45_000 },
  async () => {
    const reservation = createServer()
    reservation.listen(0, '127.0.0.1')
    await once(reservation, 'listening')
    const address = reservation.address()
    assert.ok(address && typeof address === 'object')
    const port = address.port
    await new Promise<void>((resolve) => reservation.close(() => resolve()))
    const origin = `https://velin.example.test`
    const baseUrl = `http://127.0.0.1:${port}`
    Object.assign(process.env, {
      NODE_ENV: 'production',
      DATABASE_URL: databaseUrl,
      APP_URL: origin,
      HOST: '127.0.0.1',
      PORT: String(port),
      BETTER_AUTH_SECRET: 'velin-ssr-fixture-secret-at-least-32-characters',
      PASSKEY_RP_ID: 'velin.example.test',
      GOOGLE_CLIENT_ID: '',
      GOOGLE_CLIENT_SECRET: '',
      REGISTRATION_MODE: 'allowlist',
      EMAIL_TRANSPORT: 'smtp',
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: '9',
      SMTP_USER: 'fixture',
      SMTP_PASSWORD: 'fixture',
      SMTP_SECURE: 'false',
      DEEPSEEK_API_KEY: 'fixture-not-used',
      TRUSTED_PROXY_ADDRESSES: '',
    })
    const { auth } = await import('../../src/lib/auth/server')
    const { databasePool } = await import('../../src/lib/database/connection')
    const context = await auth.$context
    const email = `ssr-${crypto.randomUUID()}@example.test`
    await databasePool.query(
      "insert into registration_access(email,expires_at) values($1,now()+interval '1 day')",
      [email],
    )
    const password = 'Velin-SSR-fixture-20261004!'
    const user = await context.internalAdapter.createUser(
      { name: 'SSR 测试账号', email, emailVerified: true },
      { method: 'email-password' },
    )
    const knowledgeBaseId = crypto.randomUUID()
    const knowledgeNoteId = crypto.randomUUID()
    let knowledgeNoteVersionId = crypto.randomUUID()
    const knowledgeDocumentId = crypto.randomUUID()
    const knowledgeVersionId = crypto.randomUUID()
    const knowledgeGroupId = crypto.randomUUID()
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', 'scripts/web-server.ts', 'production'],
      { env: { ...process.env }, stdio: 'ignore' },
    )
    const stopped = once(child, 'exit')
    try {
      await context.internalAdapter.createAccount({
        userId: user.id,
        accountId: user.id,
        providerId: 'credential',
        password: await hashPassword(password),
      })
      let ready = false
      for (let attempt = 0; attempt < 100; attempt += 1) {
        assert.equal(
          child.exitCode,
          null,
          'Next.js fixture exited during startup',
        )
        try {
          ready = (await fetch(`${baseUrl}/api/health`)).ok
        } catch {
          /* 启动期间等待监听端口。 */
        }
        if (ready) break
        await delay(100)
      }
      assert.ok(ready, 'Next.js fixture did not become ready')
      const login = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ email, password }),
      })
      assert.equal(login.status, 200)
      const credentials = (await login.json()) as { token: string }
      assert.equal(typeof credentials.token, 'string')
      const cookie = login.headers
        .getSetCookie()
        .map((value) => value.split(';', 1)[0])
        .join('; ')
      assert.ok(cookie)
      await databasePool.query(
        "insert into enterprise_member(user_id,role) values($1,'admin')",
        [user.id],
      )
      const knowledgeHeaders = {
        cookie,
        origin,
        'content-type': 'application/json',
        [attachmentUploadHeaders.accountId]: user.id,
      }
      const company = await fetch(`${baseUrl}/api/enterprise`, {
        headers: { cookie },
      }).then((response) => response.json())
      const createdGroup = await fetch(`${baseUrl}/api/enterprise`, {
        method: 'POST',
        headers: knowledgeHeaders,
        body: JSON.stringify({
          id: knowledgeGroupId,
          name: `SSR ${user.id}`,
          expectedRevision: company.revision,
        }),
      })
      assert.equal(createdGroup.status, 200)
      const createdBase = await fetch(`${baseUrl}/api/knowledge/bases`, {
        method: 'PUT',
        headers: knowledgeHeaders,
        body: JSON.stringify({
          id: knowledgeBaseId,
          name: `SSR library ${user.id}`,
          description: '生产验收知识库',
          archived: false,
          groupIds: [knowledgeGroupId],
          expectedRevision: '0',
        }),
      })
      assert.equal(createdBase.status, 200)
      const knowledgeText =
        '公司资料生产验收：住宿标准为599元。<script>alert("source-script")</script>'
      const knowledgeUpload = await fetch(`${baseUrl}/api/knowledge/uploads`, {
        method: 'POST',
        headers: {
          ...knowledgeHeaders,
          'content-type': 'application/octet-stream',
          [attachmentUploadHeaders.fileName]:
            encodeURIComponent('生产验收文件.txt'),
        },
        body: knowledgeText,
      })
      assert.equal(
        knowledgeUpload.status,
        200,
        await knowledgeUpload.clone().text(),
      )
      const staged = (await knowledgeUpload.json()).attachment
      const imported = await fetch(`${baseUrl}/api/knowledge/documents`, {
        method: 'POST',
        headers: knowledgeHeaders,
        body: JSON.stringify({
          baseId: knowledgeBaseId,
          documentId: knowledgeDocumentId,
          versionId: knowledgeVersionId,
          attachmentId: staged.id,
          expectedRevision: '0',
        }),
      })
      assert.equal(imported.status, 200)
      const published = await fetch(`${baseUrl}/api/knowledge/documents`, {
        method: 'PATCH',
        headers: knowledgeHeaders,
        body: JSON.stringify({
          documentId: knowledgeDocumentId,
          versionId: knowledgeVersionId,
          expectedRevision: '2',
        }),
      })
      assert.equal(published.status, 200)
      const writtenNote = await fetch(`${baseUrl}/api/knowledge/workspace`, {
        method: 'POST',
        headers: knowledgeHeaders,
        body: JSON.stringify({
          action: 'saveNote',
          baseId: knowledgeBaseId,
          documentId: knowledgeNoteId,
          mutationId: crypto.randomUUID(),
          title: '生产结构化页面验收',
          content: pageFromMarkdown(
            '生产直写条目验收：无需文件即可维护知识正文。',
          ),
          expectedRevision: '0',
        }),
      })
      assert.equal(writtenNote.status, 200, await writtenNote.clone().text())
      const savedNote = await writtenNote.json()
      assert.equal(savedNote.note.document.kind, 'note')
      const publishedNote = await fetch(`${baseUrl}/api/knowledge/workspace`, {
        method: 'POST',
        headers: knowledgeHeaders,
        body: JSON.stringify({
          action: 'publishPage',
          baseId: knowledgeBaseId,
          documentId: knowledgeNoteId,
          expectedRevision: savedNote.note.document.revision,
          mutationId: crypto.randomUUID(),
        }),
      })
      assert.equal(
        publishedNote.status,
        200,
        await publishedNote.clone().text(),
      )
      knowledgeNoteVersionId = (await publishedNote.json()).publication
        .currentVersionId
      for (const path of [
        '/api/knowledge/notes',
        `/api/knowledge/notes/${knowledgeNoteId}`,
      ])
        assert.equal(
          (await fetch(`${baseUrl}${path}`, { headers: knowledgeHeaders }))
            .status,
          404,
        )
      const previewNote = await fetch(
        `${baseUrl}/api/knowledge/versions/${knowledgeNoteVersionId}/chunks`,
        { headers: { cookie } },
      )
      assert.equal(previewNote.status, 200)
      assert.equal(previewNote.headers.get('cache-control'), 'no-store')
      assert.ok(
        (await previewNote.json()).chunks[0].content.includes('无需文件'),
      )
      const retrievalTest = await fetch(`${baseUrl}/api/knowledge/retrieval`, {
        method: 'POST',
        headers: knowledgeHeaders,
        body: JSON.stringify({
          baseId: knowledgeBaseId,
          query: '生产直写条目验收',
        }),
      })
      assert.equal(retrievalTest.status, 200)
      assert.ok(
        (await retrievalTest.json()).results.some(
          (hit: { source: { documentId: string } }) =>
            hit.source.documentId === knowledgeNoteId,
        ),
      )
      const sourceFile = await fetch(
        `${baseUrl}/api/knowledge/versions/${knowledgeVersionId}/source`,
        { headers: { cookie } },
      )
      assert.equal(sourceFile.status, 200)
      assert.equal(sourceFile.headers.get('cache-control'), 'no-store')
      assert.equal(sourceFile.headers.get('x-content-type-options'), 'nosniff')
      assert.equal(await sourceFile.text(), knowledgeText)
      const groupPath = `${baseUrl}/api/enterprise/groups/${knowledgeGroupId}`
      const groupHeaders = {
        cookie,
        origin,
        'content-type': 'application/json',
        [attachmentUploadHeaders.accountId]: user.id,
      }
      const groupDetails = enterpriseGroupDetailsSchema.parse(
        await (await fetch(groupPath, { headers: { cookie } })).json(),
      )
      assert.equal((await fetch(groupPath)).status, 401)
      const groupUpdate = {
        name: 'SSR group updated',
        memberIds: [user.id],
        baseGrants: [{ baseId: knowledgeBaseId, role: 'reader' }],
        expectedRevision: groupDetails.revision,
      }
      assert.equal(
        (
          await fetch(groupPath, {
            method: 'PATCH',
            headers: { ...groupHeaders, origin: 'https://foreign.example' },
            body: JSON.stringify(groupUpdate),
          })
        ).status,
        403,
      )
      assert.equal(
        (
          await fetch(groupPath, {
            method: 'PATCH',
            headers: groupHeaders,
            body: JSON.stringify(groupUpdate),
          })
        ).status,
        200,
      )
      const changedGroup = enterpriseGroupDetailsSchema.parse(
        await (await fetch(groupPath, { headers: { cookie } })).json(),
      )
      assert.equal(changedGroup.name, 'SSR group updated')
      assert.ok(
        changedGroup.bases.some(
          (document) =>
            document.id === knowledgeBaseId && document.role === 'reader',
        ),
      )
      // 穿过真实 Node/Next HTTP 入口，非法文本不能占用模型额度。
      const requestId = crypto.randomUUID()
      const invalidMessage = await fetch(`${baseUrl}/api/chat/stream`, {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({
          requestId,
          conversationId: crypto.randomUUID(),
          userMessageId: crypto.randomUUID(),
          content: 'invalid\u0000',
        }),
      })
      assert.equal(invalidMessage.status, 400)
      assert.ok(invalidMessage.headers.get('x-request-id'))
      assert.equal(
        (
          await databasePool.query(
            'select 1 from chat_request_usage where request_id=$1',
            [requestId],
          )
        ).rowCount,
        0,
      )
      // 大于 10MB 的 PDF 必须以原始流完整到达路由，并按 4MB 分块落库。
      const largePdf = Buffer.alloc(15 * 1024 * 1024, 0x20)
      largePdf.write('%PDF-1.7\n', 0, 'ascii')
      largePdf.write('%%EOF\n', largePdf.length - 6, 'ascii')
      const upload = await fetch(`${baseUrl}/api/chat/attachments`, {
        method: 'POST',
        headers: {
          cookie,
          'content-type': 'application/octet-stream',
          [attachmentUploadHeaders.accountId]: user.id,
          [attachmentUploadHeaders.fileName]:
            encodeURIComponent('large-fixture.pdf'),
        },
        body: largePdf,
      })
      assert.equal(
        upload.status,
        200,
        'a large PDF must be streamed without multipart truncation',
      )
      const uploaded = (await upload.json()) as {
        attachment?: { id?: string; sizeBytes?: number }
      }
      const uploadedAttachmentId = uploaded.attachment?.id
      assert.equal(uploaded.attachment?.sizeBytes, largePdf.length)
      assert.ok(uploadedAttachmentId)
      const chunks = await databasePool.query<{
        count: number
        bytes: string
      }>(
        `select count(*)::int as count, sum(octet_length(data))::bigint as bytes
         from chat_attachment_source_chunk where attachment_id = $1`,
        [uploadedAttachmentId],
      )
      assert.ok((chunks.rows[0]?.count ?? 0) > 1)
      assert.equal(Number(chunks.rows[0]?.bytes), largePdf.length)
      const cleanup = await fetch(
        `${baseUrl}/api/chat/attachments/${uploadedAttachmentId}`,
        { method: 'DELETE', headers: { cookie } },
      )
      assert.equal(cleanup.status, 204)
      assert.equal(
        (
          await databasePool.query(
            'select 1 from chat_attachment_source_chunk where attachment_id = $1',
            [uploadedAttachmentId],
          )
        ).rowCount,
        0,
      )
      const conversationId = crypto.randomUUID()
      await databasePool.query(
        "insert into chat_conversation(id,user_id,title,model) values($1,$2,'SSR fixture','deepseek-flash')",
        [conversationId, user.id],
      )
      await databasePool.query(
        "insert into chat_message(id,conversation_id,role,content,status) values($1,$2,'user','只有正文包含搜索边界验收词','completed')",
        [crypto.randomUUID(), conversationId],
      )
      const search = await fetch(
        `${baseUrl}/api/chat/conversations?${new URLSearchParams({ search: '搜索边界验收词' })}`,
        { headers: { cookie } },
      )
      assert.equal(search.status, 200)
      assert.deepEqual(
        (await search.json()).conversations.map(
          (item: { id: string }) => item.id,
        ),
        [conversationId],
      )
      for (const path of [
        '/knowledge',
        `/knowledge?baseId=${knowledgeBaseId}`,
        `/knowledge/sources/${knowledgeVersionId}`,
      ])
        assert.equal(
          (
            await fetch(baseUrl + path, {
              headers: { cookie },
              redirect: 'manual',
            })
          ).status,
          404,
          path,
        )
      for (const path of [
        '/security',
        '/security/passkeys',
        '/account/sessions',
        '/account',
      ]) {
        const response = await fetch(baseUrl + path, {
          headers: { cookie },
          redirect: 'manual',
        })
        assert.equal(response.status, 200, path)
        const policy = response.headers.get('content-security-policy') ?? ''
        assert.match(policy, /frame-ancestors 'none'/, path)
        const nonce = policy.match(
          /script-src 'self' 'nonce-([^']+)' 'strict-dynamic'/,
        )?.[1]
        assert.ok(nonce, path)
        assert.doesNotMatch(
          policy,
          /unsafe-eval|script-src[^;]*unsafe-inline/,
          path,
        )
        assert.equal(response.headers.get('x-frame-options'), 'DENY', path)
        const html = await response.text()
        assert.ok(!html.includes('<script>alert("source-script")</script>'))
        if (path === '/account')
          assert.doesNotMatch(html, /管理资料|公司知识管理|href="\/knowledge/)

        for (const script of html.matchAll(/<script\b[^>]*>/g)) {
          assert.ok(
            script[0].includes(`nonce="${nonce}"`),
            script[0].slice(0, 100),
          )
        }
        assert.doesNotMatch(
          html,
          /Missing getServerSnapshot|Switched to client rendering|<template[^>]*data-(?:msg|dgst)=/,
          path,
        )
        assert.equal(
          html.includes(credentials.token),
          false,
          'SSR must not serialize session credentials',
        )
        if (path === '/account') {
          assert.match(
            html,
            /class="[^"]*panel-row-description[^"]*"[^>]*>管理密码、通行密钥和双重认证。<\/span>/,
            'card descriptions remain independent of page title introductions',
          )
          // 验证真实发布 URL 与缓存，不把源码中的字体文件存在视为资源已发布。
          const stylesheets = new Set(
            [...html.matchAll(/href="([^"\s]+\.css)"/g)].map(
              (match) => match[1],
            ),
          )
          const checkedFonts = new Set<string>()
          for (const stylesheet of stylesheets) {
            const cssResponse = await fetch(new URL(stylesheet, baseUrl))
            assert.equal(cssResponse.status, 200)
            const css = await cssResponse.text()
            const fonts = css.matchAll(
              /url\(["']?([^\s)"']*(han-sans-common|inter-latin-normal|inter-latin-italic)-[^\s)"']*\.woff2)["']?\)/g,
            )
            for (const [, font, family] of fonts) {
              const fontUrl = new URL(font, cssResponse.url)
              const fontResponse = await fetch(fontUrl)
              assert.equal(fontResponse.status, 200, fontUrl.href)
              assert.match(
                fontResponse.headers.get('content-type') ?? '',
                /font\/woff2/,
              )
              assert.match(
                fontResponse.headers.get('cache-control') ?? '',
                /immutable/,
              )
              const bytes = Buffer.from(await fontResponse.arrayBuffer())
              assert.equal(bytes.subarray(0, 4).toString(), 'wOF2')
              checkedFonts.add(family)
            }
          }
          assert.deepEqual(
            [...checkedFonts].sort(),
            ['han-sans-common', 'inter-latin-italic', 'inter-latin-normal'],
            'Published CSS must serve both shared font families and real italic',
          )
        }
      }
      assert.equal(
        (
          await fetch(groupPath, {
            method: 'DELETE',
            headers: groupHeaders,
            body: JSON.stringify({ expectedRevision: changedGroup.revision }),
          })
        ).status,
        200,
      )
      assert.equal(
        (await fetch(groupPath, { headers: { cookie } })).status,
        404,
      )
      assert.equal(
        (
          await databasePool.query(
            'select 1 from knowledge_document where id=$1',
            [knowledgeDocumentId],
          )
        ).rowCount,
        1,
      )
    } finally {
      child.kill('SIGTERM')
      const deadline = setTimeout(() => child.kill('SIGKILL'), 10_000)
      await stopped
      clearTimeout(deadline)
      await databasePool.query(
        'update knowledge_document set current_version_id=null where id=any($1::uuid[])',
        [[knowledgeDocumentId, knowledgeNoteId]],
      )
      await databasePool.query(
        'delete from knowledge_document where id=any($1::uuid[])',
        [[knowledgeDocumentId, knowledgeNoteId]],
      )
      await databasePool.query('delete from knowledge_base where id=$1', [
        knowledgeBaseId,
      ])
      await databasePool.query('delete from enterprise_group where id=$1', [
        knowledgeGroupId,
      ])
      await databasePool.query('delete from "user" where id = $1', [user.id])
      await databasePool.query(
        'delete from registration_access where email=$1',
        [email],
      )
      await databasePool.query('delete from "rateLimit" where key=$1', [
        `velin:chat:search:${user.id}`,
      ])
      await databasePool.query('delete from "rateLimit" where key = $1', [
        '127.0.0.1|/sign-in/email',
      ])
      await databasePool.end()
    }
  },
)
