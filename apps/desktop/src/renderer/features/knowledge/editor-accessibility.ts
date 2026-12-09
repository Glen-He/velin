// 上游工具栏保留格式命令与浮层定位；宿主移除原生 title，并补齐键盘触发与选中语义。
export function installEditorAccessibility(root: HTMLElement) {
  function update() {
    const toolbar = root.querySelector<HTMLElement>('.milkdown-toolbar')
    if (!toolbar) return
    toolbar.setAttribute('role', 'toolbar')
    toolbar.setAttribute('aria-label', '文本格式')
    toolbar.querySelectorAll<HTMLButtonElement>('button').forEach((button) => {
      const label =
        button.getAttribute('aria-label') || button.getAttribute('title')
      if (label) button.setAttribute('aria-label', label)
      button.removeAttribute('title')
      button.setAttribute(
        'aria-pressed',
        String(button.classList.contains('active')),
      )
    })
  }
  const observer = new MutationObserver(update)
  observer.observe(root, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['title', 'class'],
  })
  function keydown(event: KeyboardEvent) {
    if (
      !['Enter', ' '].includes(event.key) ||
      !(event.target instanceof HTMLButtonElement) ||
      !event.target.closest('.milkdown-toolbar')
    )
      return
    event.preventDefault()
    event.target.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, cancelable: true }),
    )
  }
  root.addEventListener('keydown', keydown)
  update()
  return () => {
    observer.disconnect()
    root.removeEventListener('keydown', keydown)
  }
}
