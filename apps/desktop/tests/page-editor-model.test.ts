import test from 'node:test'
import assert from 'node:assert/strict'
import { Clock, Container, Ctx } from '@milkdown/kit/ctx'
import { InitReady, nodesCtx, schemaTimerCtx } from '@milkdown/kit/core'
import {
  codeBlockSchema,
  paragraphSchema,
} from '@milkdown/kit/preset/commonmark'
import { Schema } from '@milkdown/kit/prose/model'
import { EditorState } from '@milkdown/kit/prose/state'
import {
  pageBlockIdPlugin,
  repairPageBlockIds,
  validatePageSnapshot,
} from '../src/renderer/features/knowledge/page-editor-model.ts'

test('pageBlockIdPlugin preserves blockId on code_block even after extendSchema override', async () => {
  const target = new EventTarget()
  const original = {
    addEventListener: globalThis.addEventListener,
    removeEventListener: globalThis.removeEventListener,
    dispatchEvent: globalThis.dispatchEvent,
  }
  Object.assign(globalThis, {
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
  })
  try {
    // 复现 Crepe.Feature.Latex 使用 codeBlockSchema.extendSchema 覆盖 code_block 的场景。
    const extendedCodeBlock = codeBlockSchema.extendSchema((prev) => (ctx) => ({
      ...prev(ctx),
    }))
    const ctx = new Ctx(new Container(), new Clock())
    ctx
      .inject(nodesCtx, [])
      .inject(schemaTimerCtx, [InitReady])
      .record(InitReady)
    const plugins = [
      ...codeBlockSchema,
      ...paragraphSchema,
      ...extendedCodeBlock,
      pageBlockIdPlugin,
    ]
    const runners = plugins.map((plugin) => plugin(ctx))
    const pending = runners.map((runner) => runner())
    ctx.done(InitReady)
    await Promise.all(pending)

    const nodes = Object.fromEntries(ctx.get(nodesCtx))
    assert.ok(nodes.code_block?.attrs && 'blockId' in nodes.code_block.attrs)
    assert.ok(nodes.paragraph?.attrs && 'blockId' in nodes.paragraph.attrs)

    const schema = new Schema({
      nodes: {
        doc: { content: 'block+' },
        text: { group: 'inline' },
        paragraph: nodes.paragraph,
        code_block: nodes.code_block,
      },
    })
    const doc = schema.node('doc', null, [
      schema.node('code_block', { language: '' }),
      schema.node('code_block', { language: 'LaTeX' }),
    ])
    const initialState = EditorState.create({ schema, doc })
    const repair = repairPageBlockIds(initialState)
    assert.ok(repair)
    const repaired = initialState.apply(repair)
    const snapshot = validatePageSnapshot(repaired.doc)
    assert.equal(snapshot.document.content?.length, 2)
    assert.equal(
      typeof snapshot.document.content?.[0]?.attrs?.blockId,
      'string',
    )
    assert.equal(snapshot.document.content?.[1]?.attrs?.language, 'LaTeX')
  } finally {
    Object.assign(globalThis, original)
  }
})

test('repairPageBlockIds normalizes invalid pasted table alignment and ordered_list start', () => {
  const schema = new Schema({
    nodes: {
      doc: { content: 'block+' },
      text: { group: 'inline' },
      paragraph: {
        group: 'block',
        content: 'inline*',
        attrs: { blockId: { default: null } },
      },
      ordered_list: {
        group: 'block',
        content: 'list_item+',
        attrs: {
          blockId: { default: null },
          order: { default: 1 },
          spread: { default: false },
        },
      },
      list_item: {
        content: 'paragraph block*',
        attrs: { blockId: { default: null } },
      },
      table: {
        group: 'block',
        content: 'table_header_row table_row+',
        attrs: { blockId: { default: null } },
      },
      table_header_row: {
        content: 'table_header+',
        attrs: { blockId: { default: null } },
      },
      table_row: {
        content: 'table_cell+',
        attrs: { blockId: { default: null } },
      },
      table_header: {
        content: 'paragraph',
        attrs: { blockId: { default: null }, alignment: { default: 'left' } },
      },
      table_cell: {
        content: 'paragraph',
        attrs: { blockId: { default: null }, alignment: { default: 'left' } },
      },
    },
  })
  const doc = schema.node('doc', null, [
    schema.node('ordered_list', { order: 0 }, [
      schema.node('list_item', null, [
        schema.node('paragraph', null, [schema.text('首项')]),
      ]),
    ]),
    schema.node('table', null, [
      schema.node('table_header_row', null, [
        schema.node('table_header', { alignment: 'justify' }, [
          schema.node('paragraph', null, [schema.text('列')]),
        ]),
      ]),
      schema.node('table_row', null, [
        schema.node('table_cell', { alignment: 'start' }, [
          schema.node('paragraph', null, [schema.text('值')]),
        ]),
      ]),
    ]),
  ])
  const initialState = EditorState.create({ schema, doc })
  const repair = repairPageBlockIds(initialState)
  assert.ok(repair)
  const repaired = initialState.apply(repair)
  const snapshot = validatePageSnapshot(repaired.doc)
  assert.equal(snapshot.document.content?.[0]?.attrs?.order, 1)
  assert.equal(
    snapshot.document.content?.[1]?.content?.[0]?.content?.[0]?.attrs
      ?.alignment,
    'left',
  )
  assert.equal(
    snapshot.document.content?.[1]?.content?.[1]?.content?.[0]?.attrs
      ?.alignment,
    'left',
  )
})
