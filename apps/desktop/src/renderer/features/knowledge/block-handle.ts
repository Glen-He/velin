import type { DeriveContext } from '@milkdown/kit/plugin/block'

// 使用编辑器公开的定位回调描述当前块，只适配呈现，不接管块移动或斜线菜单。
export function createBlockHandle(root: HTMLElement) {
  let current: {
    element: HTMLElement
    block: HTMLElement
    isText: boolean
  } | null = null
  function refresh() {
    if (!current) return
    const empty =
      current.isText &&
      current.block.textContent?.trim() === '' &&
      !current.block.querySelector('.knowledge-image-reference')
    current.element.dataset.action = empty ? 'add' : 'drag'
    current.element.draggable = !empty
    const add = current.element.children.item(0),
      grip = current.element.children.item(1)
    if (add instanceof HTMLElement) {
      add.setAttribute('role', 'button')
      add.setAttribute('aria-label', '添加内容')
      add.tabIndex = empty ? 0 : -1
    }
    if (grip instanceof HTMLElement) {
      grip.setAttribute('aria-label', '拖动内容块')
      grip.setAttribute('aria-roledescription', '拖动柄')
    }
  }
  function getOffset({ active, blockDom }: DeriveContext) {
    current = {
      element: blockDom,
      block: active.el,
      isText: active.node.isTextblock && active.node.type.name !== 'code_block',
    }
    refresh()
    return 8
  }
  function keydown(event: KeyboardEvent) {
    if (
      !current ||
      current.element.dataset.action !== 'add' ||
      event.target !== current.element.firstElementChild ||
      !['Enter', ' '].includes(event.key)
    )
      return
    event.preventDefault()
    current.element.firstElementChild?.dispatchEvent(
      new PointerEvent('pointerup', { bubbles: true, cancelable: true }),
    )
  }
  root.addEventListener('keydown', keydown)
  return {
    getOffset,
    refresh,
    destroy: () => {
      root.removeEventListener('keydown', keydown)
      current = null
    },
  }
}
