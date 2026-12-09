import { ActionGroup, Button } from '@velin/ui/Button.tsx'
import { PanelCard } from '@velin/ui/Panel.tsx'
import { BackIcon as ChevronLeft } from '@velin/ui/icons/index.ts'

export function AccountSessionUnavailable({
  title,
  busy,
  onRetry,
}: {
  title: '账号' | '登录设备' | '登录与安全' | '通行密钥'
  busy: boolean
  onRetry: () => void
}) {
  return (
    <main className="security-page">
      <header className="security-header">
        <div className="security-header-slot">
          {title === '登录设备' ? (
            <a
              className="text-action security-back-button"
              data-tone="neutral"
              href="/account"
            >
              <ChevronLeft aria-hidden="true" />
              账号
            </a>
          ) : null}
        </div>
        <h1>{title}</h1>
      </header>
      <PanelCard className="account-session-error">
        <p className="account-session-error-message" role="alert">
          无法读取登录状态，请检查网络后重试。
        </p>
        <ActionGroup>
          <Button
            variant="secondary"
            sizeLabel="重新读取"
            disabled={busy}
            onClick={onRetry}
          >
            {busy ? '读取中…' : '重新读取'}
          </Button>
        </ActionGroup>
      </PanelCard>
    </main>
  )
}
