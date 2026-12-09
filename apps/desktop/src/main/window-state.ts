import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, screen } from 'electron'
import type { BrowserWindow, Rectangle } from 'electron'

export type PersistedWindowState = {
  width: number
  height: number
  x?: number
  y?: number
  maximized?: boolean
}

const defaultWidth = 1200
const defaultHeight = 800
const minWidth = 900
const minHeight = 600

function stateFilePath() {
  return join(app.getPath('userData'), 'window-state.json')
}

function clampToDisplay(bounds: Partial<Rectangle>): PersistedWindowState {
  const width = Math.max(
    minWidth,
    typeof bounds.width === 'number' && Number.isFinite(bounds.width)
      ? Math.round(bounds.width)
      : defaultWidth,
  )
  const height = Math.max(
    minHeight,
    typeof bounds.height === 'number' && Number.isFinite(bounds.height)
      ? Math.round(bounds.height)
      : defaultHeight,
  )
  if (
    typeof bounds.x !== 'number' ||
    !Number.isFinite(bounds.x) ||
    typeof bounds.y !== 'number' ||
    !Number.isFinite(bounds.y)
  ) {
    return { width, height }
  }
  const rect: Rectangle = {
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    width,
    height,
  }
  const workArea = screen.getDisplayMatching(rect).workArea
  const clampedWidth = Math.min(width, workArea.width)
  const clampedHeight = Math.min(height, workArea.height)
  const x = Math.min(
    Math.max(rect.x, workArea.x),
    workArea.x + Math.max(0, workArea.width - clampedWidth),
  )
  const y = Math.min(
    Math.max(rect.y, workArea.y),
    workArea.y + Math.max(0, workArea.height - clampedHeight),
  )
  return { width: clampedWidth, height: clampedHeight, x, y }
}

export function loadWindowState(): PersistedWindowState {
  try {
    const raw = JSON.parse(readFileSync(stateFilePath(), 'utf8')) as unknown
    if (!raw || typeof raw !== 'object') {
      return { width: defaultWidth, height: defaultHeight }
    }
    const candidate = raw as Record<string, unknown>
    const clamped = clampToDisplay({
      width: typeof candidate.width === 'number' ? candidate.width : undefined,
      height:
        typeof candidate.height === 'number' ? candidate.height : undefined,
      x: typeof candidate.x === 'number' ? candidate.x : undefined,
      y: typeof candidate.y === 'number' ? candidate.y : undefined,
    })
    return {
      ...clamped,
      ...(candidate.maximized === true ? { maximized: true } : {}),
    }
  } catch {
    return { width: defaultWidth, height: defaultHeight }
  }
}

export function watchWindowState(window: BrowserWindow) {
  let timer: ReturnType<typeof setTimeout> | null = null
  const persist = () => {
    if (window.isDestroyed()) return
    const maximized = window.isMaximized()
    const bounds =
      maximized || window.isMinimized() || window.isFullScreen()
        ? window.getNormalBounds()
        : window.getBounds()
    const payload: PersistedWindowState = {
      width: bounds.width,
      height: bounds.height,
      x: bounds.x,
      y: bounds.y,
      maximized,
    }
    try {
      writeFileSync(stateFilePath(), JSON.stringify(payload), 'utf8')
    } catch {
      // 忽略只读目录等非致命持久化失败，不影响窗口运行。
    }
  }
  const schedule = () => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(persist, 250)
  }
  window.on('resize', schedule)
  window.on('move', schedule)
  window.on('maximize', schedule)
  window.on('unmaximize', schedule)
  window.on('close', () => {
    if (timer) clearTimeout(timer)
    persist()
  })
}
