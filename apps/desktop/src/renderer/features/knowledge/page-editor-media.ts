import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { $nodeSchema, $view } from '@milkdown/kit/utils'
import { formatByteSize } from '@velin/contracts/attachments'
import { knowledgeAssetIdFromSource } from '@velin/contracts/knowledge-asset'
import { DocumentIcon } from '@velin/ui/icons/index.ts'

export const videoBlockSchema = $nodeSchema('video-block', () => ({
  group: 'block',
  atom: true,
  draggable: true,
  isolating: true,
  marks: '',
  attrs: {
    blockId: { default: null, validate: 'string|null' },
    src: { default: '', validate: 'string' },
    caption: { default: '', validate: 'string' },
  },
  parseDOM: [
    {
      tag: 'figure[data-type="video-block"]',
      getAttrs: (dom) => ({
        src: (dom as HTMLElement).dataset.src ?? '',
        caption: (dom as HTMLElement).dataset.caption ?? '',
      }),
    },
  ],
  toDOM: (node) => [
    'figure',
    {
      'data-type': 'video-block',
      'data-src': String(node.attrs.src),
      'data-caption': String(node.attrs.caption),
    },
    ['figcaption', String(node.attrs.caption)],
  ],
  parseMarkdown: { match: () => false, runner: () => undefined },
  toMarkdown: {
    match: (node) => node.type.name === 'video-block',
    runner: (state, node) => {
      state.addNode('paragraph', [
        { type: 'text', value: String(node.attrs.caption ?? '视频') },
      ])
    },
  },
}))

export const fileBlockSchema = $nodeSchema('file-block', () => ({
  group: 'block',
  atom: true,
  draggable: true,
  isolating: true,
  marks: '',
  attrs: {
    blockId: { default: null, validate: 'string|null' },
    src: { default: '', validate: 'string' },
    name: { default: '附件', validate: 'string' },
    mimeType: { default: 'application/octet-stream', validate: 'string' },
    sizeBytes: { default: 1, validate: 'number' },
  },
  parseDOM: [
    {
      tag: 'div[data-type="file-block"]',
      getAttrs: (dom) => {
        const parsedSize = Number((dom as HTMLElement).dataset.sizeBytes)
        const sizeBytes =
          Number.isFinite(parsedSize) && parsedSize >= 1
            ? Math.min(50 * 1024 ** 2, Math.trunc(parsedSize))
            : 1
        return {
          src: (dom as HTMLElement).dataset.src ?? '',
          name: ((dom as HTMLElement).dataset.name ?? '附件').slice(0, 200),
          mimeType: (
            (dom as HTMLElement).dataset.mimeType ?? 'application/octet-stream'
          ).slice(0, 100),
          sizeBytes,
        }
      },
    },
  ],
  toDOM: (node) => [
    'div',
    {
      'data-type': 'file-block',
      'data-src': String(node.attrs.src),
      'data-name': String(node.attrs.name),
      'data-mime-type': String(node.attrs.mimeType),
      'data-size-bytes': String(node.attrs.sizeBytes),
    },
  ],
  parseMarkdown: { match: () => false, runner: () => undefined },
  toMarkdown: {
    match: (node) => node.type.name === 'file-block',
    runner: (state, node) => {
      state.addNode('paragraph', [
        { type: 'text', value: String(node.attrs.name ?? '附件') },
      ])
    },
  },
}))

