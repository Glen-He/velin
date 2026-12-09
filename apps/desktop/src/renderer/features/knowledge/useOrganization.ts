import { useCallback, useEffect, useRef, useState } from 'react'
import type { EnterpriseSnapshot } from '@velin/contracts/knowledge'
import type { OrganizationCommand } from '@velin/contracts/organization'
import { errorMessage } from '@velin/contracts/error-copy'
import {
  applyOrganizationMutation,
  type OrganizationMutation,
} from './organization-state'

export function useOrganization(accountId: string, onChanged: () => void) {
  const [state, setState] = useState<{
    snapshot: EnterpriseSnapshot | null
    error: string | null
    pending: boolean
    writing: boolean
    stale: boolean
  }>({
    snapshot: null,
    error: null,
    pending: true,
    writing: false,
    stale: true,
  })
  const active = useRef(false),
    generation = useRef(0),
    occupied = useRef(false)
  const execute = useCallback(
    async (command: OrganizationCommand) => {
      const result = await window.velin.organization.execute(accountId, command)
      if (result.action !== 'accessDenied' && result.action !== command.action)
        throw new Error('组织管理回执无效。')
      return result
    },
    [accountId],
  )
  const load = useCallback(
    async (afterWrite = false) => {
      const version = ++generation.current
      if (active.current)
        setState((previous) => ({ ...previous, pending: true, error: null }))
      try {
        const result = await execute({ action: 'readOrganization' })
        if (result.action === 'accessDenied') {
          if (active.current && version === generation.current) {
            setState((previous) => ({
              ...previous,
              snapshot: null,
              stale: true,
            }))
            onChanged()
          }
          throw new Error('组织管理权限已变化，请联系当前公司管理员。')
        }
        if (result.action !== 'readOrganization')
          throw new Error('组织资料回执无效。')
        if (active.current && version === generation.current)
          setState((previous) => ({
            ...previous,
            snapshot: result.organization,
            pending: false,
            stale: false,
            error: null,
          }))
      } catch (cause) {
        if (active.current && version === generation.current)
          setState((previous) => ({
            ...previous,
            pending: false,
            stale: true,
            error: afterWrite
              ? '操作已完成，但列表未能更新。请重新读取后再继续。'
              : errorMessage(cause, '读取组织资料失败，请重试。'),
          }))
      }
    },
    [execute, onChanged],
  )
  useEffect(() => {
    active.current = true
    // 外部授权与目录同步；关闭后取消接收旧读取回执。
    // oxlint-disable-next-line react/set-state-in-effect
    void load()
    return () => {
      active.current = false
      // 请求序号用于作废已卸载实例的回执，不是 DOM 引用。
      // oxlint-disable-next-line react-hooks/exhaustive-deps
      generation.current++
    }
  }, [load])
  const write = useCallback(
    async (command: OrganizationMutation) => {
      if (occupied.current) throw new Error('已有操作正在进行，请稍后再试。')
      occupied.current = true
      generation.current++
      setState((previous) => ({ ...previous, writing: true, error: null }))
      try {
        const result = await execute(command)
        if (result.action === 'accessDenied') {
          if (active.current) {
            setState((previous) => ({
              ...previous,
              snapshot: null,
              stale: true,
            }))
            onChanged()
          }
          throw new Error('组织管理权限已变化，请联系当前公司管理员。')
        }
        if (active.current) {
          setState((previous) => ({
            ...previous,
            stale: true,
            snapshot: previous.snapshot
              ? applyOrganizationMutation(previous.snapshot, command)
              : null,
          }))
          onChanged()
          await load(true)
        }
      } finally {
        occupied.current = false
        if (active.current)
          setState((previous) => ({ ...previous, writing: false }))
      }
    },
    [execute, load, onChanged],
  )
  return { state, execute, load, write }
}
