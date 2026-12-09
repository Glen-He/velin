import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { watchSession } from '../src/lib/auth/session-watch'

test('a session is rechecked serially and revocation stops further checks', async () => {
  const failures: string[] = []
  let calls = 0
  let running = 0
  const watcher = watchSession({
    check: async () => {
      assert.equal(++running, 1)
      calls++
      await delay(10)
      running--
      return calls < 2
    },
    signal: new AbortController().signal,
    onFailure: (reason) => failures.push(reason),
    intervalMs: 1,
  })
  try {
    for (let attempt = 0; attempt < 100 && !failures.length; attempt++)
      await delay(5)
    assert.deepEqual(failures, ['session-revoked'])
    await delay(20)
    assert.equal(calls, 2)
  } finally {
    watcher.stop()
  }
})

test('database errors and stuck authorization checks stop work with an availability error', async () => {
  for (const check of [
    () => Promise.reject(new Error('private database detail')),
    () => new Promise<boolean>(() => {}),
  ]) {
    const failures: string[] = []
    const watcher = watchSession({
      check,
      signal: new AbortController().signal,
      onFailure: (reason) => failures.push(reason),
      timeoutMs: 5,
    })
    try {
      for (let attempt = 0; attempt < 100 && !failures.length; attempt++)
        await delay(5)
      assert.deepEqual(failures, ['session-check-failed'])
    } finally {
      watcher.stop()
    }
  }
})

test('cancellation and explicit close discard late authorization results', async () => {
  for (const abortParent of [true, false]) {
    let finish!: (accepted: boolean) => void
    const failures: string[] = []
    const controller = new AbortController()
    const watcher = watchSession({
      check: () =>
        new Promise<boolean>((resolve) => {
          finish = resolve
        }),
      signal: controller.signal,
      onFailure: (reason) => failures.push(reason),
      timeoutMs: 5,
    })
    if (abortParent) controller.abort()
    else watcher.stop()
    finish(false)
    await delay(20)
    assert.deepEqual(failures, [])
    watcher.stop()
  }
})

test('already cancelled work does not start a database read', () => {
  const watcher = watchSession({
    check: async () => {
      assert.fail('Cancelled session was read')
    },
    signal: AbortSignal.abort(),
    onFailure: () => assert.fail('Cancelled work was notified'),
  })
  watcher.stop()
})
