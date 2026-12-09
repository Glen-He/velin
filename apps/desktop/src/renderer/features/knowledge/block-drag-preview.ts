// 只调整原生拖动图像，块的选择、移动和取消继续由 Milkdown／ProseMirror 管理。
export function installBlockDragPreview(
  root: HTMLElement,
  getText: () => string,
) {
  let preview: HTMLDivElement | null = null
  const owner = root.ownerDocument
  function clear() {
    preview?.remove()
    preview = null
  }
  function start(event: DragEvent) {
    if (
      !event.dataTransfer ||
      !(event.target instanceof Element) ||
      !event.target.closest('.milkdown-block-handle')
    )
      return
    clear()
    const text = getText().replace(/\s+/g, ' ').trim()
    preview = owner.createElement('div')
    preview.className = 'knowledge-block-drag-preview'
    preview.setAttribute('aria-hidden', 'true')
    const label = owner.createElement('span')
    label.textContent = text ? text.slice(0, 120) : '内容块'
    preview.append(label)
    owner.body.append(preview)
    event.dataTransfer.setDragImage(preview, 16, 16)
  }
  root.addEventListener('dragstart', start)
  owner.addEventListener('dragend', clear, true)
  owner.addEventListener('drop', clear, true)
  return () => {
    root.removeEventListener('dragstart', start)
    owner.removeEventListener('dragend', clear, true)
    owner.removeEventListener('drop', clear, true)
    clear()
  }
}
