import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import type { MessageAttachment } from '@velin/contracts/chat'

// 使用与桌面构建相同的 JSX/CSS 管线加载共享视图，检查真实渲染结果。
async function loadViews() {
  const server = await createServer({
    configFile: false,
    plugins: [react()],
    server: { middlewareMode: true },
    appType: 'custom',
  })
  try {
    const { AccountOverview } = (await server.ssrLoadModule(
      '../../packages/ui/src/AccountOverview.tsx',
    )) as typeof import('@velin/ui/AccountOverview.tsx')
    const { TruncatedText } = (await server.ssrLoadModule(
      '../../packages/ui/src/TruncatedText.tsx',
    )) as typeof import('@velin/ui/TruncatedText.tsx')
    const { AttachmentChips } = (await server.ssrLoadModule(
      '/src/renderer/features/chat/AttachmentChips.tsx',
    )) as typeof import('../src/renderer/features/chat/AttachmentChips')
    return { AccountOverview, TruncatedText, AttachmentChips }
  } finally {
    await server.close()
  }
}
const { AccountOverview, TruncatedText, AttachmentChips } = await loadViews()

test('account cards retain names and descriptions without native hover titles', () => {
  const html = renderToStaticMarkup(
    createElement(AccountOverview, {
      name: '用于检查完整用户名的合成账号',
      email: 'fixture@example.test',
      avatar: '测',
      onEditAvatar() {},
      onEditName() {},
      onSignOut() {},
      security: { href: '/security' },
      devices: { href: '/account/sessions' },
    }),
  )
  assert.doesNotMatch(html, /\stitle\s*=/i)
  assert.match(html, /退出当前账号/)
  assert.match(html, /移除当前设备上的登录会话。/)
  assert.match(html, /aria-label="更换头像"/)
  assert.match(html, /fixture@example.test/)
})

test('ellipsis is visual only and does not add a tooltip or extra tab stop', () => {
  const name = '很长的公司资料名称'.repeat(20)
  const html = renderToStaticMarkup(createElement(TruncatedText, null, name))
  assert.ok(html.includes(name))
  assert.doesNotMatch(html, /\stitle\s*=|tabindex=|role="tooltip"/i)
})

test('message attachments and composer cards keep full filenames and accessible actions', () => {
  const attachment: MessageAttachment = {
    id: 'fixture-file',
    kind: 'file',
    name: '资料长文件名'.repeat(20) + '.txt',
    mimeType: 'text/plain',
    sizeBytes: 42,
    status: 'ready',
  }
  for (const variant of ['message', 'composer'] as const) {
    const html = renderToStaticMarkup(
      createElement(AttachmentChips, {
        attachments: [attachment],
        variant,
        onRemove() {},
      }),
    )
    assert.doesNotMatch(html, /\stitle\s*=/i)
    assert.ok(html.includes(attachment.name))
    assert.ok(html.includes(`aria-label="移除附件 ${attachment.name}"`))
  }
})
