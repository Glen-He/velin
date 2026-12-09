import type { RefObject } from 'react'
import type { SidebarController } from '../features/shell/useSidebar'

export function SidebarResizeHandle({
  sidebar,
  panelRef,
  controls,
  label,
}: {
  sidebar: SidebarController
  panelRef: RefObject<HTMLElement | null>
  controls: string
  label: string
}) {
  return (
    <div
      className="sidebar-resize-handle no-drag"
      data-navigation-surface
      role="separator"
      tabIndex={sidebar.isSidebarOpen ? 0 : -1}
      aria-hidden={sidebar.isSidebarOpen ? undefined : true}
      aria-controls={controls}
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemin={sidebar.minimumSidebarWidth}
      aria-valuemax={sidebar.maximumSidebarWidth}
      aria-valuenow={Math.min(
        sidebar.preferredSidebarWidth,
        sidebar.maximumSidebarWidth,
      )}
      aria-valuetext={`${Math.min(sidebar.preferredSidebarWidth, sidebar.maximumSidebarWidth)} 像素`}
      onDoubleClick={sidebar.resetSidebarWidth}
      onKeyDown={sidebar.handleSidebarResizeKeyDown}
      onPointerDown={(event) =>
        sidebar.startSidebarResize(
          event,
          panelRef.current?.getBoundingClientRect().width,
        )
      }
      onPointerMove={sidebar.moveSidebarResize}
      onPointerUp={sidebar.endSidebarResize}
      onPointerCancel={sidebar.endSidebarResize}
      onLostPointerCapture={sidebar.endSidebarResize}
    />
  )
}
