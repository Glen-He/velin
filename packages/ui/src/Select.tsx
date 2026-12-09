'use client'

import * as SelectPrimitive from '@radix-ui/react-select'
import {
  CheckIcon as Check,
  DisclosureDownIcon as ChevronDown,
  DisclosureUpIcon as ChevronUp,
} from './icons/index'
import { TruncatedText } from './TruncatedText'
import { useCallback, useState } from 'react'
import './menu.css'
import './select.css'

export type SelectOption = { value: string; label: string; disabled?: boolean }

export function Select({
  label,
  value,
  options,
  onValueChange,
  disabled = false,
}: {
  label: string
  value: string
  options: readonly SelectOption[]
  onValueChange: (value: string) => void
  disabled?: boolean
}) {
  // Radix 不接受空字符串选项；前缀适配让“添加成员”等真实空值仍可被选中。
  const selected = options.find((option) => option.value === value)
  const [portalContainer, setPortalContainer] = useState<HTMLElement | null>(
    null,
  )
  const triggerRef = useCallback((node: HTMLButtonElement | null) => {
    // 原生 dialog 的顶层会使 body 其他节点 inert，选项必须留在所属模态内。
    if (node) setPortalContainer(node.closest('dialog'))
  }, [])
  return (
    <SelectPrimitive.Root
      value={`value:${value}`}
      onValueChange={(next) => onValueChange(next.slice(6))}
      disabled={disabled}
    >
      <SelectPrimitive.Trigger
        ref={triggerRef}
        className="field-input select-trigger"
        aria-label={label}
      >
        <span className="select-value">
          <SelectPrimitive.Value>
            <TruncatedText>{selected?.label ?? '请选择'}</TruncatedText>
          </SelectPrimitive.Value>
        </span>
        <SelectPrimitive.Icon className="select-chevron">
          <ChevronDown aria-hidden="true" />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal container={portalContainer ?? undefined}>
        <SelectPrimitive.Content
          className="select-menu menu-surface"
          aria-label={label}
          position="popper"
          sideOffset={6}
          collisionPadding={12}
        >
          <SelectPrimitive.ScrollUpButton className="select-scroll">
            <ChevronUp aria-hidden="true" />
          </SelectPrimitive.ScrollUpButton>
          <SelectPrimitive.Viewport className="select-viewport">
            {options.map((option) => (
              <SelectPrimitive.Item
                className="select-item menu-item"
                key={option.value}
                value={`value:${option.value}`}
                textValue={option.label}
                disabled={option.disabled}
              >
                <SelectPrimitive.ItemText>
                  <TruncatedText>{option.label}</TruncatedText>
                </SelectPrimitive.ItemText>
                <SelectPrimitive.ItemIndicator className="select-indicator">
                  <Check aria-hidden="true" />
                </SelectPrimitive.ItemIndicator>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
          <SelectPrimitive.ScrollDownButton className="select-scroll">
            <ChevronDown aria-hidden="true" />
          </SelectPrimitive.ScrollDownButton>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  )
}
