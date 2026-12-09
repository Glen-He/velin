import { z } from 'zod'
import { isValidStorageText } from './policy.js'

export const pagePolicy = {
  schemaVersion: 1,
  nodes: 10_000,
  depth: 32,
  characters: 100_000,
  bytes: 1_000_000,
} as const
export type PageMark = {
  type: 'strong' | 'emphasis' | 'inlineCode' | 'link' | 'strike_through'
  attrs?: Record<string, string | null>
}
export type PageNode = {
  type:
    | 'doc'
    | 'paragraph'
    | 'heading'
    | 'blockquote'
    | 'callout'
    | 'bullet_list'
    | 'ordered_list'
    | 'list_item'
    | 'code_block'
    | 'hr'
    | 'table'
    | 'table_header_row'
    | 'table_row'
    | 'table_header'
    | 'table_cell'
    | 'text'
    | 'hardbreak'
    | 'image'
    | 'image-block'
    | 'video-block'
    | 'file-block'
    | 'columns'
    | 'column'
    | 'math_inline'
    | 'mention'
    | 'html'
    | 'footnote_definition'
    | 'footnote_reference'
  attrs?: Record<string, string | number | boolean | null | number[]>
  content?: PageNode[]
  text?: string
  marks?: PageMark[]
}
export type PageContent = { schemaVersion: 1; document: PageNode }
const text = z.string().refine(isValidStorageText)
const blockId = z.uuid()
const block = z.object({ blockId }).strict()
const cell = block
  .extend({
    alignment: z.enum(['left', 'center', 'right']).nullable().optional(),
    colspan: z.number().int().min(1).max(100).optional(),
    rowspan: z.number().int().min(1).max(100).optional(),
    colwidth: z
      .array(z.number().int().min(0).max(10000))
      .max(100)
      .nullable()
      .optional(),
  })
  .strict()
