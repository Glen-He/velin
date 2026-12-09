import { useEffect, useMemo, useRef, useState } from 'react'
import { CardDialog } from './CardDialog'
import { TruncatedText } from '@velin/ui/TruncatedText.tsx'
import {
  AddIcon,
  ApplicationSidebarCollapseIcon,
  ChatIcon,
  KnowledgeIcon,
  SearchIcon,
  SettingsIcon,
} from '@velin/ui/icons/index.ts'
import type { Conversation } from '@velin/contracts/chat'
import type { ComponentType, SVGProps } from 'react'

type CommandItem = {
  id: string
  group: '快捷操作' | '最近对话'
  label: string
  shortcut?: string
  icon: ComponentType<SVGProps<SVGSVGElement>>
  onSelect: () => void
}

type CommandPaletteProps = {
  open: boolean
  conversations: readonly Conversation[]
  onClose: () => void
  onNewConversation: () => void
  onOpenKnowledge: () => void
  onOpenSettings: () => void
  onToggleSidebar: () => void
  onSelectConversation: (conversationId: string) => void
}

export function CommandPalette({
  open,
  conversations,
  onClose,
  onNewConversation,
  onOpenKnowledge,
  onOpenSettings,
  onToggleSidebar,
  onSelectConversation,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('')
  const [selectedIndex, setSelectedIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const items = useMemo<CommandItem[]>(() => {
    const isMac = window.velin.window.platform === 'darwin'
    const actions: CommandItem[] = [
      {
        id: 'action:new-chat',
        group: '快捷操作',
        label: '新建对话',
        shortcut: isMac ? '⌘N' : 'Ctrl+N',
        icon: AddIcon,
        onSelect: onNewConversation,
      },
      {
        id: 'action:knowledge',
        group: '快捷操作',
        label: '切换到知识库',
        shortcut: isMac ? '⌘2' : 'Ctrl+2',
        icon: KnowledgeIcon,
        onSelect: onOpenKnowledge,
      },
      {
        id: 'action:settings',
        group: '快捷操作',
        label: '打开设置',
        shortcut: isMac ? '⌘,' : 'Ctrl+,',
        icon: SettingsIcon,
        onSelect: onOpenSettings,
      },
      {
        id: 'action:sidebar',
        group: '快捷操作',
        label: '展开或收起侧边栏',
        shortcut: isMac ? '⌘\\' : 'Ctrl+\\',
        icon: ApplicationSidebarCollapseIcon,
        onSelect: onToggleSidebar,
      },
    ]
    const conversationItems: CommandItem[] = conversations.map(
      (conversation) => ({
        id: `chat:${conversation.id}`,
        group: '最近对话',
        label: conversation.title,
        icon: ChatIcon,
        onSelect: () => onSelectConversation(conversation.id),
      }),
    )
    const normalized = query.trim().toLocaleLowerCase()
    const combined = [...actions, ...conversationItems]
    if (!normalized) return combined.slice(0, 12)
    return combined
      .filter((item) => item.label.toLocaleLowerCase().includes(normalized))
      .slice(0, 16)
  }, [
    conversations,
    onNewConversation,
    onOpenKnowledge,
    onOpenSettings,
    onSelectConversation,
    onToggleSidebar,
    query,
  ])

  const grouped = useMemo(() => {
    const groups: Array<{
      title: CommandItem['group']
      items: Array<{ item: CommandItem; flatIndex: number }>
    }> = []
    const byGroup = new Map<CommandItem['group'], (typeof groups)[number]>()
    items.forEach((item, flatIndex) => {
      let group = byGroup.get(item.group)
      if (!group) {
        group = { title: item.group, items: [] }
        byGroup.set(item.group, group)
        groups.push(group)
      }
      group.items.push({ item, flatIndex })
    })
    return groups
  }, [items])

  const activeIndex =
    items.length === 0 ? -1 : Math.min(selectedIndex, items.length - 1)

  useEffect(() => {
    if (!open) return
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [open])

  useEffect(() => {
    if (!open || activeIndex < 0) return
    listRef.current
      ?.querySelector<HTMLElement>('[aria-selected="true"]')
      ?.scrollIntoView({ block: 'nearest' })
  }, [open, activeIndex])

  if (!open) return null

  function handleClose() {
    setQuery('')
    setSelectedIndex(0)
    onClose()
  }

  function runItem(item: CommandItem) {
    handleClose()
    item.onSelect()
  }

  return (
    <CardDialog
      title="快速切换"
      width="list"
      focusFirstInput
      onClose={handleClose}
    >
      <div className="command-palette">
        <label className="dialog-search field-search">
          <SearchIcon aria-hidden="true" />
          <input
            ref={inputRef}
            type="search"
            aria-label="搜索对话或快捷命令"
            placeholder="搜索对话或执行命令…"
            value={query}
            onChange={(event) => {
              setQuery(event.currentTarget.value)
              setSelectedIndex(0)
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                if (items.length > 0)
                  setSelectedIndex((current) => (current + 1) % items.length)
              } else if (event.key === 'ArrowUp') {
                event.preventDefault()
                if (items.length > 0)
                  setSelectedIndex(
                    (current) => (current - 1 + items.length) % items.length,
                  )
              } else if (event.key === 'Enter' && activeIndex >= 0) {
                event.preventDefault()
                const target = items[activeIndex]
                if (target) runItem(target)
              }
            }}
          />
        </label>
        <div
          ref={listRef}
          className="command-palette-list"
          role="listbox"
          aria-label="匹配结果"
        >
          {items.length === 0 ? (
            <p className="command-palette-empty">没有匹配的命令或对话</p>
          ) : (
            grouped.map((group) => (
              <div
                key={group.title}
                className="command-palette-group"
                role="group"
                aria-label={group.title}
              >
                <div className="command-palette-group-header">
                  <span className="command-palette-group-title">
                    {group.title}
                  </span>
                </div>
                {group.items.map(({ item, flatIndex }) => {
                  const Icon = item.icon
                  const selected = flatIndex === activeIndex
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      className={`command-palette-item${selected ? ' is-highlighted' : ''}`}
                      onMouseEnter={() => setSelectedIndex(flatIndex)}
                      onClick={() => runItem(item)}
                    >
                      <Icon
                        className="command-palette-icon"
                        aria-hidden="true"
                      />
                      <TruncatedText className="command-palette-label">
                        {item.label}
                      </TruncatedText>
                      {item.shortcut ? (
                        <kbd className="command-palette-shortcut">
                          {item.shortcut}
                        </kbd>
                      ) : null}
                    </button>
                  )
                })}
              </div>
            ))
          )}
        </div>
      </div>
    </CardDialog>
  )
}
