import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from 'react'
import { getSidebarDragDecision } from '../../shared/sidebar-gesture'
import type { SidebarDragPhase } from '../../shared/sidebar-gesture'
import { preferenceStorageKeys, storePreference } from '../preferences/storage'

type SidebarMode = 'open' | 'peek' | 'closed'

// 侧边栏几何的唯一语义来源：渲染层把这个像素偏好写进 --sidebar-width，
// CSS Grid 负责按它分配空间，窗口尺寸变化不参与。
const defaultSidebarWidth = 260
const minimumSidebarWidth = defaultSidebarWidth
const maximumSidebarWidth = 420
const sidebarKeyboardStep = 10
const sidebarKeyboardCoarseStep = 40
const sidebarCollapsePullDistance = 72
const sidebarAnimationDuration = 145
type SidebarPointerDrag = {
  pointerId: number
  startX: number
  startWidth: number
  startedAtMinimum: boolean
  phase: SidebarDragPhase
}

function clampSidebarWidth(
  width: number,
  minimum = minimumSidebarWidth,
  maximum = maximumSidebarWidth,
) {
  return Math.round(Math.min(maximum, Math.max(minimum, width)))
}

function readStoredSidebarWidth(key: string, minimum: number, maximum: number) {
  try {
    const storedValue = window.localStorage.getItem(key)

    if (storedValue !== null) {
      const storedWidth = Number(storedValue)

      if (Number.isFinite(storedWidth)) {
        return clampSidebarWidth(storedWidth, minimum, maximum)
      }
    }
  } catch {
    // 存储不可用时，当前会话仍可使用偏好设置。
  }

  return defaultSidebarWidth
}

