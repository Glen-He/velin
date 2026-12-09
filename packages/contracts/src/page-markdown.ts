import { fromMarkdown } from 'mdast-util-from-markdown'
import { toMarkdown } from 'mdast-util-to-markdown'
import { gfmFromMarkdown, gfmToMarkdown } from 'mdast-util-gfm'
import { gfm } from 'micromark-extension-gfm'
import type {
  Root,
  RootContent,
  BlockContent,
  PhrasingContent,
  Definition,
} from 'mdast'
import {
  emptyPage,
  isSafePageLink,
  isSafePageMediaSource,
  pageContentSchema,
} from './page-content.js'
import type { PageContent, PageNode, PageMark } from './page-content.js'

// Markdown 仅作为交换适配；解析与转义复用 unified 的 CommonMark / GFM 实现。
export function pageFromMarkdown(source: string): PageContent {
  if (source.length > 100_000) throw new Error('导入内容超过 10 万字。')
  const root = fromMarkdown(source, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  })
  const definitions = new Map<string, Definition>()
  for (const node of root.children)
    if (node.type === 'definition')
      definitions.set(node.identifier.toLowerCase(), node)
  const literal = (node: {
    position?: { start: { offset?: number }; end: { offset?: number } }
  }) =>
    source.slice(
      node.position?.start.offset ?? 0,
      node.position?.end.offset ?? 0,
    )
  const text = (value: string, marks: PageMark[] = []): PageNode[] =>
    value
      ? [{ type: 'text', text: value, ...(marks.length ? { marks } : {}) }]
      : []
  function inline(
    nodes: readonly PhrasingContent[],
    marks: PageMark[] = [],
  ): PageNode[] {
    return nodes.flatMap((node): PageNode[] => {
      if (node.type === 'text') return text(node.value, marks)
      if (node.type === 'break') return [{ type: 'hardbreak' }]
      if (node.type === 'inlineCode')
        return text(node.value, [
          ...marks.filter((mark) => mark.type !== 'inlineCode'),
          { type: 'inlineCode' },
        ])
      if (
        node.type === 'strong' ||
        node.type === 'emphasis' ||
        node.type === 'delete'
      )
        return inline(node.children, [
          ...marks,
          { type: node.type === 'delete' ? 'strike_through' : node.type },
        ])
      if (node.type === 'link')
        return inline(
          node.children,
          isSafePageLink(node.url)
            ? [
                ...marks,
                {
                  type: 'link',
                  attrs: { href: node.url, title: node.title ?? null },
                },
              ]
            : marks,
        )
      if (node.type === 'linkReference') {
        const definition = definitions.get(node.identifier.toLowerCase())
        return inline(
          node.children,
          definition && isSafePageLink(definition.url)
            ? [
                ...marks,
                {
                  type: 'link',
                  attrs: {
                    href: definition.url,
                    title: definition.title ?? null,
                  },
                },
              ]
            : marks,
        )
      }
      if (node.type === 'image')
        return isSafePageMediaSource(node.url)
          ? [
              {
                type: 'image',
                attrs: {
                  src: node.url,
                  alt: node.alt ?? '',
                  title: node.title ?? null,
                },
              },
            ]
          : text(node.alt || node.url, marks)
      if (node.type === 'imageReference') {
        const definition = definitions.get(node.identifier.toLowerCase())
        return definition && isSafePageMediaSource(definition.url)
          ? [
              {
                type: 'image',
                attrs: {
                  src: definition.url,
                  alt: node.alt ?? '',
                  title: definition.title ?? null,
                },
              },
            ]
          : text(literal(node), marks)
      }
      if (node.type === 'html')
        return [{ type: 'html', attrs: { value: node.value } }]
      if (node.type === 'footnoteReference')
        return [
          {
            type: 'footnote_reference',
            attrs: { label: node.label ?? node.identifier },
          },
        ]
      return text(literal(node), marks)
    })
  }
  function block(
    type: PageNode['type'],
    content: PageNode[] = [],
    attrs: PageNode['attrs'] = {},
  ): PageNode {
    return {
      type,
      attrs: { ...attrs, blockId: crypto.randomUUID() },
      ...(content.length ? { content } : {}),
    }
  }
  function convert(nodes: readonly RootContent[]): PageNode[] {
    return nodes.flatMap((node): PageNode[] => {
      if (node.type === 'definition') return []
      if (node.type === 'footnoteDefinition') {
        const children = convert(node.children)
        return [
          block(
            'footnote_definition',
            children.length ? children : [block('paragraph')],
            {
              label: node.label ?? node.identifier,
            },
          ),
        ]
      }
      if (node.type === 'paragraph')
        return [block('paragraph', inline(node.children))]
      if (node.type === 'heading')
        return [
          block('heading', inline(node.children), {
            level: node.depth,
            id: '',
          }),
        ]
      if (node.type === 'blockquote') {
        const children = convert(node.children)
        return [
          block(
            'blockquote',
            children.length ? children : [block('paragraph')],
          ),
        ]
      }
      if (node.type === 'thematicBreak') return [block('hr')]
      if (node.type === 'code')
        return [
          block('code_block', text(node.value), { language: node.lang ?? '' }),
        ]
      if (node.type === 'list')
        return [
          block(
            node.ordered ? 'ordered_list' : 'bullet_list',
            node.children.map((item, index) => {
              const children = convert(item.children)
              if (children[0]?.type !== 'paragraph')
                children.unshift(block('paragraph'))
              return block('list_item', children, {
                listType: node.ordered ? 'ordered' : 'bullet',
                label: node.ordered ? `${(node.start ?? 1) + index}.` : '•',
                spread: item.spread ?? false,
                checked: item.checked ?? null,
              })
            }),
            {
              spread: node.spread ?? false,
              ...(node.ordered ? { order: node.start ?? 1 } : {}),
            },
          ),
        ]
      if (node.type === 'table') {
        const rows = node.children.map((row, index) =>
          block(
            index === 0 ? 'table_header_row' : 'table_row',
            row.children.map((cell, column) =>
              block(
                index === 0 ? 'table_header' : 'table_cell',
                [block('paragraph', inline(cell.children))],
                {
                  alignment: node.align?.[column] ?? 'left',
                  colspan: 1,
                  rowspan: 1,
                  colwidth: null,
                },
              ),
            ),
          ),
        )
        if (rows.length === 1)
          rows.push(
            block(
              'table_row',
              node.children[0]!.children.map(() =>
                block('table_cell', [block('paragraph')], {
                  alignment: 'left',
                  colspan: 1,
                  rowspan: 1,
                  colwidth: null,
                }),
              ),
            ),
          )
        return [block('table', rows)]
      }
      if (node.type === 'html')
        return [
          block('paragraph', [{ type: 'html', attrs: { value: node.value } }]),
        ]
      // 上游编辑器未支持的 Markdown 结构保留原始文本，不静默删去历史内容。
      return [
        block('code_block', text(literal(node)), { language: 'markdown' }),
      ]
    })
  }
  const content = convert(root.children)
  return content.length
    ? pageContentSchema.parse({
        schemaVersion: 1,
        document: { type: 'doc', content },
      })
    : emptyPage()
}

