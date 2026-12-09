import { InitReady, nodesCtx, schemaTimerCtx } from '@milkdown/kit/core'
import { createTimer } from '@milkdown/kit/ctx'
import type { Ctx, MilkdownPlugin } from '@milkdown/kit/ctx'
import type { Node } from '@milkdown/kit/prose/model'
import type { EditorState, Transaction } from '@milkdown/kit/prose/state'
import { Mapping } from '@milkdown/kit/prose/transform'
import {
  headingIdGenerator,
  paragraphSchema,
  headingSchema,
  blockquoteSchema,
  bulletListSchema,
  orderedListSchema,
  codeBlockSchema,
  hrSchema,
} from '@milkdown/kit/preset/commonmark'
import {
  extendListItemSchemaForTask as listItemSchema,
  tableSchema,
  tableHeaderRowSchema,
  tableRowSchema,
  tableHeaderSchema,
  tableCellSchema,
  footnoteDefinitionSchema,
} from '@milkdown/kit/preset/gfm'
import { imageBlockSchema } from '@milkdown/kit/component/image-block'
import {
  pageBlockTypes,
  pageContentSchema,
} from '@velin/contracts/page-content'
import type { PageContent, PageNode } from '@velin/contracts/page-content'

const blockTypes = new Set<string>(pageBlockTypes)
const pageBlockIdReady = createTimer('PageBlockIdReady')

// 在所有节点扩展（如 Crepe Latex 覆盖 code_block、GFM 覆盖 list_item）注册完成后统一补齐 blockId，
// 避免上游 extendSchema 生成新节点键导致块标识丢失、文档无法通过结构校验。
export const pageBlockIdPlugin: MilkdownPlugin = (ctx) => {
  ctx.record(pageBlockIdReady)
  ctx.update(schemaTimerCtx, (timers) => timers.concat(pageBlockIdReady))
  return async () => {
    await ctx.wait(InitReady)
    ctx.update(nodesCtx, (nodes) =>
      nodes.map(([id, spec]) =>
        blockTypes.has(id)
          ? [
              id,
              {
                ...spec,
                attrs: {
                  ...spec.attrs,
                  blockId: { default: null, validate: 'string|null' },
                },
              },
            ]
          : [id, spec],
      ),
    )
    ctx.done(pageBlockIdReady)
    return () => {
      ctx.clearTimer(pageBlockIdReady)
    }
  }
}

export function configurePageNodes(
  ctx: Ctx,
  options: { imageBlock?: boolean } = {},
) {
  ctx.set(
    headingIdGenerator.key,
    (node) => `block-${String(node.attrs.blockId ?? '')}`,
  )
  for (const schema of [
    paragraphSchema,
    headingSchema,
    blockquoteSchema,
    bulletListSchema,
    orderedListSchema,
    listItemSchema,
    codeBlockSchema,
    hrSchema,
    tableSchema,
    tableHeaderRowSchema,
    tableRowSchema,
    tableHeaderSchema,
    tableCellSchema,
    footnoteDefinitionSchema,
    ...(options.imageBlock ? [imageBlockSchema] : []),
  ]) {
    ctx.update(schema.key, (previous) => (context) => {
      const spec = previous(context)
      return {
        ...spec,
        attrs: {
          ...spec.attrs,
          blockId: { default: null, validate: 'string|null' },
        },
      }
    })
  }
}
// 补充结构标识并规整外部粘贴带入的异常属性（如表格 justify/start 对齐、start="0" 有序列表）；
// 拆分与复制保留原块标识，移动不改变标识，追加事务跟随原编辑撤销。
export function repairPageBlockIds(
  state: EditorState,
  previous?: EditorState,
  transactions: readonly Transaction[] = [],
) {
  const positions = new Map<string, Array<{ node: Node; position: number }>>()
  const missing = new Set<number>()
  const updates = new Map<
    number,
    { node: Node; attrs: Record<string, unknown> }
  >()
  state.doc.descendants((node, position) => {
    if (!blockTypes.has(node.type.name)) return
    const id: unknown = node.attrs.blockId
    if (typeof id !== 'string' || !id) missing.add(position)
    else {
      const rows = positions.get(id) ?? []
      rows.push({ node, position })
      positions.set(id, rows)
    }
    let nextAttrs: Record<string, unknown> | null = null
    if (
      (node.type.name === 'table_cell' || node.type.name === 'table_header') &&
      node.attrs.alignment != null &&
      !['left', 'center', 'right'].includes(String(node.attrs.alignment))
    ) {
      nextAttrs = { ...node.attrs, alignment: 'left' }
    } else if (node.type.name === 'ordered_list') {
      const order = node.attrs.order
      if (
        typeof order === 'number' &&
        (!Number.isInteger(order) || order < 1 || order > 1_000_000_000)
      ) {
        nextAttrs = {
          ...node.attrs,
          order: Math.min(1_000_000_000, Math.max(1, Math.trunc(order) || 1)),
        }
      }
    }
    if (nextAttrs) updates.set(position, { node, attrs: nextAttrs })
  })
  const mapping = new Mapping()
  for (const transaction of transactions)
    mapping.appendMapping(transaction.mapping)
  const originals = new Map<string, number>()
  previous?.doc.descendants((node, position) => {
    if (typeof node.attrs.blockId === 'string')
      originals.set(node.attrs.blockId, mapping.map(position))
  })
  for (const [id, rows] of positions) {
    if (rows.length < 2) continue
    const position = originals.get(id)
    const keeper =
      position === undefined
        ? rows[0]
        : rows.reduce((best, row) =>
            Math.abs(row.position - position) <
            Math.abs(best.position - position)
              ? row
              : best,
          )
    for (const row of rows) if (row !== keeper) missing.add(row.position)
  }
  for (const position of missing) {
    const existing = updates.get(position)
    const node = existing?.node ?? state.doc.nodeAt(position)
    if (!node) continue
    updates.set(position, {
      node,
      attrs: {
        ...(existing?.attrs ?? node.attrs),
        blockId: crypto.randomUUID(),
      },
    })
  }
  if (!updates.size) return null
  const transaction = state.tr
  for (const [position, { node, attrs }] of updates)
    transaction.setNodeMarkup(position, undefined, attrs, node.marks)
  return transaction
}
export function pageSnapshot(document: Node): PageContent {
  return { schemaVersion: 1, document: document.toJSON() as PageNode }
}
export function validatePageSnapshot(document: Node): PageContent {
  return pageContentSchema.parse(pageSnapshot(document))
}
