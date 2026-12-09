import 'server-only'
import { cache } from 'react'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { isSessionActive } from './account-access'

// Server Component 直接读取服务端会话，并复核账号禁用与会话吊销状态，不绕过 HTTP 再请求本应用。
export const requireSession = cache(async () => {
  const { auth } = await import('./server')
  const session = await auth.api.getSession({ headers: await headers() })
  if (!session || !(await isSessionActive(session.user.id, session.session.id)))
    redirect('/sign-in')
  return session
})
