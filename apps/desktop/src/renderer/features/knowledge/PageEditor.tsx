import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Crepe } from '@milkdown/crepe'
import { setCodeMirrorTheme } from '@milkdown/crepe/feature/code-mirror'
import {
  commandsCtx,
  editorViewOptionsCtx,
  editorViewCtx,
  prosePluginsCtx,
} from '@milkdown/kit/core'
import {
  BulletListIcon,
  CalloutBlockIcon,
  CodeBlockIcon,
  ColumnsBlockIcon,
  CopyIcon,
  DeleteIcon,
  DividerIcon,
  FileBlockIcon,
  FormulaBlockIcon,
  Heading1Icon,
  Heading2Icon,
  Heading3Icon,
  Heading4Icon,
  Heading5Icon,
  Heading6Icon,
  ImageBlockIcon,
  MentionIcon,
  OrderedListIcon,
  PageBlockIcon,
  QuoteBlockIcon,
  TableBlockIcon,
  TaskListIcon,
  TextBlockIcon,
  VideoBlockIcon,
} from '@velin/ui/icons/index.ts'
import type { WorkspacePerson } from '@velin/contracts/knowledge-workspace'
import { attachmentExtensions } from '@velin/contracts/attachments'
import 'katex/dist/katex.min.css'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { ContextMenu } from '../../components/ContextMenu'
import type { ContextAction, ContextAnchor } from '../../components/ContextMenu'
import { installEditorAccessibility } from './editor-accessibility'
import { Plugin } from '@milkdown/kit/prose/state'
import { errorMessage } from '@velin/contracts/error-copy'
import {
  addBlockTypeCommand,
  imageSchema,
  linkSchema,
} from '@milkdown/kit/preset/commonmark'
import '@milkdown/crepe/theme/common/style.css'
import type { Ctx } from '@milkdown/kit/ctx'
import type { Node as ProseNode } from '@milkdown/kit/prose/model'
import type { EditorView } from '@milkdown/kit/prose/view'
import { calloutSchema } from './page-editor-callout'
import { createPageAssetResolver, uploadPageAsset } from './page-editor-assets'
import {
  columnSchema,
  columnsSchema,
  createColumnsNode,
} from './page-editor-columns'
import {
  createPageMediaViews,
  fileBlockSchema,
  videoBlockSchema,
} from './page-editor-media'
import { mentionSchema } from './page-editor-mention'
import type { PageContent } from '@velin/contracts/page-content'
import {
  configurePageNodes,
  pageBlockIdPlugin,
  repairPageBlockIds,
  pageSnapshot,
  validatePageSnapshot,
} from './page-editor-model'
import { createBlockHandle } from './block-handle'
import { installBlockDragPreview } from './block-drag-preview'