type SidebarOptions = {
  storageKey?: string
  minimumWidth?: number
  maximumWidth?: number
  getMaximumWidth?: () => number
  watchFullScreen?: boolean
}
export function useSidebar({
  storageKey = preferenceStorageKeys.sidebarWidth,
  minimumWidth = minimumSidebarWidth,
  maximumWidth = maximumSidebarWidth,
  getMaximumWidth,
  watchFullScreen = true,
}: SidebarOptions = {}) {
  const effectiveMaximum = () =>
    Math.max(
      minimumWidth,
      Math.min(maximumWidth, getMaximumWidth?.() ?? maximumWidth),
    )
  const clampWidth = (width: number) =>
    clampSidebarWidth(width, minimumWidth, effectiveMaximum())
  const openStorageKey = `${storageKey}:open`
  const [sidebarMode, setSidebarMode] = useState<SidebarMode>(() => {
    try {
      return window.localStorage.getItem(openStorageKey) === 'false'
        ? 'closed'
        : 'open'
    } catch {
      return 'open'
    }
  })
  const [isSidebarResizing, setIsSidebarResizing] = useState(false)
  const [isSidebarAnimating, setIsSidebarAnimating] = useState(false)
  const [isEdgeRevealArmed, setIsEdgeRevealArmed] = useState(true)
  const [isFullScreen, setIsFullScreen] = useState(false)
  const [preferredSidebarWidth, setPreferredSidebarWidth] = useState(() =>
    readStoredSidebarWidth(storageKey, minimumWidth, maximumWidth),
  )
  const sidebarModeRef = useRef<SidebarMode>(sidebarMode)
  const persistOpenState = useCallback(
    (open: boolean) => {
      try {
        window.localStorage.setItem(openStorageKey, String(open))
      } catch {
        // 忽略受限存储环境。
      }
    },
    [openStorageKey],
  )
  const sidebarPointerDragRef = useRef<SidebarPointerDrag | null>(null)
  const sidebarAnimationTimerRef = useRef<number | null>(null)
  const isSidebarOpen = sidebarMode !== 'closed'

  useEffect(() => {
    if (isSidebarOpen || isEdgeRevealArmed) {
      return
    }

    const armEdgeRevealAfterPointerLeaves = (event: PointerEvent) => {
      if (event.clientX > 12) {
        setIsEdgeRevealArmed(true)
      }
    }

    window.addEventListener('pointermove', armEdgeRevealAfterPointerLeaves)

    return () => {
      window.removeEventListener('pointermove', armEdgeRevealAfterPointerLeaves)
    }
  }, [isEdgeRevealArmed, isSidebarOpen])

  useEffect(
    () => () => {
      if (sidebarAnimationTimerRef.current !== null) {
        window.clearTimeout(sidebarAnimationTimerRef.current)
      }
    },
    [],
  )

  useEffect(() => {
    if (!watchFullScreen) return
    let isSubscribed = true
    const windowApi = window.velin.window
    const unsubscribe = windowApi.subscribeFullScreenState(setIsFullScreen)

    void windowApi
      .getFullScreenState()
      .then((nextIsFullScreen) => {
        if (isSubscribed) {
          setIsFullScreen(nextIsFullScreen)
        }
      })
      .catch(() => {
        // 开发时 Electron 重启可能使 Main/preload 短暂不可用。
      })

    return () => {
      isSubscribed = false
      unsubscribe()
    }
  }, [watchFullScreen])

  const startSidebarAnimation = useCallback(function startSidebarAnimation() {
    if (sidebarAnimationTimerRef.current !== null) {
      window.clearTimeout(sidebarAnimationTimerRef.current)
    }

    setIsSidebarAnimating(true)
    sidebarAnimationTimerRef.current = window.setTimeout(() => {
      sidebarAnimationTimerRef.current = null
      setIsSidebarAnimating(false)
    }, sidebarAnimationDuration)
  }, [])

  // 可见性和宽度是两个独立状态：收起只切换网格轨道，不改写像素偏好。
  const showSidebar = useCallback(
    function showSidebar() {
      startSidebarAnimation()
      sidebarModeRef.current = 'open'
      setSidebarMode('open')
      persistOpenState(true)
    },
    [persistOpenState, startSidebarAnimation],
  )

  const peekSidebar = useCallback(
    function peekSidebar() {
      if (sidebarModeRef.current !== 'closed') {
        return
      }

      startSidebarAnimation()
      sidebarModeRef.current = 'peek'
      setSidebarMode('peek')
    },
    [startSidebarAnimation],
  )

  const hideSidebar = useCallback(
    function hideSidebar() {
      startSidebarAnimation()
      sidebarModeRef.current = 'closed'
      setIsEdgeRevealArmed(true)
      setSidebarMode('closed')
      persistOpenState(false)
    },
    [persistOpenState, startSidebarAnimation],
  )

  function commitSidebarWidth(nextWidth: number) {
    setPreferredSidebarWidth(nextWidth)
    storePreference(storageKey, nextWidth)
  }

  function resetSidebarWidth() {
    if (sidebarModeRef.current === 'closed') {
      showSidebar()
    } else {
      startSidebarAnimation()
    }
    commitSidebarWidth(defaultSidebarWidth)
  }

  const handleSidebarPointerLeave = useCallback(
    function handleSidebarPointerLeave() {
      if (sidebarModeRef.current === 'peek') {
        hideSidebar()
      }
    },
    [hideSidebar],
  )

  useEffect(() => {
    window.addEventListener('blur', handleSidebarPointerLeave)
    return () => window.removeEventListener('blur', handleSidebarPointerLeave)
  }, [handleSidebarPointerLeave])
  const toggleSidebar = useCallback(() => {
    if (sidebarModeRef.current === 'open') hideSidebar()
    else showSidebar()
  }, [hideSidebar, showSidebar])

  function startSidebarResize(
    event: ReactPointerEvent<HTMLDivElement>,
    renderedWidth = preferredSidebarWidth,
  ) {
    if (event.pointerType === 'mouse' && event.button !== 0) {
      return
    }

    if (sidebarModeRef.current === 'peek') showSidebar()
    event.currentTarget.setPointerCapture(event.pointerId)
    sidebarPointerDragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: renderedWidth,
      startedAtMinimum: renderedWidth <= minimumWidth + 0.5,
      phase: 'resizing',
    }
    setIsSidebarResizing(true)
  }

  function moveSidebarResize(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = sidebarPointerDragRef.current

    if (!drag || drag.pointerId !== event.pointerId) {
      return
    }

    const nextWidth = clampWidth(drag.startWidth + event.clientX - drag.startX)
    const decision = getSidebarDragDecision(
      drag,
      event.clientX,
      nextWidth,
      minimumWidth,
      sidebarCollapsePullDistance,
    )

    if (decision === 'restore') {
      drag.phase = 'restored'
      showSidebar()
      return
    }

    if (decision === 'collapse') {
      drag.phase = 'collapsed'
      hideSidebar()
      return
    }

    // 这次手势已经触发隐藏：宽度保持用户偏好，直到松手后下一次拖动才再改。
    if (drag.phase === 'collapsed') {
      return
    }

    if (nextWidth !== preferredSidebarWidth) {
      setPreferredSidebarWidth(nextWidth)
    }
  }

  function endSidebarResize(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = sidebarPointerDragRef.current

    if (!drag || drag.pointerId !== event.pointerId) {
      return
    }

    sidebarPointerDragRef.current = null
    if (event.currentTarget.hasPointerCapture(drag.pointerId)) {
      event.currentTarget.releasePointerCapture(drag.pointerId)
    }
    setIsSidebarResizing(false)

    // 只有真正把面板拖宽的这次手势才落盘；二段收起的手势只是隐藏，不改偏好。
    const isWidthGesture =
      drag.phase === 'resizing' && preferredSidebarWidth !== drag.startWidth

    if (isWidthGesture) {
      storePreference(storageKey, preferredSidebarWidth)
    }
  }

  function handleSidebarResizeKeyDown(
    event: ReactKeyboardEvent<HTMLDivElement>,
  ) {
    const step = event.shiftKey
      ? sidebarKeyboardCoarseStep
      : sidebarKeyboardStep
    let nextWidth: number

    switch (event.key) {
      case 'ArrowLeft':
        nextWidth = preferredSidebarWidth - step
        break
      case 'ArrowRight':
        nextWidth = preferredSidebarWidth + step
        break
      case 'Home':
        nextWidth = minimumWidth
        break
      case 'End':
        nextWidth = effectiveMaximum()
        break
      default:
        return
    }

    event.preventDefault()

    const clampedWidth = clampWidth(nextWidth)

    if (clampedWidth !== preferredSidebarWidth) {
      commitSidebarWidth(clampedWidth)
    }
  }

  return {
    isSidebarOpen,
    isSidebarPinned: sidebarMode === 'open',
    isSidebarPeeking: sidebarMode === 'peek',
    toggleSidebar,
    isSidebarResizing,
    isSidebarAnimating,
    isEdgeRevealArmed,
    isFullScreen,
    preferredSidebarWidth,
    showSidebar,
    hideSidebar,
    peekSidebar,
    resetSidebarWidth,
    handleSidebarPointerLeave,
    startSidebarResize,
    moveSidebarResize,
    endSidebarResize,
    handleSidebarResizeKeyDown,
    minimumSidebarWidth: minimumWidth,
    maximumSidebarWidth: effectiveMaximum(),
  }
}

export type SidebarController = ReturnType<typeof useSidebar>