export function createPageMediaViews(options: {
  resolve: (src: string) => string | Promise<string>
  saveFile: (assetId: string, name: string) => Promise<boolean>
  onError: (error: unknown) => void
}) {
  const videoView = $view(
    videoBlockSchema.node,
    () => (initialNode, view, getPos) => {
      const dom = document.createElement('figure')
      dom.className = 'knowledge-video'
      dom.dataset.type = 'video-block'
      const player = document.createElement('video')
      player.controls = true
      player.playsInline = true
      player.preload = 'metadata'
      const hint = document.createElement('p')
      hint.className = 'knowledge-media-hint'
      hint.hidden = true
      const caption = document.createElement('input')
      caption.className = 'knowledge-media-caption'
      caption.type = 'text'
      caption.placeholder = '添加视频说明'
      caption.maxLength = 2000
      dom.append(player, hint, caption)
      let generation = 0
      let destroyed = false
      let loadedSource: string | null = null

      function bind(node: { attrs: Record<string, unknown> }) {
        const source = String(node.attrs.src ?? '')
        const text = String(node.attrs.caption ?? '')
        if (caption.value !== text) caption.value = text
        caption.readOnly = !view.editable
        if (source === loadedSource) return
        loadedSource = source
        hint.hidden = true
        player.hidden = false
        if (!source) {
          player.hidden = true
          hint.hidden = false
          hint.textContent = '视频附件缺失，请重新上传。'
          player.removeAttribute('src')
          return
        }
        const assetId = knowledgeAssetIdFromSource(source)
        if (!assetId) {
          player.hidden = true
          hint.hidden = false
          hint.textContent = '外部视频不会自动加载。'
          player.removeAttribute('src')
          return
        }
        const token = ++generation
        Promise.resolve(options.resolve(source))
          .then((url) => {
            if (destroyed || token !== generation) return
            if (url.startsWith('data:image/svg+xml')) {
              player.hidden = true
              hint.hidden = false
              hint.textContent = '视频附件加载失败。'
              return
            }
            player.src = url
            player.load()
          })
          .catch((error) => {
            if (!destroyed) options.onError(error)
          })
      }

      caption.addEventListener('input', () => {
        if (!view.editable) return
        const position = getPos()
        if (position == null) return
        view.dispatch(
          view.state.tr.setNodeAttribute(position, 'caption', caption.value),
        )
      })
      bind(initialNode)
      return {
        dom,
        update(node: {
          type: { name: string }
          attrs: Record<string, unknown>
        }) {
          if (node.type.name !== 'video-block') return false
          bind(node)
          return true
        },
        stopEvent(event: Event) {
          if (event.target instanceof HTMLInputElement) {
            event.target.readOnly = !view.editable
            return true
          }
          return event.target instanceof HTMLVideoElement
        },
        selectNode() {
          dom.classList.add('is-selected')
        },
        deselectNode() {
          dom.classList.remove('is-selected')
        },
        destroy() {
          destroyed = true
        },
      }
    },
  )

  const fileView = $view(fileBlockSchema.node, () => (initialNode) => {
    const dom = document.createElement('div')
    dom.className = 'knowledge-file'
    dom.dataset.type = 'file-block'
    const icon = document.createElement('span')
    icon.className = 'knowledge-file-icon'
    icon.innerHTML = renderToStaticMarkup(createElement(DocumentIcon))
    const meta = document.createElement('div')
    meta.className = 'knowledge-file-meta'
    const name = document.createElement('span')
    name.className = 'knowledge-file-name'
    const detail = document.createElement('span')
    detail.className = 'knowledge-file-detail'
    meta.append(name, detail)
    const action = document.createElement('button')
    action.type = 'button'
    action.className = 'text-action knowledge-file-action'
    action.textContent = '保存'
    dom.append(icon, meta, action)
    let busy = false
    let current = initialNode.attrs

    function bind(node: { attrs: Record<string, unknown> }) {
      current = node.attrs
      name.textContent = String(node.attrs.name ?? '附件')
      detail.textContent = formatByteSize(Number(node.attrs.sizeBytes ?? 0))
      action.disabled = !knowledgeAssetIdFromSource(
        String(node.attrs.src ?? ''),
      )
      action.setAttribute('aria-label', `保存 ${name.textContent}`)
    }

    action.addEventListener('click', async () => {
      if (busy) return
      const assetId = knowledgeAssetIdFromSource(String(current.src ?? ''))
      if (!assetId) return
      busy = true
      action.disabled = true
      action.textContent = '保存中…'
      try {
        await options.saveFile(assetId, String(current.name ?? '附件'))
      } catch (error) {
        options.onError(error)
      } finally {
        busy = false
        action.disabled = false
        action.textContent = '保存'
      }
    })
    bind(initialNode)
    return {
      dom,
      update(node: { type: { name: string }; attrs: Record<string, unknown> }) {
        if (node.type.name !== 'file-block') return false
        bind(node)
        return true
      },
      stopEvent(event: Event) {
        return event.target instanceof HTMLButtonElement
      },
      selectNode() {
        dom.classList.add('is-selected')
      },
      deselectNode() {
        dom.classList.remove('is-selected')
      },
    }
  })

  return { videoView, fileView }
}
