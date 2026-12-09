import { $nodeSchema } from '@milkdown/kit/utils'

export const calloutSchema = $nodeSchema('callout', () => ({
  content: 'block+',
  group: 'block',
  defining: true,
  attrs: {
    blockId: { default: null, validate: 'string|null' },
    tone: { default: 'info', validate: 'string' },
  },
  parseDOM: [
    {
      tag: 'div[data-callout]',
      getAttrs: (dom) => {
        const raw = (dom as HTMLElement).getAttribute('data-callout')
        return {
          tone:
            raw === 'neutral' || raw === 'info' || raw === 'warning'
              ? raw
              : 'info',
        }
      },
    },
  ],
  toDOM: (node) => [
    'div',
    {
      'data-callout': String(node.attrs.tone ?? 'info'),
      class: 'knowledge-callout',
    },
    0,
  ],
  parseMarkdown: {
    match: () => false,
    runner: () => undefined,
  },
  toMarkdown: {
    match: (node) => node.type.name === 'callout',
    runner: (state, node) => {
      state.openNode('blockquote').next(node.content).closeNode()
    },
  },
}))
