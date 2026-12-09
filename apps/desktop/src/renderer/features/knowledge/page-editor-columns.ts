import type { Ctx } from '@milkdown/kit/ctx'
import { paragraphSchema } from '@milkdown/kit/preset/commonmark'
import { $nodeSchema } from '@milkdown/kit/utils'

export const columnSchema = $nodeSchema('column', () => ({
  content: 'block+',
  group: 'column',
  defining: true,
  attrs: {
    blockId: { default: null, validate: 'string|null' },
  },
  parseDOM: [{ tag: 'div[data-column]' }],
  toDOM: () => ['div', { 'data-column': '', class: 'knowledge-column' }, 0],
  parseMarkdown: { match: () => false, runner: () => undefined },
  toMarkdown: {
    match: (node) => node.type.name === 'column',
    runner: (state, node) => {
      state.next(node.content)
    },
  },
}))

export const columnsSchema = $nodeSchema('columns', () => ({
  content: 'column{2,3}',
  group: 'block',
  defining: true,
  attrs: {
    blockId: { default: null, validate: 'string|null' },
    count: { default: 2, validate: 'number' },
  },
  parseDOM: [
    {
      tag: 'div[data-columns]',
      getAttrs: (dom) => ({
        count: Number((dom as HTMLElement).dataset.count) === 3 ? 3 : 2,
      }),
    },
  ],
  toDOM: (node) => [
    'div',
    {
      'data-columns': '',
      'data-count': String(node.attrs.count),
      class: 'knowledge-columns',
    },
    0,
  ],
  parseMarkdown: { match: () => false, runner: () => undefined },
  toMarkdown: {
    match: (node) => node.type.name === 'columns',
    runner: (state, node) => {
      state.next(node.content)
    },
  },
}))

export function createColumnsNode(ctx: Ctx, count: 2 | 3) {
  const columns = columnsSchema.type(ctx)
  const column = columnSchema.type(ctx)
  const paragraph = paragraphSchema.type(ctx)
  return columns.create(
    { count },
    Array.from({ length: count }, () => {
      const empty = paragraph.createAndFill()
      if (!empty) throw new Error('无法创建分栏段落。')
      return column.create(null, [empty])
    }),
  )
}