const nodeAttributes = {
  doc: z.object({}).strict(),
  text: z.object({}).strict(),
  hardbreak: z.object({ isInline: z.boolean().optional() }).strict(),
  paragraph: block,
  heading: block
    .extend({
      level: z.number().int().min(1).max(6),
      id: text.max(500).optional(),
    })
    .strict(),
  blockquote: block,
  callout: block
    .extend({
      tone: z.enum(['neutral', 'info', 'warning']).default('info'),
    })
    .strict(),
  bullet_list: block.extend({ spread: z.boolean().optional() }).strict(),
  ordered_list: block
    .extend({
      spread: z.boolean().optional(),
      order: z.number().int().min(1).max(1_000_000_000).optional(),
    })
    .strict(),
  list_item: block
    .extend({
      spread: z.boolean().optional(),
      label: text.max(30).optional(),
      listType: z.enum(['bullet', 'ordered']).optional(),
      checked: z.boolean().nullable().optional(),
    })
    .strict(),
  code_block: block.extend({ language: text.max(100).optional() }).strict(),
  hr: block,
  table: block,
  table_header_row: block,
  table_row: block,
  table_header: cell,
  table_cell: cell,
  image: z
    .object({
      src: text.max(2048),
      alt: text.max(2000).nullable().optional(),
      title: text.max(2000).nullable().optional(),
    })
    .strict(),
  'image-block': block
    .extend({
      src: text.max(2048),
      caption: text.max(2000),
      ratio: z.number().min(0.01).max(100),
    })
    .strict(),
  'video-block': block
    .extend({
      src: text.max(2048),
      caption: text.max(2000),
    })
    .strict(),
  'file-block': block
    .extend({
      src: text.max(2048),
      name: text.max(200),
      mimeType: text.max(100),
      sizeBytes: z
        .number()
        .int()
        .positive()
        .max(50 * 1024 ** 2),
    })
    .strict(),
  columns: block.extend({ count: z.number().int().min(2).max(3) }).strict(),
  column: block,
  math_inline: z.object({ value: text.max(2000) }).strict(),
  mention: z.object({ userId: text.max(200), name: text.max(254) }).strict(),
  footnote_definition: block.extend({ label: text.max(500) }).strict(),
  footnote_reference: z.object({ label: text.max(500) }).strict(),
  html: z.object({ value: text.max(pagePolicy.characters) }).strict(),
}
const markAttributes = {
  strong: z.object({ marker: z.string().max(4).optional() }).strict(),
  emphasis: z.object({ marker: z.string().max(4).optional() }).strict(),
  inlineCode: z.object({}).strict(),
  strike_through: z.object({}).strict(),
  link: z
    .object({
      href: text.max(2048),
      title: text.max(2000).nullable().optional(),
    })
    .strict(),
}
const inline = new Set([
  'text',
  'hardbreak',
  'image',
  'math_inline',
  'mention',
  'html',
  'footnote_reference',
])
export const pageBlockTypes = Object.keys(nodeAttributes).filter(
  (type) => type !== 'doc' && !inline.has(type),
) as Array<PageNode['type']>
const blocks = new Set<string>(pageBlockTypes)
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
export function isSafePageLink(value: string) {
  try {
    const url = new URL(value)
    return (
      ['https:', 'http:'].includes(url.protocol) &&
      !url.username &&
      !url.password
    )
  } catch {
    return false
  }
}
const knowledgeAssetSrcPattern =
  /^\/api\/knowledge\/assets\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export function isSafePageMediaSource(value: string) {
  if (!value) return true
  if (value !== value.trim()) return false
  if (knowledgeAssetSrcPattern.test(value)) return true
  return isSafePageLink(value)
}
function validChildren(type: string, children: readonly PageNode[]) {
  if (
    type === 'doc' ||
    type === 'blockquote' ||
    type === 'callout' ||
    type === 'footnote_definition'
  )
    return (
      children.length > 0 &&
      children.every(
        (child) =>
          blocks.has(child.type) &&
          child.type !== 'list_item' &&
          child.type !== 'column' &&
          !child.type.startsWith('table_'),
      )
    )
  if (type === 'columns')
    return (
      children.length >= 2 &&
      children.length <= 3 &&
      children.every((child) => child.type === 'column')
    )
  if (type === 'column')
    return (
      children.length > 0 &&
      children.every(
        (child) =>
          blocks.has(child.type) &&
          child.type !== 'list_item' &&
          child.type !== 'column' &&
          !child.type.startsWith('table_'),
      )
    )
  if (type === 'paragraph' || type === 'heading')
    return children.every((child) => inline.has(child.type))
  if (type === 'code_block')
    return children.every(
      (child) => child.type === 'text' && !child.marks?.length,
    )
  if (type === 'bullet_list' || type === 'ordered_list')
    return (
      children.length > 0 &&
      children.every((child) => child.type === 'list_item')
    )
  if (type === 'list_item')
    return (
      children[0]?.type === 'paragraph' &&
      children
        .slice(1)
        .every(
          (child) =>
            blocks.has(child.type) &&
            child.type !== 'list_item' &&
            child.type !== 'column' &&
            !child.type.startsWith('table_'),
        )
    )
  if (type === 'table')
    return (
      children.length >= 2 &&
      children[0]?.type === 'table_header_row' &&
      children.slice(1).every((child) => child.type === 'table_row')
    )
  if (type === 'table_row' || type === 'table_header_row')
    return (
      children.length > 0 &&
      children.every(
        (child) =>
          child.type === (type === 'table_row' ? 'table_cell' : 'table_header'),
      )
    )
  if (type === 'table_cell' || type === 'table_header')
    return children.length === 1 && children[0]?.type === 'paragraph'
  return children.length === 0
}
export type PageContentProblem =
  | 'depth'
  | 'size'
  | 'unsafe_source'
  | 'invalid_structure'

