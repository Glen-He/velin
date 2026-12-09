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
    BETTER_AUTH_SECRET: 'registration-fixture-secret-at-least-32-characters',
    EMAIL_TRANSPORT: 'console',
    GOOGLE_CLIENT_ID: '',
    GOOGLE_CLIENT_SECRET: '',
    REGISTRATION_MODE: 'allowlist',
  })
}

test(
  'registration admission is enforced at HTTP and account creation boundaries',
  { skip: !databaseUrl, timeout: 30_000 },
  async () => {
    const { databasePool: db } = await import('../src/lib/database/connection')
    const { auth } = await import('../src/lib/auth/server')
    const { createApiFixture } = await import('./request-api')
    const { updateRegistrationAccess } = await import(
      '../src/lib/auth/registration-access'
    )
    const { readDevCode } = await import('../src/lib/email')
    const api = await createApiFixture()
    const email = `registration-${crypto.randomUUID()}@example.test`
    const password = 'Registration-test-57924!'
    const originalFetch = globalThis.fetch
    let passwordChecks = 0
    globalThis.fetch = async (input) => {
      const url = input instanceof Request ? input.url : String(input)
      assert.ok(
        url.startsWith('https://api.pwnedpasswords.com/range/'),
        'Unexpected external request',
      )
      passwordChecks++
      return new Response('00000000000000000000000000000000000:0', {
        headers: { 'content-type': 'text/plain' },
      })
    }
    const post = (path: string, body: unknown) =>
      api.request(path, {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      })
    try {
      const capabilities = await (
        await api.request('/api/auth/capabilities')
      ).json()
      assert.equal(capabilities.google, false)
      assert.equal(capabilities.registration, 'allowlist')

      const denied = await post('/api/auth/sign-up/email', { email, password })
      assert.equal(denied.status, 403)
      assert.equal((await denied.json()).code, 'REGISTRATION_RESTRICTED')
      assert.equal(passwordChecks, 0)
      assert.equal(readDevCode(email), null)
      assert.equal(
        (await db.query('select 1 from "user" where email=$1', [email]))
          .rowCount,
        0,
      )

      const context = await auth.$context
      await assert.rejects(
        context.internalAdapter.createUser(
          { name: 'Fixture', email, emailVerified: true },
          { method: 'email-password' },
        ),
      )

      await updateRegistrationAccess({
        action: 'allow',
        email: ` ${email.toUpperCase()} `,
        actor: 'integration-test',
        days: 1,
      })
      await db.query(
        "update registration_access set expires_at=now()-interval '1 second' where email=$1",
        [email],
      )
      assert.equal(
        (await post('/api/auth/sign-up/email', { email, password })).status,
        403,
      )
      await updateRegistrationAccess({
        action: 'allow',
        email,
        actor: 'integration-test',
      })
      await updateRegistrationAccess({
        action: 'revoke',
        email,
        actor: 'integration-test',
      })
      assert.equal(
        (await post('/api/auth/sign-up/email', { email, password })).status,
        403,
      )

      await updateRegistrationAccess({
        action: 'allow',
        email,
        actor: 'integration-test',
      })
      const created = await post('/api/auth/sign-up/email', { email, password })
      assert.equal(
        created.status,
        200,
        JSON.stringify(await created.clone().json()),
      )
      assert.equal(
        (await db.query('select 1 from "user" where email=$1', [email]))
          .rowCount,
        1,
      )
      assert.ok(passwordChecks > 0)
      // 管理员准入不能代替邮箱所有权验证。
      assert.equal(
        (await post('/api/auth/sign-in/email', { email, password })).status,
        403,
      )
      const code = readDevCode(email)
      assert.ok(code)
      assert.equal(
        (await post('/api/auth/email-otp/verify-email', { email, otp: code }))
          .status,
        200,
      )
      const login = await post('/api/auth/sign-in/email', { email, password })
      assert.equal(login.status, 200)
      const cookie = login.headers
        .getSetCookie()
        .map((value) => value.split(';', 1)[0])
        .join('; ')
      assert.equal(
        (await api.request('/api/chat/conversations', { headers: { cookie } }))
          .status,
        200,
      )

      // 撤回注册准入与停用已有员工是不同操作，不能混淆。
      await updateRegistrationAccess({
        action: 'revoke',
        email,
        actor: 'integration-test',
      })
      assert.equal(
        (await api.request('/api/chat/conversations', { headers: { cookie } }))
          .status,
        200,
      )
      const audit = await db.query<{ action: string }>(
        'select action from registration_access_audit where email=$1 order by id',
        [email],
      )
      assert.deepEqual(
        audit.rows.map((row) => row.action),
        ['allow', 'allow', 'revoke', 'allow', 'revoke'],
      )
    } finally {
      globalThis.fetch = originalFetch
      await db.query('delete from "user" where email=$1', [email])
      await db.query('delete from registration_access where email=$1', [email])
      await db.query('delete from registration_access_audit where email=$1', [
        email,
      ])
      await db.end()
    }
  },
)
