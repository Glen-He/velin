import type { IconComponent } from '@velin/ui/icons/index.ts'
import type { Ref } from 'react'
import {
  ApplicationSidebarCollapseIcon as PanelLeftClose,
  ApplicationSidebarExpandIcon as PanelLeftOpen,
  PinSidebarIcon as Pin,
} from '@velin/ui/icons/index.ts'

export function SidebarToggle({
  expanded,
  controls,
  label,
  onToggle,
  inline = false,
  buttonRef,
  icon: Icon,
  preview = false,
}: {
  expanded: boolean
  controls: string
  label: string
  onToggle: () => void
  inline?: boolean
  buttonRef?: Ref<HTMLButtonElement>
  icon?: IconComponent
  preview?: boolean
}) {
  return (
    <button
      ref={buttonRef}
      className={`sidebar-toggle no-drag ${inline ? 'is-inline' : ''}`}
      type="button"
      data-navigation-trigger
      aria-label={label}
      aria-expanded={expanded}
      aria-controls={controls}
      onClick={onToggle}
    >
      {preview ? (
        <Pin aria-hidden="true" />
      ) : Icon ? (
        <Icon aria-hidden="true" />
      ) : expanded ? (
        <PanelLeftClose aria-hidden="true" />
      ) : (
        <PanelLeftOpen aria-hidden="true" />
      )}
    </button>
  )
}