export function PageEditor({
  accountId,
  baseId,
  documentId,
  initialValue,
  readOnly,
  onChange,
  onSave,
  onCompositionChange,
  onReady,
  onError,
  onCreateChild,
}: {
  accountId: string
  baseId: string
  documentId: string
  initialValue: PageContent
  readOnly: boolean
  onChange: (value: PageContent) => void
  onSave: (content: PageContent) => void
  onCompositionChange: (composing: boolean) => void
  onReady?: (value: PageContent) => void
  onError?: () => void
  onCreateChild: (content: PageContent) => Promise<void>
}) {
  const host = useRef<HTMLDivElement>(null),
    instance = useRef<Crepe | null>(null),
    context = useRef<Ctx | null>(null)
  const callbacks = useRef({
    onChange,
    onSave,
    onReady,
    onError,
    onCreateChild,
  })
  const [error, setError] = useState(false)
  const [assetError, setAssetError] = useState<string | null>(null)
  const [blockMenu, setBlockMenu] = useState<{
    anchor: ContextAnchor
    actions: ContextAction[]
  } | null>(null)
  const [mentionMenu, setMentionMenu] = useState<{
    anchor: ContextAnchor
    actions: ContextAction[]
  } | null>(null)
  const people = useRef<WorkspacePerson[]>([])
  if (readOnly && blockMenu) setBlockMenu(null)
  if (readOnly && mentionMenu) setMentionMenu(null)
  useLayoutEffect(() => {
    callbacks.current = { onChange, onSave, onReady, onError, onCreateChild }
  }, [onChange, onSave, onReady, onError, onCreateChild])
  useLayoutEffect(() => {
    instance.current?.setReadonly(readOnly)
  }, [readOnly])
  useEffect(() => {
    if (!host.current) return
    const root = document.createElement('div')
    root.className = 'knowledge-document-canvas'
    host.current.append(root)
    let disposed = false,
      ready = false
    const blockHandle = createBlockHandle(root)
    const assets = createPageAssetResolver(accountId, (cause) =>
      setAssetError(errorMessage(cause, '部分页面附件未能加载。')),
    )
    const uploadImage = async (file: File) => {
      try {
        const asset = await uploadPageAsset(accountId, {
          baseId,
          documentId,
          kind: 'image',
          file,
        })
        if (!disposed) setAssetError(null)
        return asset.src
      } catch (cause) {
        if (!disposed)
          setAssetError(errorMessage(cause, '图片上传失败，请稍后重试。'))
        throw cause
      }
    }
    const uploadMedia = async (kind: 'video' | 'file', file: File) => {
      try {
        const asset = await uploadPageAsset(accountId, {
          baseId,
          documentId,
          kind,
          file,
        })
        if (!disposed) setAssetError(null)
        return asset
      } catch (cause) {
        if (!disposed)
          setAssetError(
            errorMessage(
              cause,
              kind === 'video'
                ? '视频上传失败，请稍后重试。'
                : '附件上传失败，请稍后重试。',
            ),
          )
        throw cause
      }
    }
    const mediaViews = createPageMediaViews({
      resolve: (src) => assets.resolve(src),
      saveFile: (assetId, name) =>
        window.velin.knowledge.saveAsset(accountId, assetId, name),
      onError: (cause) =>
        setAssetError(errorMessage(cause, '页面附件操作失败，请重试。')),
    })
    function insertBlock(view: EditorView, node: ProseNode) {
      const selection = view.state.selection.$from
      const transaction =
        selection.depth >= 1 &&
        view.state.doc.nodeAt(selection.before(1))?.type.name === 'paragraph' &&
        view.state.doc.nodeAt(selection.before(1))?.content.size === 0
          ? view.state.tr.replaceWith(
              selection.before(1),
              selection.after(1),
              node,
            )
          : view.state.tr.insert(
              selection.depth >= 1 ? selection.after(1) : selection.pos,
              node,
            )
      view.dispatch(transaction.scrollIntoView())
      view.focus()
    }
    async function openMentionMenu() {
      if (!people.current.length) {
        const result = await window.velin.knowledge
          .execute(accountId, { action: 'listPeople' })
          .catch(() => null)
        if (!result || result.action !== 'listPeople') {
          setAssetError('读取组织成员失败，请稍后重试。')
          return
        }
        people.current = result.people
      }
      if (disposed) return
      const available = people.current.slice(0, 200)
      if (!available.length) {
        setAssetError('暂无可提及的组织成员。')
        return
      }
      const view = editor.editor.action((current) => current.get(editorViewCtx))
      const position = view.state.selection.from
      const coordinates = view.coordsAtPos(position)
      setMentionMenu({
        anchor: {
          kind: 'pointer',
          x: coordinates.left,
          y: coordinates.bottom,
          trigger: view.dom,
        },
        actions: available.map((person) => ({
          id: person.userId,
          label: person.name,
          run: () => {
            editor.editor.action((current) => {
              const currentView = current.get(editorViewCtx)
              const node = mentionSchema.type(current).create({
                userId: person.userId,
                name: person.name,
              })
              currentView.dispatch(
                currentView.state.tr
                  .replaceSelectionWith(node)
                  .scrollIntoView(),
              )
              currentView.focus()
            })
          },
        })),
      })
    }
    function chooseAsset(kind: 'video' | 'file') {
      const input = document.createElement('input')
      input.type = 'file'
      input.style.display = 'none'
      input.accept =
        kind === 'video'
          ? 'video/mp4,video/webm'
          : attachmentExtensions.map((extension) => `.${extension}`).join(',')
      input.addEventListener('cancel', () => input.remove())
      input.addEventListener('change', () => {
        const file = input.files?.[0]
        input.remove()
        if (!file) return
        void uploadMedia(kind, file)
          .then((asset) => {
            if (disposed) return
            editor.editor.action((current) => {
              const view = current.get(editorViewCtx)
              const node =
                kind === 'video'
                  ? videoBlockSchema.type(current).create({
                      src: asset.src,
                      caption: '',
                    })
                  : fileBlockSchema.type(current).create({
                      src: asset.src,
                      name: asset.name,
                      mimeType: asset.mimeType,
                      sizeBytes: asset.sizeBytes,
                    })
              insertBlock(view, node)
            })
          })
          .catch(() => {})
      })
      document.body.append(input)
      input.click()
    }
    const editor = new Crepe({
      root,
      defaultValue: { type: 'json', value: initialValue.document },
      features: {
        [Crepe.Feature.Toolbar]: true,
        [Crepe.Feature.LinkTooltip]: false,
        [Crepe.Feature.ImageBlock]: true,
        [Crepe.Feature.TopBar]: false,
        [Crepe.Feature.AI]: false,
        [Crepe.Feature.CodeMirror]: true,
        [Crepe.Feature.Latex]: true,
      },
      featureConfigs: {
        [Crepe.Feature.Toolbar]: {
          boldLabel: '加粗',
          italicLabel: '斜体',
          strikethroughLabel: '删除线',
          codeLabel: '行内代码',
          buildToolbar: (builder) => {
            const group = builder.getGroup('function').group
            group.items = group.items.filter((item) => item.key !== 'link')
          },
        },
        [Crepe.Feature.Placeholder]: {
          text: '输入 / 插入内容，或直接开始书写…',
          mode: 'doc',
        },
        [Crepe.Feature.CodeMirror]: {
          searchPlaceholder: '搜索语言',
          copyText: '复制',
          noResultText: '无匹配语言',
          previewLabel: '预览',
          previewLoading: '渲染中…',
          previewToggleText: (previewOnly) => (previewOnly ? '编辑' : '隐藏'),
        },
        [Crepe.Feature.ImageBlock]: {
          onUpload: uploadImage,
          proxyDomURL: assets.resolve,
          blockUploadButton: '上传图片',
          blockCaptionPlaceholderText: '添加图片说明',
          blockUploadPlaceholderText: '或粘贴图片链接',
          blockConfirmButton: '确定',
          inlineUploadButton: '上传图片',
          inlineUploadPlaceholderText: '或粘贴图片链接',
          inlineConfirmButton: '确定',
          onImageLoadError: () =>
            setAssetError('图片未能显示，请重新上传或检查链接。'),
        },
        [Crepe.Feature.BlockEdit]: {
          blockHandle: { getOffset: blockHandle.getOffset },
          buildMenu: (builder) => {
            // 仅删除光标前触发斜杠菜单的 `/query` 片段，绝不清空整段已有正文。
            const deleteSlashTrigger = (
              ctx: Parameters<typeof calloutSchema.type>[0],
            ) => {
              const view = ctx.get(editorViewCtx)
              const { selection } = view.state
              const { $from } = selection
              const textBefore = $from.parent.textBetween(
                0,
                $from.parentOffset,
                undefined,
                '\ufffc',
              )
              const match = /\/[^\s]*$/.exec(textBefore)
              if (!match) return false
              const from = $from.pos - match[0].length
              const to = selection.to
              view.dispatch(view.state.tr.delete(from, to))
              return true
            }
            builder.getGroup('text').addItem('callout', {
              label: '高亮块',
              icon: renderToStaticMarkup(createElement(CalloutBlockIcon)),
              onRun: (ctx) => {
                deleteSlashTrigger(ctx)
                ctx.get(commandsCtx).call(addBlockTypeCommand.key, {
                  nodeType: calloutSchema.type(ctx),
                  attrs: { tone: 'info' },
                })
              },
            })
            builder.getGroup('text').addItem('callout-warning', {
              label: '警告高亮块',
              icon: renderToStaticMarkup(createElement(CalloutBlockIcon)),
              onRun: (ctx) => {
                deleteSlashTrigger(ctx)
                ctx.get(commandsCtx).call(addBlockTypeCommand.key, {
                  nodeType: calloutSchema.type(ctx),
                  attrs: { tone: 'warning' },
                })
              },
            })
            builder.getGroup('text').addItem('page', {
              label: '子页面',
              icon: renderToStaticMarkup(createElement(PageBlockIcon)),
              onRun: (ctx) => {
                if (editor.readonly) return
                deleteSlashTrigger(ctx)
                const value = pageSnapshot(ctx.get(editorViewCtx).state.doc)
                void callbacks.current.onCreateChild(value)
              },
            })
            builder.getGroup('advanced').addItem('video', {
              label: '视频',
              icon: renderToStaticMarkup(createElement(VideoBlockIcon)),
              onRun: (ctx) => {
                deleteSlashTrigger(ctx)
                chooseAsset('video')
              },
            })
            builder.getGroup('advanced').addItem('file', {
              label: '文件附件',
              icon: renderToStaticMarkup(createElement(FileBlockIcon)),
              onRun: (ctx) => {
                deleteSlashTrigger(ctx)
                chooseAsset('file')
              },
            })
            builder.getGroup('advanced').addItem('mention', {
              label: '提及成员',
              icon: renderToStaticMarkup(createElement(MentionIcon)),
              onRun: (ctx) => {
                deleteSlashTrigger(ctx)
                void openMentionMenu()
              },
            })
            builder.getGroup('advanced').addItem('columns', {
              label: '两栏分栏',
              icon: renderToStaticMarkup(createElement(ColumnsBlockIcon)),
              onRun: (ctx) => {
                deleteSlashTrigger(ctx)
                insertBlock(ctx.get(editorViewCtx), createColumnsNode(ctx, 2))
              },
            })
            builder.getGroup('advanced').addItem('columns-3', {
              label: '三栏分栏',
              icon: renderToStaticMarkup(createElement(ColumnsBlockIcon)),
              onRun: (ctx) => {
                deleteSlashTrigger(ctx)
                insertBlock(ctx.get(editorViewCtx), createColumnsNode(ctx, 3))
              },
            })
          },
          textGroup: {
            label: '基础块',
            text: {
              label: '正文',
              icon: renderToStaticMarkup(createElement(TextBlockIcon)),
            },
            h1: {
              label: '一级标题',
              icon: renderToStaticMarkup(createElement(Heading1Icon)),
            },
            h2: {
              label: '二级标题',
              icon: renderToStaticMarkup(createElement(Heading2Icon)),
            },
            h3: {
              label: '三级标题',
              icon: renderToStaticMarkup(createElement(Heading3Icon)),
            },
            h4: {
              label: '四级标题',
              icon: renderToStaticMarkup(createElement(Heading4Icon)),
            },
            h5: {
              label: '五级标题',
              icon: renderToStaticMarkup(createElement(Heading5Icon)),
            },
            h6: {
              label: '六级标题',
              icon: renderToStaticMarkup(createElement(Heading6Icon)),
            },
            quote: {
              label: '引用',
              icon: renderToStaticMarkup(createElement(QuoteBlockIcon)),
            },
            divider: {
              label: '分割线',
              icon: renderToStaticMarkup(createElement(DividerIcon)),
            },
          },
          listGroup: {
            label: '列表',
            bulletList: {
              label: '无序列表',
              icon: renderToStaticMarkup(createElement(BulletListIcon)),
            },
            orderedList: {
              label: '有序列表',
              icon: renderToStaticMarkup(createElement(OrderedListIcon)),
            },
            taskList: {
              label: '待办事项',
              icon: renderToStaticMarkup(createElement(TaskListIcon)),
            },
          },
          advancedGroup: {
            label: '更多内容',
            image: {
              label: '图片',
              icon: renderToStaticMarkup(createElement(ImageBlockIcon)),
            },
            codeBlock: {
              label: '代码块',
              icon: renderToStaticMarkup(createElement(CodeBlockIcon)),
            },
            table: {
              label: '表格',
              icon: renderToStaticMarkup(createElement(TableBlockIcon)),
            },
            math: {
              label: '公式',
              icon: renderToStaticMarkup(createElement(FormulaBlockIcon)),
            },
          },
        },
      },
    })
    instance.current = editor
    editor.setReadonly(readOnly)
    editor.editor
      .use(calloutSchema)
      .use(videoBlockSchema)
      .use(fileBlockSchema)
      .use(columnsSchema)
      .use(columnSchema)
      .use(mentionSchema)
      .use(mediaViews.videoView)
      .use(mediaViews.fileView)
      .use(pageBlockIdPlugin)
    let darkCodeMirrorTheme: Parameters<typeof setCodeMirrorTheme>[0] = []
    const isDarkTheme = () => {
      const explicit = document.documentElement.dataset.theme
      if (explicit === 'dark') return true
      if (explicit === 'light') return false
      return window.matchMedia('(prefers-color-scheme: dark)').matches
    }
    const syncCodeMirrorTheme = (ctx: Ctx) => {
      setCodeMirrorTheme(isDarkTheme() ? darkCodeMirrorTheme : [])(ctx)
    }
    editor.editor.config((ctx) => {
      context.current = ctx
      if (ctx.isInjected('CodeMirrorThemeCtx')) {
        darkCodeMirrorTheme = ctx.get('CodeMirrorThemeCtx')
        syncCodeMirrorTheme(ctx)
      }
      configurePageNodes(ctx, { imageBlock: true })
      ctx.update(prosePluginsCtx, (plugins) => [
        ...plugins,
        new Plugin({
          appendTransaction: (transactions, previous, state) =>
            transactions.some((transaction) => transaction.docChanged)
              ? repairPageBlockIds(state, previous, transactions)
              : null,
          view: () => ({
            update: (view, previous) => {
              if (ready && !disposed && !view.state.doc.eq(previous.doc)) {
                callbacks.current.onChange(pageSnapshot(view.state.doc))
                blockHandle.refresh()
              }
            },
          }),
        }),
      ])
      ctx.update(editorViewOptionsCtx, (previous) => ({
        ...previous,
        attributes: {
          'aria-label': '文档正文',
          role: 'textbox',
          'aria-multiline': 'true',
        },
        handleDOMEvents: {
          click: (_view, event) => {
            const target =
              event.target instanceof Element ? event.target.closest('a') : null
            if (!target) return false
            event.preventDefault()
            if (editor.readonly || event.metaKey || event.ctrlKey) {
              const href = target.getAttribute('href')
              if (href)
                void window.velin.chat.openExternalLink(href).catch(() => {})
            }
            return true
          },
        },
      }))
      // 保留图片引用，但不自动读取文档提供的远程图片。
      ctx.update(imageSchema.key, (previous) => (context) => ({
        ...previous(context),
        toDOM: (node) => [
          'span',
          { class: 'knowledge-image-reference' },
          `图片：${String(node.attrs.alt || '未命名图片')}`,
        ],
      }))
      ctx.update(linkSchema.key, (previous) => (context) => ({
        ...previous(context),
        toDOM: (mark) => {
          const href = String(mark.attrs.href ?? '')
          try {
            const url = new URL(href)
            if (
              (url.protocol === 'https:' || url.protocol === 'http:') &&
              !url.username &&
              !url.password
            )
              return ['a', { href: url.href }, 0]
          } catch {
            /* 非外部地址只呈现文本，不执行导航。 */
          }
          return ['span', {}, 0]
        },
      }))
    })
    editor.on((listener) => listener.updated(() => blockHandle.refresh()))
    const save = (event: KeyboardEvent) => {
      if (
        !event.isComposing &&
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === 's'
      ) {
        event.preventDefault()
        const value = editor.editor.action((ctx) =>
          pageSnapshot(ctx.get(editorViewCtx).state.doc),
        )
        callbacks.current.onChange(value)
        callbacks.current.onSave(value)
      }
    }
    root.addEventListener('keydown', save)
    const removeAccessibility = installEditorAccessibility(root)
    function contextmenu(event: MouseEvent) {
      if (editor.readonly || !ready || !(event.target instanceof Element))
        return
      const view = editor.editor.action((ctx) => ctx.get(editorViewCtx))
      let element = event.target.closest<HTMLElement>('.ProseMirror > *')
      if (!element || !view.dom.contains(element)) return
      while (element.parentElement !== view.dom && element.parentElement)
        element = element.parentElement
      const inner = view.posAtDOM(element, 0)
      const resolved = view.state.doc.resolve(inner)
      const position = resolved.depth ? resolved.before(1) : inner
      const block = view.state.doc.nodeAt(position)
      if (!block?.attrs.blockId) return
      const id = block.attrs.blockId as string
      event.preventDefault()
      event.stopPropagation()
      const change = (copy: boolean) => {
        editor.editor.action((ctx) => {
          const current = ctx.get(editorViewCtx)
          let target: number | null = null
          current.state.doc.descendants((node, pos) => {
            if (node.attrs.blockId === id) target = pos
          })
          if (target === null || !current.editable) return
          const node = current.state.doc.nodeAt(target)!
          const transaction = copy
            ? current.state.tr.insert(target + node.nodeSize, node)
            : current.state.tr.delete(target, target + node.nodeSize)
          current.dispatch(transaction.scrollIntoView())
          current.focus()
        })
      }
      setBlockMenu({
        anchor: {
          kind: 'pointer',
          x: event.clientX,
          y: event.clientY,
          trigger: element,
        },
        actions: [
          {
            id: 'copy-block',
            label: '复制块',
            icon: CopyIcon,
            run: () => change(true),
          },
          {
            id: 'delete-block',
            label: '删除块',
            icon: DeleteIcon,
            tone: 'danger',
            run: () => change(false),
          },
        ],
      })
    }
    root.addEventListener('contextmenu', contextmenu)
    const removeDragPreview = installBlockDragPreview(root, () =>
      editor.editor.action((ctx) => {
        const content = ctx.get(editorViewCtx).state.selection.content().content
        return content.textBetween(0, content.size, ' ')
      }),
    )
    // Milkdown 只在编辑器状态变化时重新判断斜线菜单；点击菜单外的空白区域不会触发编辑器更新。
    const dismissSlashMenu = (event: PointerEvent) => {
      const menu = root.querySelector<HTMLElement>(
        '.milkdown-slash-menu[data-show="true"]',
      )
      if (
        !menu ||
        !(event.target instanceof Node) ||
        menu.contains(event.target)
      )
        return
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      )
    }
    document.addEventListener('pointerdown', dismissSlashMenu, true)
    const applyLiveTheme = () => {
      if (disposed || !ready) return
      editor.editor.action(syncCodeMirrorTheme)
    }
    const themeObserver = new MutationObserver(applyLiveTheme)
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    })
    const colorSchemeQuery = window.matchMedia('(prefers-color-scheme: dark)')
    colorSchemeQuery.addEventListener('change', applyLiveTheme)
    const creating = editor
      .create()
      .then(() => {
        if (disposed) return
        const initial = editor.editor.action((ctx) => {
          const view = ctx.get(editorViewCtx)
          const identifiers = repairPageBlockIds(view.state)
          if (identifiers)
            view.dispatch(identifiers.setMeta('addToHistory', false))
          view.state.doc.check()
          return validatePageSnapshot(view.state.doc)
        })
        ready = true
        callbacks.current.onReady?.(initial)
      })
      .catch(() => {
        if (!disposed) {
          setError(true)
          callbacks.current.onError?.()
        }
      })
    return () => {
      disposed = true
      ready = false
      assets.dispose()
      root.removeEventListener('keydown', save)
      document.removeEventListener('pointerdown', dismissSlashMenu, true)
      themeObserver.disconnect()
      colorSchemeQuery.removeEventListener('change', applyLiveTheme)
      removeDragPreview()
      removeAccessibility()
      root.removeEventListener('contextmenu', contextmenu)
      blockHandle.destroy()
      root.remove()
      if (instance.current === editor) instance.current = null
      void creating.then(() => editor.destroy()).catch(() => {})
    }
    // 编辑实例只随文档挂载；保存回执不重置光标、组合输入或撤销栈。
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return (
    <>
      <div
        className="knowledge-editor"
        ref={host}
        onCompositionStart={() => onCompositionChange(true)}
        onCompositionEnd={() => onCompositionChange(false)}
      >
        {error ? (
          <p role="alert" className="knowledge-feedback is-error">
            编辑器未能加载。请保留当前修改后重新打开文档。
          </p>
        ) : null}
        {assetError ? (
          <p role="alert" className="knowledge-feedback is-error">
            {assetError}
          </p>
        ) : null}
      </div>
      {blockMenu ? (
        <ContextMenu
          anchor={blockMenu.anchor}
          actions={blockMenu.actions}
          onClose={() => setBlockMenu(null)}
        />
      ) : null}
      {mentionMenu ? (
        <ContextMenu
          anchor={mentionMenu.anchor}
          actions={mentionMenu.actions}
          label="提及成员"
          onClose={() => setMentionMenu(null)}
        />
      ) : null}
    </>
  )
}
