import { useEffect, useMemo, useRef, useState } from 'react'
import { CardDialog } from '../../components/CardDialog'
import { Button } from '@velin/ui/Button.tsx'
import { TruncatedText } from '@velin/ui/TruncatedText.tsx'
import {
  CheckIcon,
  DocumentIcon,
  KnowledgeIcon,
  SearchIcon,
} from '@velin/ui/icons/index.ts'
import type {
  WorkspaceBase,
  WorkspaceDocument,
} from '@velin/contracts/knowledge-workspace'
import { errorMessage } from '@velin/contracts/error-copy'

export type ReferencedKnowledgePage = {
  id: string
  baseId: string
  baseName: string
  title: string
}

type KnowledgePickerPage = ReferencedKnowledgePage & {
  scope: WorkspaceBase['scope']
}

type KnowledgePickerDialogProps = {
  accountId: string
  selectedIds: readonly string[]
  maxSelected?: number
  onToggle: (page: ReferencedKnowledgePage) => void
  onClear?: () => void
  onClose: () => void
}

export function KnowledgePickerDialog({
  accountId,
  selectedIds,
  maxSelected = 3,
  onToggle,
  onClear,
  onClose,
}: KnowledgePickerDialogProps) {
  const [query, setQuery] = useState('')
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [pages, setPages] = useState<KnowledgePickerPage[]>([])
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let active = true
    const load = async () => {
      setLoading(true)
      setError(null)
      try {
        const basesResult = await window.velin.knowledge.execute(accountId, {
          action: 'listBases',
        })
        if (basesResult.action !== 'listBases')
          throw new Error('知识库列表无效。')
        const activeBases: WorkspaceBase[] = basesResult.bases
          .filter((base) => !base.archived)
          .sort((left, right) => {
            if (left.scope !== right.scope)
              return left.scope === 'personal' ? -1 : 1
            return left.name.localeCompare(right.name, 'zh-Hans-CN')
          })
        const baseMap = new Map(activeBases.map((base) => [base.id, base]))
        const treeResults = await Promise.allSettled(
          activeBases.slice(0, 12).map((base) =>
            window.velin.knowledge.execute(accountId, {
              action: 'listTree',
              baseId: base.id,
            }),
          ),
        )
        if (!active) return
        const collected: KnowledgePickerPage[] = []
        const seen = new Set<string>()
        for (const outcome of treeResults) {
          if (
            outcome.status !== 'fulfilled' ||
            outcome.value.action !== 'listTree'
          )
            continue
          for (const doc of outcome.value.documents as WorkspaceDocument[]) {
            if (seen.has(doc.id)) continue
            seen.add(doc.id)
            const base = baseMap.get(doc.baseId)
            collected.push({
              id: doc.id,
              baseId: doc.baseId,
              baseName: base?.name ?? '知识库',
              scope: base?.scope ?? 'organization',
              title: doc.title,
            })
          }
        }
        setPages(collected)
      } catch (cause) {
        if (active) setError(errorMessage(cause, '读取知识库页面失败。'))
      } finally {
        if (active) setLoading(false)
      }
    }
    void load()
    return () => {
      active = false
    }
  }, [accountId])

  const filtered = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase()
    if (!normalized) return pages.slice(0, 60)
    return pages
      .filter(
        (page) =>
          page.title.toLocaleLowerCase().includes(normalized) ||
          page.baseName.toLocaleLowerCase().includes(normalized),
      )
      .slice(0, 60)
  }, [pages, query])

  const grouped = useMemo(() => {
    const groups: Array<{
      baseId: string
      baseName: string
      items: Array<{ page: KnowledgePickerPage; flatIndex: number }>
    }> = []
    const byBase = new Map<string, (typeof groups)[number]>()
    filtered.forEach((page, flatIndex) => {
      let group = byBase.get(page.baseId)
      if (!group) {
        group = { baseId: page.baseId, baseName: page.baseName, items: [] }
        byBase.set(page.baseId, group)
        groups.push(group)
      }
      group.items.push({ page, flatIndex })
    })
    return groups
  }, [filtered])

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds])
  const activeIndex =
    filtered.length === 0 ? -1 : Math.min(selectedIndex, filtered.length - 1)

  useEffect(() => {
    if (activeIndex < 0) return
    listRef.current
      ?.querySelector<HTMLElement>('[data-highlighted="true"]')
      ?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex])

  return (
    <CardDialog
      title="关联知识库页面"
      width="list"
      focusFirstInput
      onClose={onClose}
    >
      <div className="command-palette">
        <label className="dialog-search field-search">
          <SearchIcon aria-hidden="true" />
          <input
            type="search"
            aria-label="搜索知识库页面"
            placeholder="搜索空间或页面标题…"
            value={query}
            onChange={(event) => {
              setQuery(event.currentTarget.value)
              setSelectedIndex(0)
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                if (filtered.length > 0)
                  setSelectedIndex((current) => (current + 1) % filtered.length)
              } else if (event.key === 'ArrowUp') {
                event.preventDefault()
                if (filtered.length > 0)
                  setSelectedIndex(
                    (current) =>
                      (current - 1 + filtered.length) % filtered.length,
                  )
              } else if (event.key === 'Enter' && activeIndex >= 0) {
                event.preventDefault()
                const target = filtered[activeIndex]
                if (!target) return
                const isSelected = selectedSet.has(target.id)
                if (isSelected || selectedIds.length < maxSelected)
                  onToggle(target)
              }
            }}
          />
          <span>
            {selectedIds.length}/{maxSelected}
          </span>
        </label>
        {error ? (
          <p className="composer-attachment-error" role="alert">
            {error}
          </p>
        ) : null}
        <div
          ref={listRef}
          className="command-palette-list"
          role="listbox"
          aria-multiselectable="true"
          aria-label="可选知识库页面"
          aria-busy={loading}
        >
          {loading ? (
            <p className="command-palette-empty" role="status">
              正在读取知识库页面…
            </p>
          ) : filtered.length === 0 ? (
            <p className="command-palette-empty">
              {pages.length === 0
                ? '知识库暂无可关联的页面'
                : '没有匹配的知识库页面'}
            </p>
          ) : (
            grouped.map((group) => (
              <div
                key={group.baseId}
                className="command-palette-group"
                role="group"
                aria-label={group.baseName}
              >
                <div className="command-palette-group-header">
                  <KnowledgeIcon
                    className="command-palette-group-icon"
                    aria-hidden="true"
                  />
                  <TruncatedText className="command-palette-group-title">
                    {group.baseName}
                  </TruncatedText>
                  <span className="command-palette-group-count">
                    {group.items.length} 篇
                  </span>
                </div>
                {group.items.map(({ page, flatIndex }) => {
                  const selected = selectedSet.has(page.id)
                  const disabled =
                    !selected && selectedIds.length >= maxSelected
                  const highlighted = flatIndex === activeIndex
                  return (
                    <button
                      key={page.id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      data-highlighted={highlighted ? 'true' : undefined}
                      disabled={disabled}
                      className={`command-palette-item${highlighted ? ' is-highlighted' : ''}${selected ? ' is-checked' : ''}`}
                      onMouseEnter={() => setSelectedIndex(flatIndex)}
                      onClick={() => onToggle(page)}
                    >
                      <DocumentIcon
                        className="command-palette-icon"
                        aria-hidden="true"
                      />
                      <TruncatedText className="command-palette-label">
                        {page.title}
                      </TruncatedText>
                      <span
                        className="knowledge-picker-check"
                        aria-hidden="true"
                      >
                        {selected ? <CheckIcon /> : null}
                      </span>
                    </button>
                  )
                })}
              </div>
            ))
          )}
        </div>
        <div className="knowledge-picker-footer">
          <div className="knowledge-picker-status">
            <span>
              已选 {selectedIds.length} / {maxSelected} 篇
            </span>
            {selectedIds.length > 0 && onClear ? (
              <button type="button" className="text-action" onClick={onClear}>
                清空
              </button>
            ) : null}
          </div>
          <Button variant="primary" sizeLabel="完成" onClick={onClose}>
            完成
          </Button>
        </div>
      </div>
    </CardDialog>
  )
}
