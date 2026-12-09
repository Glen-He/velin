import assert from 'node:assert/strict'
import { test } from 'node:test'
import { accountSessionState } from '../src/components/account/account-session-state'

test('network, rate-limit and service failures are not treated as signed out', () => {
  for (const error of [
    new TypeError('Failed to fetch'),
    { status: 429 },
    { status: 503 },
  ])
    assert.equal(
      accountSessionState({ authenticated: false, pending: false, error }),
      'unavailable',
    )
})

test('a completed empty session or explicit unauthorized response requires sign-in', () => {
  for (const error of [null, { status: 401 }])
    assert.equal(
      accountSessionState({ authenticated: false, pending: false, error }),
      'signedOut',
    )
})

test('pending reads and cached sessions retain their own states', () => {
  assert.equal(
    accountSessionState({ authenticated: false, pending: true, error: null }),
    'pending',
  )
  assert.equal(
    accountSessionState({
      authenticated: true,
      pending: false,
      error: { status: 503 },
    }),
    'ready',
  )
})

test('retrying keeps the recovery view stable until the response is known', () => {
  assert.equal(
    accountSessionState({
      authenticated: false,
      pending: true,
      error: null,
      retrying: true,
    }),
    'unavailable',
  )
  assert.equal(
    accountSessionState({
      authenticated: true,
      pending: false,
      error: null,
      retrying: true,
    }),
    'ready',
  )
  assert.equal(
    accountSessionState({
      authenticated: false,
      pending: false,
      error: null,
      retrying: false,
    }),
    'signedOut',
  )
})
