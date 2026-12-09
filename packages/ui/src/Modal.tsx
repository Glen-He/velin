'use client'

import { useLayoutEffect, useRef } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { nextTabStop } from './focus-trap'
import './modal.css'

// 原生模态提供背景 inert、键盘约束与 Escape 关闭。
// 焦点进入对话框容器，用户操作前不抢输入框焦点。
export function Modal({
  label,
  onClose,
  children,
  focusKey,
  describedBy,
  focusFirstInput = false,
}: {
  label: string
  onClose: () => void
  children: ReactNode
  focusKey?: string
  describedBy?: string
  // 单字段编辑卡片可以主动聚焦输入框；多步骤任务仍先进入容器。
  focusFirstInput?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const focusFirstInputRef = useRef(focusFirstInput)
  useLayoutEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    const previous =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    dialog.showModal()
    const firstInput = focusFirstInputRef.current
      ? dialog.querySelector<HTMLElement>(
          'input:not([type="hidden"]), textarea, select',
        )
      : null
    ;(firstInput ?? dialog).focus({ preventScroll: true })
    return () => {
      dialog.close()
      if (previous?.isConnected) previous.focus({ preventScroll: true })
    }
  }, [])
  useLayoutEffect(() => {
    if (focusKey !== undefined) ref.current?.focus({ preventScroll: true })
  }, [focusKey])
  useLayoutEffect(() => {
    const dialog = ref.current
    // 提交后禁用当前控件可能使焦点落到 body；仅恢复最上层模态的焦点。
    if (
      dialog?.open &&
      document.activeElement === document.body &&
      [...document.querySelectorAll('dialog[open]')].at(-1) === dialog
    ) {
      dialog.focus({ preventScroll: true })
    }
  })
  function containTab(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.defaultPrevented || event.key !== 'Tab') return
    const dialog = event.currentTarget
    // 嵌套模态经 Portal 渲染在 body，键盘事件仍按 React 树冒泡到外层对话框；
    // 外层不能拦截内层对话框的 Tab，否则焦点会被拉出当前最上层模态。
    const eventTarget = event.target
    const owningDialog =
      eventTarget instanceof Element ? eventTarget.closest('dialog') : null
    if (owningDialog && owningDialog !== dialog) return
    const controls = [
      ...dialog.querySelectorAll<HTMLElement>(
        'button, a[href], input, select, textarea, [tabindex]',
      ),
    ].filter(
      (element) =>
        element.tabIndex >= 0 &&
        !element.matches(':disabled') &&
        !element.closest('[inert]') &&
        element.getClientRects().length > 0 &&
        getComputedStyle(element).visibility === 'visible',
    )
    // Chromium 在原生对话框的 Tab 边界可能短暂聚焦 body。
    // 显式循环边缘焦点，保证键盘始终停留在可见控件上。
    const target = nextTabStop({
      shiftKey: event.shiftKey,
      activeIndex: controls.indexOf(document.activeElement as HTMLElement),
      count: controls.length,
    })
    if (target !== null) {
      event.preventDefault()
      controls[target]?.focus()
    }
  }
  return createPortal(
    <dialog
      ref={ref}
      className="velin-modal-root"
      aria-label={label}
      aria-describedby={describedBy}
      tabIndex={-1}
      onKeyDown={containTab}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
    >
      {children}
    </dialog>,
    document.body,
  )
}
