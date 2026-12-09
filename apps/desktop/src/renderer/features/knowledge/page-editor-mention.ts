import { $nodeSchema } from '@milkdown/kit/utils'

export const mentionSchema = $nodeSchema('mention', () => ({
  group: 'inline',
  inline: true,
  atom: true,
  draggable: false,
  attrs: {
    userId: { default: '', validate: 'string' },
    name: { default: '', validate: 'string' },
  },
  parseDOM: [
    {
      tag: 'span[data-type="mention"]',
      getAttrs: (dom) => ({
        userId: (dom as HTMLElement).dataset.userId ?? '',
        name: (dom as HTMLElement).dataset.name ?? '',
      }),
    },
  ],
  toDOM: (node) => [
    'span',
    {
      'data-type': 'mention',
      'data-user-id': String(node.attrs.userId),
      'data-name': String(node.attrs.name),
      class: 'knowledge-mention',
      'aria-label': `提及 ${String(node.attrs.name)}`,
    },
    `@${String(node.attrs.name)}`,
  ],
  parseMarkdown: { match: () => false, runner: () => undefined },
  toMarkdown: {
    match: (node) => node.type.name === 'mention',
    runner: (state, node) => {
      state.addNode('text', undefined, `@${String(node.attrs.name)}`)
    },
  },
}))
