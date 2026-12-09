import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  diagnosePageContent,
  emptyPage,
  pageContentSchema,
  pageContentKey,
  pagePlainText,
  pagePolicy,
} from '../src/page-content.js'
import { pageFromMarkdown, pageToMarkdown } from '../src/page-markdown.js'
import { workspaceCommandSchema } from '../src/knowledge-workspace.js'

test('page content preserves rich blocks, Unicode, tasks, table alignment, code and footnotes', () => {
  const markdown =
    '# 项目计划\n\n**中文**与*重点*、~~删除~~、`代码`及[来源](https://example.test)。\n\n- [x] 已完成\n- [ ] 待处理\n  - 子项\n\n> 引用正文\n\n|事项|状态|\n|:---|---:|\n|检查|通过|\n\n```typescript\nconst count = 1\n```\n\n---\n\n脚注[^n]\n\n[^n]: 注释正文'
  const page = pageFromMarkdown(markdown)
  assert.equal(pageContentSchema.safeParse(page).success, true)
  const exported = pageToMarkdown(page)
  assert.match(exported, /\*\*中文\*\*/)
  assert.match(exported, /\[x\]/)
  assert.match(exported, /typescript/)
  assert.match(exported, /\[\^n\]/)
  assert.match(pagePlainText(page), /注释正文/)
  assert.equal(pagePlainText(pageFromMarkdown(exported)), pagePlainText(page))
})

test('canonical JSON comparisons survive PostgreSQL object-key reordering and retain block identity', () => {
  const page = pageFromMarkdown('一段正文')
  const root = page.document.content![0]!
  const reordered = {
    document: {
      content: [{ attrs: root.attrs, content: root.content, type: root.type }],
      type: 'doc',
    },
    schemaVersion: 1,
  }
  assert.equal(pageContentKey(page), pageContentKey(reordered as typeof page))
  const copy = structuredClone(page)
  copy.document.content![0]!.attrs!.blockId = crypto.randomUUID()
  assert.notEqual(pageContentKey(page), pageContentKey(copy))
})

test('page validation rejects unknown nodes, attributes, duplicate identities and invalid grammar', () => {
  const page = emptyPage()
  for (const invalid of [
    { schemaVersion: 2, document: page.document },
    { schemaVersion: 1, document: { type: 'script' } },
    { ...page, command: 'execute' },
    {
      ...page,
      document: {
        type: 'doc',
        content: [page.document.content![0], page.document.content![0]],
      },
    },
    {
      ...page,
      document: {
        type: 'doc',
        content: [{ type: 'text', text: '不能直接放在根节点' }],
      },
    },
    {
      ...page,
      document: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            attrs: { blockId: crypto.randomUUID(), onclick: 'run()' },
          },
        ],
      },
    },
    { ...page, document: { type: '__proto__' } },
  ])
    assert.equal(pageContentSchema.safeParse(invalid).success, false)
  const cyclic: { schemaVersion: number; document: unknown } = {
    schemaVersion: 1,
    document: null,
  }
  const root: { type: string; content: unknown[] } = {
    type: 'doc',
    content: [],
  }
  root.content.push(root)
  cyclic.document = root
  assert.equal(pageContentSchema.safeParse(cyclic).success, false)
})

test('bounded page validation rejects excessive depth, text and node counts without recursion overflow', () => {
  assert.equal(
    pageContentSchema.safeParse(pageFromMarkdown('a'.repeat(100000))).success,
    true,
  )
  const page = emptyPage()
  page.document.content![0]!.content = [
    { type: 'text', text: 'a'.repeat(100001) },
  ]
  assert.equal(pageContentSchema.safeParse(page).success, false)
  let node = emptyPage().document.content![0]!
  for (let depth = 0; depth < 100; depth++)
    node = {
      type: 'blockquote',
      attrs: { blockId: crypto.randomUUID() },
      content: [node],
    }
  assert.equal(
    pageContentSchema.safeParse({
      schemaVersion: 1,
      document: { type: 'doc', content: [node] },
    }).success,
    false,
  )
  assert.equal(
    pageContentSchema.safeParse({
      schemaVersion: 1,
      document: {
        type: 'doc',
        content: Array.from(
          { length: 10001 },
          () => emptyPage().document.content![0],
        ),
      },
    }).success,
    false,
  )
})