export function pageToMarkdown(page: PageContent): string {
  function inline(nodes: readonly PageNode[]): PhrasingContent[] {
    return nodes.flatMap((node): PhrasingContent[] => {
      if (node.type === 'footnote_reference')
        return [
          {
            type: 'footnoteReference',
            identifier: String(node.attrs?.label ?? ''),
            label: String(node.attrs?.label ?? ''),
          },
        ]
      if (node.type === 'hardbreak') return [{ type: 'break' }]
      if (node.type === 'image')
        return [
          {
            type: 'image',
            url: String(node.attrs?.src ?? ''),
            alt: String(node.attrs?.alt ?? ''),
            title: node.attrs?.title ? String(node.attrs.title) : null,
          },
        ]
      if (node.type === 'html')
        return [{ type: 'html', value: String(node.attrs?.value ?? '') }]
      if (node.type === 'math_inline')
        return [{ type: 'text', value: `$${String(node.attrs?.value ?? '')}$` }]
      if (node.type === 'mention')
        return [{ type: 'text', value: `@${String(node.attrs?.name ?? '')}` }]
      if (node.type !== 'text') throw new Error('页面包含无法导出的行内结构。')
      let value: PhrasingContent = node.marks?.some(
        (mark) => mark.type === 'inlineCode',
      )
        ? { type: 'inlineCode', value: node.text ?? '' }
        : { type: 'text', value: node.text ?? '' }
      for (const mark of node.marks ?? []) {
        if (mark.type === 'strong' || mark.type === 'emphasis')
          value = { type: mark.type, children: [value] }
        else if (mark.type === 'strike_through')
          value = { type: 'delete', children: [value] }
        else if (mark.type === 'link')
          value = {
            type: 'link',
            url: String(mark.attrs?.href ?? ''),
            title: mark.attrs?.title ?? null,
            children: [value],
          }
      }
      return [value]
    })
  }
  function flatten(nodes: readonly PageNode[]): PageNode[] {
    return nodes.flatMap((node) =>
      node.type === 'columns'
        ? flatten(
            (node.content ?? []).flatMap((column) => column.content ?? []),
          )
        : [node],
    )
  }
  function blocks(
    nodes: readonly PageNode[],
  ): Array<BlockContent | import('mdast').DefinitionContent> {
    return flatten(nodes).map(
      (node): BlockContent | import('mdast').DefinitionContent => {
        const children = node.content ?? []
        if (node.type === 'footnote_definition')
          return {
            type: 'footnoteDefinition',
            identifier: String(node.attrs?.label ?? ''),
            label: String(node.attrs?.label ?? ''),
            children: blocks(children),
          }
        if (node.type === 'paragraph')
          return { type: 'paragraph', children: inline(children) }
        if (node.type === 'heading')
          return {
            type: 'heading',
            depth: Number(node.attrs?.level) as 1 | 2 | 3 | 4 | 5 | 6,
            children: inline(children),
          }
        if (node.type === 'blockquote' || node.type === 'callout')
          return { type: 'blockquote', children: blocks(children) }
        if (node.type === 'hr') return { type: 'thematicBreak' }
        if (node.type === 'image-block')
          return {
            type: 'paragraph',
            children: [
              {
                type: 'image',
                url: String(node.attrs?.src ?? ''),
                alt: String(node.attrs?.caption ?? ''),
                title: null,
              },
            ],
          }
        if (node.type === 'video-block' || node.type === 'file-block')
          return {
            type: 'paragraph',
            children: [
              {
                type: 'text',
                value:
                  node.type === 'video-block'
                    ? String(node.attrs?.caption ?? '视频')
                    : String(node.attrs?.name ?? '附件'),
              },
            ],
          }
        if (node.type === 'code_block')
          return {
            type: 'code',
            lang: String(node.attrs?.language ?? '') || null,
            value: children.map((child) => child.text ?? '').join(''),
          }
        if (node.type === 'bullet_list' || node.type === 'ordered_list')
          return {
            type: 'list',
            ordered: node.type === 'ordered_list',
            start: Number(node.attrs?.order ?? 1),
            spread: !!node.attrs?.spread,
            children: children.map((item) => ({
              type: 'listItem',
              checked:
                typeof item.attrs?.checked === 'boolean'
                  ? item.attrs.checked
                  : null,
              spread: !!item.attrs?.spread,
              children: blocks(item.content ?? []),
            })),
          }
        if (node.type === 'table')
          return {
            type: 'table',
            align: children[0]?.content?.map(
              (cell) =>
                (cell.attrs?.alignment ?? null) as
                  | 'left'
                  | 'right'
                  | 'center'
                  | null,
            ),
            children: children.map((row) => ({
              type: 'tableRow',
              children: (row.content ?? []).map((cell) => ({
                type: 'tableCell',
                children: inline(cell.content?.[0]?.content ?? []),
              })),
            })),
          }
        throw new Error('页面包含无法导出的内容块。')
      },
    )
  }
  const root: Root = {
    type: 'root',
    children: blocks(page.document.content ?? []),
  }
  return toMarkdown(root, {
    extensions: [gfmToMarkdown()],
    bullet: '-',
    fences: true,
  })
}