// 先迭代限制深度与节点数，再解析，避免递归 schema 被畸形树耗尽调用栈。
function inspectPage(value: unknown): PageContentProblem | null {
  if (
    !record(value) ||
    value.schemaVersion !== 1 ||
    Object.keys(value).some(
      (key) => !['schemaVersion', 'document'].includes(key),
    )
  )
    return 'invalid_structure'
  const pending: Array<{ node: unknown; depth: number }> = [
      { node: value.document, depth: 0 },
    ],
    ids = new Set<string>(),
    seen = new Set<unknown>()
  let count = 0,
    characters = 0
  while (pending.length) {
    const { node, depth } = pending.pop()!
    if (!record(node) || seen.has(node)) return 'invalid_structure'
    if (++count > pagePolicy.nodes) return 'size'
    if (depth > pagePolicy.depth) return 'depth'
    seen.add(node)
    if (
      typeof node.type !== 'string' ||
      !Object.hasOwn(nodeAttributes, node.type) ||
      (depth === 0) !== (node.type === 'doc') ||
      Object.keys(node).some(
        (key) => !['type', 'attrs', 'content', 'text', 'marks'].includes(key),
      )
    )
      return 'invalid_structure'
    const type = node.type as PageNode['type']
    if (!nodeAttributes[type].safeParse(node.attrs ?? {}).success)
      return 'invalid_structure'
    if (blocks.has(type)) {
      const id = record(node.attrs) ? node.attrs.blockId : null
      if (typeof id !== 'string' || ids.has(id)) return 'invalid_structure'
      ids.add(id)
    }
    if (type === 'text') {
      if (
        typeof node.text !== 'string' ||
        !node.text.length ||
        !isValidStorageText(node.text)
      )
        return 'invalid_structure'
      characters += node.text.length
    } else if (node.text !== undefined) return 'invalid_structure'
    if (
      type === 'html' &&
      record(node.attrs) &&
      typeof node.attrs.value === 'string'
    )
      characters += node.attrs.value.length
    if (characters > pagePolicy.characters) return 'size'
    if (node.marks !== undefined) {
      if (
        !inline.has(type) ||
        !Array.isArray(node.marks) ||
        node.marks.length > 5
      )
        return 'invalid_structure'
      const marks = new Set<string>()
      for (const mark of node.marks) {
        if (
          !record(mark) ||
          typeof mark.type !== 'string' ||
          !Object.hasOwn(markAttributes, mark.type) ||
          Object.keys(mark).some((key) => !['type', 'attrs'].includes(key)) ||
          marks.has(mark.type) ||
          !markAttributes[mark.type as PageMark['type']].safeParse(
            mark.attrs ?? {},
          ).success
        )
          return 'invalid_structure'
        marks.add(mark.type)
        if (
          mark.type === 'link' &&
          (!record(mark.attrs) || !isSafePageLink(String(mark.attrs.href)))
        )
          return 'unsafe_source'
      }
    }
    if (
      (type === 'image' ||
        type === 'image-block' ||
        type === 'video-block' ||
        type === 'file-block') &&
      (!record(node.attrs) ||
        !isSafePageMediaSource(String(node.attrs.src ?? '')))
    )
      return 'unsafe_source'
    if (node.content !== undefined && !Array.isArray(node.content))
      return 'invalid_structure'
    const children = (node.content ?? []) as PageNode[]
    if (
      (type === 'columns' &&
        record(node.attrs) &&
        node.attrs.count !== children.length) ||
      !children.every(
        (child) => record(child) && typeof child.type === 'string',
      ) ||
      !validChildren(type, children)
    )
      return 'invalid_structure'
    if (count + pending.length + children.length > pagePolicy.nodes)
      return 'size'
    for (const child of children)
      pending.push({ node: child, depth: depth + 1 })
  }
  if (
    new TextEncoder().encode(JSON.stringify(value)).length > pagePolicy.bytes ||
    pagePlainText(value as PageContent).length > pagePolicy.characters
  )
    return 'size'
  return null
}
export function diagnosePageContent(value: unknown): PageContentProblem | null {
  return inspectPage(value)
}
function validPage(value: unknown): value is PageContent {
  return inspectPage(value) === null
}
export const pageContentSchema = z.custom<PageContent>(
  validPage,
  '页面内容格式无效或超过编辑范围。',
)
export function emptyPage(): PageContent {
  return {
    schemaVersion: 1,
    document: {
      type: 'doc',
      content: [{ type: 'paragraph', attrs: { blockId: crypto.randomUUID() } }],
    },
  }
}
export function pagePlainText(page: PageContent): string {
  function content(node: PageNode): string {
    if (node.type === 'text') return node.text ?? ''
    if (node.type === 'hardbreak') return '\n'
    if (node.type === 'html') return String(node.attrs?.value ?? '')
    if (node.type === 'footnote_reference')
      return `[${String(node.attrs?.label ?? '')}]`
    if (node.type === 'image') return String(node.attrs?.alt ?? '')
    if (node.type === 'image-block' || node.type === 'video-block')
      return String(node.attrs?.caption ?? '')
    if (node.type === 'file-block') return String(node.attrs?.name ?? '')
    if (node.type === 'math_inline') return String(node.attrs?.value ?? '')
    if (node.type === 'mention') return `@${String(node.attrs?.name ?? '')}`
    return (node.content ?? [])
      .map(content)
      .join(
        [
          'doc',
          'blockquote',
          'callout',
          'columns',
          'column',
          'bullet_list',
          'ordered_list',
          'list_item',
          'table',
          'footnote_definition',
        ].includes(node.type)
          ? '\n'
          : ['table_row', 'table_header_row'].includes(node.type)
            ? '\t'
            : '',
      )
  }
  return content(page.document)
}
export function pageContentKey(page: PageContent): string {
  // PostgreSQL jsonb 不保留对象键顺序，幂等、脏检查与保存回执使用同一规范表示。
  function ordered(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(ordered)
    if (record(value))
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((key) => [key, ordered(value[key])]),
      )
    return value
  }
  return JSON.stringify(ordered(page))
}