test('Markdown import preserves references without permitting active HTML or unsafe links', () => {
  const page = pageFromMarkdown(
    '[来源][ref]\n\n[ref]: https://example.test/\n\n[危险](javascript:alert(1))\n\n<script>alert(1)</script>\n\n![图片](https://example.test/a.png)',
  )
  assert.equal(pageContentSchema.safeParse(page).success, true)
  assert.match(pagePlainText(page), /危险/)
  assert.doesNotMatch(JSON.stringify(page), /javascript:/)
  assert.match(pagePlainText(page), /<script>/)
  assert.match(pageToMarkdown(page), /https:\/\/example.test\//)
})

test('page media, columns and inline math keep bounded attributes and export text', () => {
  const id = () => crypto.randomUUID()
  const paragraph = (text: string) => ({
    type: 'paragraph',
    attrs: { blockId: id() },
    content: [{ type: 'text', text }],
  })
  const asset = `/api/knowledge/assets/${id()}`
  const page = {
    schemaVersion: 1,
    document: {
      type: 'doc',
      content: [
        {
          type: 'image-block',
          attrs: { blockId: id(), src: asset, caption: '图说', ratio: 0.5 },
        },
        {
          type: 'video-block',
          attrs: { blockId: id(), src: asset, caption: '视频说明' },
        },
        {
          type: 'file-block',
          attrs: {
            blockId: id(),
            src: asset,
            name: '计划.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 1024,
          },
        },
        {
          type: 'columns',
          attrs: { blockId: id(), count: 2 },
          content: [
            {
              type: 'column',
              attrs: { blockId: id() },
              content: [paragraph('左栏')],
            },
            {
              type: 'column',
              attrs: { blockId: id() },
              content: [paragraph('右栏')],
            },
          ],
        },
        {
          type: 'paragraph',
          attrs: { blockId: id() },
          content: [{ type: 'math_inline', attrs: { value: 'a^2+b^2' } }],
        },
        {
          type: 'paragraph',
          attrs: { blockId: id() },
          content: [
            {
              type: 'mention',
              attrs: { userId: 'user-1', name: '张三' },
            },
          ],
        },
      ],
    },
  }
  assert.equal(pageContentSchema.safeParse(page).success, true)
  assert.match(pagePlainText(page as never), /图说/)
  assert.match(pagePlainText(page as never), /计划\.pdf/)
  assert.match(pagePlainText(page as never), /左栏/)
  assert.match(pagePlainText(page as never), /a\^2\+b\^2/)
  assert.match(pagePlainText(page as never), /@张三/)
  const exported = pageToMarkdown(page as never)
  assert.match(exported, /!\[图说\]\(/i)
  assert.match(exported, /左栏/)
  assert.match(exported, /\$a\^2\+b\^2\$/)
  assert.equal(
    pageContentSchema.safeParse({
      ...page,
      document: {
        ...page.document,
        content: [
          {
            ...page.document.content[3],
            attrs: { blockId: id(), count: 3 },
          },
        ],
      },
    }).success,
    false,
  )
})

test('diagnosePageContent separates depth, size, unsafe source, and structural errors', () => {
  const id = () => crypto.randomUUID()
  const paragraph = (value: string) => ({
    type: 'paragraph',
    attrs: { blockId: id() },
    content: [{ type: 'text', text: value }],
  })
  assert.equal(diagnosePageContent(emptyPage()), null)
  assert.equal(
    diagnosePageContent({
      schemaVersion: 1,
      document: {
        type: 'doc',
        content: [{ type: 'code_block', attrs: { language: '' } }],
      },
    }),
    'invalid_structure',
  )
  assert.equal(
    diagnosePageContent({
      schemaVersion: 1,
      document: {
        type: 'doc',
        content: [
          {
            type: 'image-block',
            attrs: {
              blockId: id(),
              src: 'javascript:alert(1)',
              caption: '',
              ratio: 1,
            },
          },
        ],
      },
    }),
    'unsafe_source',
  )
  let nested: Record<string, unknown> = paragraph('深层')
  for (let i = 0; i < pagePolicy.depth + 2; i++)
    nested = { type: 'blockquote', attrs: { blockId: id() }, content: [nested] }
  assert.equal(
    diagnosePageContent({
      schemaVersion: 1,
      document: { type: 'doc', content: [nested] },
    }),
    'depth',
  )
  assert.equal(
    diagnosePageContent({
      schemaVersion: 1,
      document: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            attrs: { blockId: id() },
            content: [
              { type: 'text', text: '第一行' },
              { type: 'hardbreak', attrs: { isInline: false } },
              { type: 'text', text: '第二行' },
            ],
          },
        ],
      },
    }),
    null,
  )
  assert.equal(
    pageContentSchema.safeParse(
      pageFromMarkdown('>\n\n![相对图片](foo.png)\n\n正文'),
    ).success,
    true,
  )
  assert.equal(
    diagnosePageContent({
      schemaVersion: 1,
      document: {
        type: 'doc',
        content: [paragraph('字'.repeat(pagePolicy.characters + 1))],
      },
    }),
    'size',
  )
})

test('workspace writes require structured pages and have no folder creation path', () => {
  const command = {
    action: 'saveNote',
    documentId: crypto.randomUUID(),
    baseId: crypto.randomUUID(),
    parentId: crypto.randomUUID(),
    title: '页面标题',
    content: emptyPage(),
    expectedRevision: '0',
    mutationId: crypto.randomUUID(),
  }
  assert.equal(workspaceCommandSchema.safeParse(command).success, true)
  assert.equal(
    workspaceCommandSchema.safeParse({ ...command, content: '# 普通 Markdown' })
      .success,
    false,
  )
  assert.equal(
    workspaceCommandSchema.safeParse({
      action: 'createFolder',
      id: crypto.randomUUID(),
      baseId: command.baseId,
      title: '旧类型',
      parentId: null,
    }).success,
    false,
  )
})
