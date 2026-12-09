import { Crepe } from '@milkdown/crepe'
import { Plugin } from '@milkdown/kit/prose/state'
import { undo } from '@milkdown/kit/prose/history'
import { editorViewCtx, prosePluginsCtx } from '@milkdown/kit/core'
import { pageFromMarkdown } from '@velin/contracts/page-markdown'
import {
  configurePageNodes,
  pageBlockIdPlugin,
  repairPageBlockIds,
  pageSnapshot,
  validatePageSnapshot,
} from '../../../src/renderer/features/knowledge/page-editor-model'

declare global {
  interface Window {
    pageModelVerification?: {
      success: boolean
      message?: string
      snapshot?: unknown
    }
  }
}
export async function verifyPageModel() {
  const root = document.createElement('div')
  root.style.display = 'none'
  document.body.append(root)
  const initial = pageFromMarkdown(
    '## 标题\n\n- [x] 事项\n\n|事项|状态|\n|---|---|\n|检查|完成|\n\n脚注[^n]\n\n[^n]: 注释正文\n\n```typescript\nconst count = 1\n```',
  )
  const editor = new Crepe({
    root,
    defaultValue: { type: 'json', value: initial.document },
    features: {
      [Crepe.Feature.ImageBlock]: false,
      [Crepe.Feature.Toolbar]: false,
      [Crepe.Feature.LinkTooltip]: false,
      [Crepe.Feature.TopBar]: false,
      [Crepe.Feature.AI]: false,
      [Crepe.Feature.CodeMirror]: true,
      [Crepe.Feature.Latex]: true,
    },
  })
  editor.editor
    .use(pageBlockIdPlugin)
    .config(configurePageNodes)
    .config((ctx) =>
      ctx.update(prosePluginsCtx, (plugins) => [
        ...plugins,
        new Plugin({
          appendTransaction: (transactions, previous, state) =>
            transactions.some((tr) => tr.docChanged)
              ? repairPageBlockIds(state, previous, transactions)
              : null,
        }),
      ]),
    )
  try {
    await editor.create()
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx)
      const identifiers = repairPageBlockIds(view.state)
      if (identifiers) view.dispatch(identifiers.setMeta('addToHistory', false))
      window.pageModelVerification = {
        success: false,
        snapshot: pageSnapshot(view.state.doc),
      }
      view.state.doc.check()
      const snapshot = validatePageSnapshot(view.state.doc)
      const originalIds = new Set<string>()
      const collectIds = (node: typeof snapshot.document) => {
        if (typeof node.attrs?.blockId === 'string')
          originalIds.add(node.attrs.blockId)
        for (const child of node.content ?? []) collectIds(child)
      }
      collectIds(initial.document)
      const loadedIds = new Set<string>()
      view.state.doc.descendants((node) => {
        if (node.attrs.blockId) loadedIds.add(String(node.attrs.blockId))
      })
      if ([...originalIds].some((id) => !loadedIds.has(id)))
        throw new Error(
          'Opening JSON must retain every original block identity.',
        )
      const firstId = view.state.doc.firstChild!.attrs.blockId as string
      view.dispatch(view.state.tr.insertText('编辑', 1))
      if (view.state.doc.firstChild!.attrs.blockId !== firstId)
        throw new Error('Text edits must preserve block identity.')
      const copied = view.state.doc.firstChild!
      view.dispatch(view.state.tr.insert(0, copied))
      validatePageSnapshot(view.state.doc)
      if (
        view.state.doc.child(1).attrs.blockId !== firstId ||
        view.state.doc.firstChild!.attrs.blockId === firstId
      )
        throw new Error(
          'Pasting before the original must assign a new identity to the copy.',
        )
      if (!undo(view.state, view.dispatch))
        throw new Error('Copy must be undoable.')
      if (view.state.doc.firstChild!.attrs.blockId !== firstId)
        throw new Error('Undo must restore original identity.')
      view.dispatch(view.state.tr.split(2))
      validatePageSnapshot(view.state.doc)
      if (
        view.state.doc.firstChild!.attrs.blockId !== firstId ||
        view.state.doc.child(1).attrs.blockId === firstId
      )
        throw new Error(
          'Splitting must retain the original and identify the new block.',
        )
      window.pageModelVerification = { success: true }
    })
  } catch (error) {
    window.pageModelVerification = {
      ...window.pageModelVerification,
      success: false,
      message: error instanceof Error ? error.message : String(error),
    }
  } finally {
    await editor.destroy()
    root.remove()
  }
}
