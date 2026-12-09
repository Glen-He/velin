import {
  autoUpdate,
  computePosition,
  offset,
  flip,
  shift,
  size,
} from '@floating-ui/dom'
import '@velin/ui/menu.css'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import type { IconComponent } from '@velin/ui/icons/index.ts'
import { TruncatedText } from '@velin/ui/TruncatedText.tsx'
import { nextMenuItemIndex } from '../shared/menu-navigation'
export type ContextAction = {
  id: string
  label: string
  icon?: IconComponent
  disabled?: boolean
  tone?: 'danger'
  run: () => void
}
export type ContextAnchor =
  | { kind: 'pointer'; x: number; y: number; trigger: HTMLElement }
  | {
      kind: 'element'
      trigger: HTMLElement
      align?: 'start' | 'end'
      side?: 'top' | 'bottom'
      matchWidth?: boolean
    }
export function ContextMenu({
  anchor,
  actions,
  onClose,
  label = '操作菜单',
  className = '',
}: {
  anchor: ContextAnchor
  actions: ContextAction[]
  onClose: () => void
  label?: string
  className?: string
}) {
  const root = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const menu = root.current
    if (!menu) return
    let active = true,
      version = 0,
      focused = false
    const reference =
      anchor.kind === 'element'
        ? anchor.trigger
        : {
            contextElement: anchor.trigger,
            getBoundingClientRect: () => new DOMRect(anchor.x, anchor.y, 0, 0),
          }
    const update = async () => {
      const current = ++version
      const { x, y } = await computePosition(reference, menu, {
        strategy: 'fixed',
        placement:
          anchor.kind === 'element'
            ? `${anchor.side ?? 'bottom'}-${anchor.align ?? 'start'}`
            : 'bottom-start',
        middleware: [
          offset(6),
          flip({ padding: 8 }),
          shift({ padding: 8, crossAxis: anchor.kind === 'pointer' }),
          size({
            padding: 8,
            apply({ availableHeight, availableWidth, elements }) {
              if (anchor.kind === 'element' && anchor.matchWidth)
                elements.floating.style.width = `${anchor.trigger.getBoundingClientRect().width}px`
              elements.floating.style.maxHeight = `${Math.max(0, availableHeight)}px`
              elements.floating.style.maxWidth = `${Math.max(0, availableWidth)}px`
            },
          }),
        ],
      })
      if (active && current === version) {
        Object.assign(menu.style, {
          left: `${x}px`,
          top: `${y}px`,
          visibility: 'visible',
        })
        if (!focused) {
          focused = true
          menu
            .querySelector<HTMLElement>('[role=menuitem]:not(:disabled)')
            ?.focus({ preventScroll: true })
        }
      }
    }
    const stop = autoUpdate(reference, menu, () => void update())
    return () => {
      active = false
      stop()
    }
  }, [anchor])
  useEffect(() => {
    function close(event: PointerEvent) {
      if (
        event.target instanceof Node &&
        !root.current?.contains(event.target) &&
        !anchor.trigger.contains(event.target)
      )
        onClose()
    }
    document.addEventListener('pointerdown', close)
    window.addEventListener('blur', onClose)
    return () => {
      document.removeEventListener('pointerdown', close)
      window.removeEventListener('blur', onClose)
    }
  }, [onClose, anchor])
  function dismiss() {
    if (anchor.trigger.isConnected)
      anchor.trigger.focus({ preventScroll: true })
    onClose()
  }
  return createPortal(
    <div
      ref={root}
      className={`conversation-context-menu resource-context-menu menu-surface no-drag ${className}`}
      role="menu"
      aria-label={label}
      data-navigation-surface
      style={{ left: 0, top: 0, visibility: 'hidden' }}
      onContextMenu={(event) => {
        event.preventDefault()
        event.stopPropagation()
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' || event.key === 'Tab') {
          event.preventDefault()
          dismiss()
          return
        }
        const items = [
          ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
            '[role=menuitem]:not(:disabled)',
          ),
        ]
        const next = nextMenuItemIndex(
          event.key,
          items.indexOf(document.activeElement as HTMLButtonElement),
          items.length,
        )
        if (next !== null) {
          event.preventDefault()
          items[next]?.focus()
        }
      }}
    >
      {actions.map(({ id, label, icon: Icon, disabled, tone, run }) => (
        <button
          className="context-menu-item menu-item"
          data-tone={tone}
          type="button"
          role="menuitem"
          disabled={disabled}
          key={id}
          onClick={() => {
            dismiss()
            run()
          }}
        >
          {Icon ? (
            <span className="context-menu-icon-slot menu-icon-slot">
              <Icon
                className="context-menu-icon"
                size={16}
                aria-hidden="true"
              />
            </span>
          ) : null}
          <TruncatedText>{label}</TruncatedText>
        </button>
      ))}
    </div>,
    anchor.trigger.closest('dialog') ?? document.body,
  )
}
