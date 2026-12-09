import type { ReactNode } from 'react'
import { TruncatedText } from './TruncatedText'
function PanelCopy({
  title,
  description,
}: {
  title: string
  description?: string
}) {
  return (
    <>
      <TruncatedText className="panel-row-title">{title}</TruncatedText>
      {description ? (
        <TruncatedText className="panel-row-description">
          {description}
        </TruncatedText>
      ) : null}
    </>
  )
}
export function PanelCard({
  children,
  className = '',
}: {
  children: ReactNode
  className?: string
}) {
  return <div className={`panel-card ${className}`}>{children}</div>
}
export function PanelGroup({
  children,
  title,
  className = '',
}: {
  children: ReactNode
  title: string
  className?: string
}) {
  return (
    <section className={`panel-group ${className}`}>
      <h2 className="panel-group-title">{title}</h2>
      {children}
    </section>
  )
}
export function PanelRow({
  children,
  title,
  description,
  className = '',
}: {
  children?: ReactNode
  title: string
  description?: string
  className?: string
}) {
  return (
    <div className={`panel-row ${className}`}>
      <div className="panel-row-copy">
        <PanelCopy title={title} description={description} />
      </div>
      {children ? <div className="panel-row-control">{children}</div> : null}
    </div>
  )
}
export function PanelNavigationRow({
  title,
  description,
  onClick,
  disabled = false,
  children,
}: {
  title: string
  description?: string
  onClick: () => void
  disabled?: boolean
  children?: ReactNode
}) {
  return (
    <div className="panel-row panel-navigation-row">
      <button
        type="button"
        className="panel-row-copy panel-row-navigation"
        disabled={disabled}
        onClick={onClick}
      >
        <PanelCopy title={title} description={description} />
      </button>
      {children ? <div className="panel-row-control">{children}</div> : null}
    </div>
  )
}
