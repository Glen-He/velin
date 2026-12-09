import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useMemo,
  useState,
} from 'react'
import { errorMessage } from '@velin/contracts/error-copy'
import type {
  WorkspaceBase,
  WorkspaceNote,
} from '@velin/contracts/knowledge-workspace'
import { PageEditor } from './PageEditor'
import {
  diagnosePageContent,
  pageContentKey,
} from '@velin/contracts/page-content'
import type { PageContent } from '@velin/contracts/page-content'
import type { ReactNode } from 'react'
export type NoteDraft = {
  id: string
  baseId: string
  parentId: string | null
  revision: string
  title: string
  content: PageContent
}
export function NoteEditor({
  accountId,
  base,
  initial,
  onSaved,
  onDirtyChange,
  suspended = false,
  onReady,
  onError,
  children,
  onCreateChild,
  onRegisterSave,
}: {
  accountId: string
  base: WorkspaceBase
  initial: NoteDraft
  onSaved: (note: WorkspaceNote) => void
  onDirtyChange: (dirty: boolean) => void
  suspended?: boolean
  onReady?: () => void
  onError?: () => void
  children?: ReactNode
  onCreateChild: () => void
  onRegisterSave?: (save: (() => Promise<boolean>) | null) => void
}) {
  const [title, setTitle] = useState(initial.title),
    [content, setContent] = useState(initial.content)
  const [saved, setSaved] = useState({
    title: initial.title,
    content: initial.content,
  })
  const [composing, setComposing] = useState(false)
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null)
  const mounted = useRef(false),
    occupied = useRef(false)
  // 单调递增编辑序号，防止自动保存请求在途期间的新输入被返回后的 setContentDirty(false) 静默覆盖。
  const editSeqRef = useRef(0)
  const attempt = useRef<{
    title: string
    content: PageContent
    revision: string
    id: string
  } | null>(null)
  const readOnly = base.role === 'reader' || base.archived
  const editingDisabled = readOnly || suspended
  const savedKey = useMemo(() => pageContentKey(saved.content), [saved.content])
  // 不在每次击键同步做全树递归规范化序列化；仅在内容变化时按引用判定脏态，保存前再做规范化比对。
  const [contentDirty, setContentDirty] = useState(false)
  const dirty = composing || title !== saved.title || contentDirty
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useLayoutEffect(() => {
    onDirtyChange(dirty)
    return () => onDirtyChange(false)
  }, [dirty, onDirtyChange])
  useLayoutEffect(() => {
    if (!dirty) return
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  }, [dirty])
  const save = useCallback(
    async (snapshot?: PageContent) => {
      const draftContent = snapshot ?? content
      if (editingDisabled || composing || occupied.current) return false
      if (
        snapshot === undefined
          ? !dirty ||
            (title === saved.title && pageContentKey(draftContent) === savedKey)
          : title === saved.title && pageContentKey(snapshot) === savedKey
      ) {
        if (mounted.current && contentDirty) setContentDirty(false)
        return true
      }
      if (title.trim().length > 200) {
        setError('标题最多 200 字，请精简标题后再保存。')
        return false
      }
      const problem = diagnosePageContent(draftContent)
      if (problem) {
        const messageByProblem = {
          depth: '页面块嵌套过深（最多 32 层），请减少缩进或嵌套层级后再保存。',
          size: '页面正文超过上限（最多 10 万字、1 MB 或 1 万个内容块），请精简或拆分为子页面后再保存。',
          unsafe_source:
            '文档包含不受支持的图片或链接地址，请替换为有效地址或重新上传。',
          invalid_structure:
            '当前文档包含异常块格式，暂时无法保存。请撤销最近插入的内容或重试。',
        } as const
        setError(messageByProblem[problem])
        return false
      }
      const pageTitle = title.trim() || '未命名文档'
      const previous = attempt.current
      const pending =
        previous &&
        previous.title === pageTitle &&
        pageContentKey(previous.content) === pageContentKey(draftContent) &&
        previous.revision === initial.revision
          ? previous
          : {
              title: pageTitle,
              content: draftContent,
              revision: initial.revision,
              id: crypto.randomUUID(),
            }
      const capturedSeq = editSeqRef.current
      attempt.current = pending
      occupied.current = true
      setBusy(true)
      try {
        const result = await window.velin.knowledge.execute(accountId, {
          action: 'saveNote',
          documentId: initial.id,
          baseId: base.id,
          parentId: initial.parentId,
          title: pending.title,
          content: pending.content,
          expectedRevision: pending.revision,
          mutationId: pending.id,
        })
        if (result.action !== 'saveNote') throw new Error('保存回执不匹配。')
        if (mounted.current) {
          setError(null)
          setSaved({
            title: pending.title,
            content: pending.content,
          })
          if (editSeqRef.current === capturedSeq) setContentDirty(false)
          setTitle((current) => (current === title ? pending.title : current))
          onSaved(result.note)
        }
        return mounted.current
      } catch (cause) {
        if (mounted.current)
          setError(errorMessage(cause, '自动保存失败，修改仍保留在当前文档。'))
        return false
      } finally {
        occupied.current = false
        if (mounted.current) setBusy(false)
      }
    },
    [
      editingDisabled,
      composing,
      dirty,
      contentDirty,
      title,
      content,
      saved.title,
      savedKey,
      accountId,
      initial,
      base.id,
      onSaved,
    ],
  )
  const latestSave = useRef(save)
  useLayoutEffect(() => {
    latestSave.current = save
  }, [save])
  const flushCurrent = useCallback(async (value?: PageContent) => {
    for (
      let attempt = 0;
      occupied.current && attempt < 200 && mounted.current;
      attempt++
    )
      await new Promise((resolve) => window.setTimeout(resolve, 50))
    if (!mounted.current) return false
    if (occupied.current) {
      setError('保存尚未完成，请稍后再试。')
      return false
    }
    return await latestSave.current(value)
  }, [])
  useLayoutEffect(() => {
    onRegisterSave?.(flushCurrent)
    return () => onRegisterSave?.(null)
  }, [onRegisterSave, flushCurrent])
  async function createChild(value: PageContent) {
    setContent(value)
    if (await flushCurrent(value)) onCreateChild()
  }
  useEffect(() => {
    if (!dirty || busy || error || editingDisabled || composing) return
    const timer = window.setTimeout(() => void save(), 1500)
    return () => window.clearTimeout(timer)
  }, [dirty, busy, error, editingDisabled, composing, save])
  return (
    <section className="knowledge-note" aria-label="文档编辑器">
      {error ? (
        <div className="knowledge-save-error" role="alert">
          <p>
            {error}
            {error.includes('冲突') || error.includes('已更新')
              ? ' 请先复制保留修改，再重新打开文档。'
              : ''}
          </p>
          {!readOnly ? (
            <button
              className="text-action"
              type="button"
              disabled={busy}
              onClick={() => void save()}
            >
              {busy ? '重试中…' : '重试保存'}
            </button>
          ) : null}
        </div>
      ) : null}
      {readOnly && dirty ? (
        <p className="knowledge-feedback" role="status">
          当前空间仅可阅读，请复制保留未保存的修改。
        </p>
      ) : null}
      <div className="knowledge-paper">
        <input
          className="knowledge-note-title"
          aria-label="文档标题"
          placeholder="未命名文档"
          value={title}
          maxLength={200}
          readOnly={editingDisabled}
          onChange={(event) => {
            setTitle(event.target.value)
            if (error) setError(null)
          }}
          onKeyDown={(event) => {
            if (composing || event.nativeEvent.isComposing) return
            if (
              event.key.toLowerCase() === 's' &&
              (event.metaKey || event.ctrlKey)
            ) {
              event.preventDefault()
              void save()
              return
            }
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              const prose = event.currentTarget
                .closest('.knowledge-paper')
                ?.querySelector<HTMLElement>('.ProseMirror')
              prose?.focus()
            }
          }}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
        />
        <PageEditor
          accountId={accountId}
          baseId={base.id}
          documentId={initial.id}
          initialValue={initial.content}
          readOnly={editingDisabled}
          onChange={(value) => {
            editSeqRef.current += 1
            setContent(value)
            setContentDirty(true)
            if (error) setError(null)
            onDirtyChange(true)
          }}
          onSave={(value) => void save(value)}
          onCompositionChange={setComposing}
          onReady={(value) => {
            setContent(value)
            setSaved((current) => ({ ...current, content: value }))
            setContentDirty(false)
            onReady?.()
          }}
          onError={onError}
          onCreateChild={createChild}
        />
        <nav className="resource-child-pages" aria-label="子页面">
          {children}
        </nav>
      </div>
    </section>
  )
}
