import assert from 'node:assert/strict'
import { test } from 'node:test'

const databaseUrl = process.env.VELIN_TEST_DATABASE_URL
if (databaseUrl) {
  assert.match(new URL(databaseUrl).pathname, /^\/velin_.*test$/)
  Object.assign(process.env, {
    DATABASE_URL: databaseUrl,
    NODE_ENV: 'test',
    APP_URL: 'http://localhost:3000',
    PASSKEY_RP_ID: 'localhost',
    BETTER_AUTH_SECRET:
      'registration-closed-fixture-secret-at-least-32-characters',
    EMAIL_TRANSPORT: 'console',
    REGISTRATION_MODE: 'closed',
  })
}

test(
  'closed registration rejects even previously approved emails',
  { skip: !databaseUrl },
  async () => {
    const { databasePool: db } = await import('../src/lib/database/connection')
    const { createApiFixture } = await import('./request-api')
    const api = await createApiFixture()
    const email = `closed-${crypto.randomUUID()}@example.test`
    try {
      await db.query(
        "insert into registration_access(email,expires_at) values($1,now()+interval '1 day')",
        [email],
      )
      const response = await api.request('/api/auth/sign-up/email', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ email, password: 'Closed-registration-123!' }),
      })
      assert.equal(response.status, 403)
      assert.equal((await response.json()).code, 'REGISTRATION_RESTRICTED')
      assert.equal(
        (await db.query('select 1 from "user" where email=$1', [email]))
          .rowCount,
        0,
      )
      assert.equal(
        (await (await api.request('/api/auth/capabilities')).json())
          .registration,
        'closed',
      )
    } finally {
      await db.query('delete from registration_access where email=$1', [email])
      await db.end()
    }
  },
)
