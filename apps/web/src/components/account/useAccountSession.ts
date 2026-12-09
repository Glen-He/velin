import { useEffect, useRef, useState } from 'react'
import { authClient } from '../../lib/auth/client'
import { accountSessionState } from './account-session-state'

export function useAccountSession() {
  const session = authClient.useSession()
  const [retrying, setRetrying] = useState(false)
  const active = useRef(false)
  const retryRequest = useRef<Promise<void> | null>(null)
  const state = accountSessionState({
    authenticated: Boolean(session.data),
    pending: session.isPending,
    error: session.error,
    retrying,
  })
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])
  useEffect(() => {
    if (state === 'signedOut') window.location.replace('/sign-in')
  }, [state])
  async function retrySession() {
    if (retryRequest.current) return
    setRetrying(true)
    const request = session.refetch()
    retryRequest.current = request
    try {
      await request
    } finally {
      if (retryRequest.current === request) retryRequest.current = null
      if (active.current) setRetrying(false)
    }
  }
  return { ...session, state, retrySession, retrying }
}
