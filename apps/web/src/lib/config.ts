import { z } from 'zod'
import { isIP } from 'node:net'
import { serviceOrigin } from '@velin/contracts/service-url'

// 只在 next build 期间由脚本设置；构建需要生产模式，但不能要求仓库里存在生产凭据。
// 服务进程启动时不带这个标记，仍按生产规则 fail closed。
const isBuildEnvironment = process.env.VELIN_BUILD === '1'

const optionalEnvironmentString = (minimumLength = 1) =>
  z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().min(minimumLength).optional(),
  )

const environmentSchema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'test', 'production'])
      .default('development'),
    PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
    HOST: z.string().min(1).default('127.0.0.1'),
    TRUSTED_PROXY_ADDRESSES: z
      .string()
      .default('')
      .transform((value) =>
        value
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean),
      )
      .pipe(
        z.array(
          z
            .string()
            .refine(
              (value) => isIP(value) !== 0,
              'Trusted proxy addresses must be explicit IP addresses.',
            ),
        ),
      ),
    DATABASE_URL: z.url({ protocol: /^postgres(?:ql)?$/ }),
    DATABASE_POOL_MAX: z.coerce.number().int().min(5).max(100).default(25),
    BETTER_AUTH_SECRET: z.string().min(32),
    APP_URL: z.url().default('http://localhost:3000'),
    PASSKEY_RP_ID: optionalEnvironmentString(),
    GOOGLE_CLIENT_ID: optionalEnvironmentString(),
    GOOGLE_CLIENT_SECRET: optionalEnvironmentString(),
    REGISTRATION_MODE: z.enum(['open', 'allowlist', 'closed']).optional(),
    EMAIL_TRANSPORT: z.enum(['console', 'smtp']).default('console'),
    EMAIL_FROM: z.string().min(3).default('Velin <no-reply@velin.local>'),
    SMTP_HOST: optionalEnvironmentString(),
    SMTP_PORT: z.coerce.number().int().min(1).max(65_535).default(587),
    SMTP_SECURE: z
      .enum(['true', 'false'])
      .transform((value) => value === 'true')
      .default(false),
    SMTP_USER: optionalEnvironmentString(),
    SMTP_PASSWORD: optionalEnvironmentString(),
    DEEPSEEK_API_KEY: optionalEnvironmentString(),
    CHAT_API_KEY: optionalEnvironmentString(),
    CHAT_API_BASE_URL: z.url().optional(),
    // 仅非生产环境可改写识别服务地址，用于隔离测试的本地替身；生产固定官方端点。
    DEEPSEEK_OCR_BASE_URL: z.url().optional(),
    CHAT_MAX_CONCURRENT_PER_USER: z.coerce
      .number()
      .int()
      .min(1)
      .max(5)
      .default(1),
    CHAT_DAILY_LIMIT_PER_USER: z.coerce.number().int().min(1).default(30),
    CHAT_DAILY_LIMIT_GLOBAL: z.coerce.number().int().min(1).default(300),
    CHAT_MINUTE_LIMIT_PER_USER: z.coerce.number().int().min(1).default(5),
    CHAT_MAX_OUTPUT_TOKENS: z.coerce
      .number()
      .int()
      .min(256)
      .max(131_072)
      .default(65_536),
    DOCUMENT_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(2),
    ATTACHMENT_UPLOAD_CONCURRENCY: z.coerce
      .number()
      .int()
      .min(1)
      .max(64)
      .default(4),
    ATTACHMENT_UPLOAD_BYTES: z.coerce
      .number()
      .int()
      .min(1)
      .max(1024 ** 4)
      .default(2 * 1024 ** 3),
  })
  .superRefine((environment, context) => {
    try {
      const origin = serviceOrigin(
        environment.APP_URL,
        environment.NODE_ENV !== 'production' || isBuildEnvironment,
      )
      if (
        environment.PASSKEY_RP_ID &&
        environment.PASSKEY_RP_ID !== new URL(origin).hostname
      ) {
        context.addIssue({
          code: 'custom',
          message: 'PASSKEY_RP_ID must match the APP_URL hostname.',
          path: ['PASSKEY_RP_ID'],
        })
      }
    } catch {
      context.addIssue({
        code: 'custom',
        message:
          'APP_URL must be an HTTPS origin, or a loopback HTTP origin in development, without credentials, paths or query parameters.',
        path: ['APP_URL'],
      })
    }
    const hasGoogleClientId = environment.GOOGLE_CLIENT_ID !== undefined
    const hasGoogleClientSecret = environment.GOOGLE_CLIENT_SECRET !== undefined

    if (hasGoogleClientId !== hasGoogleClientSecret) {
      context.addIssue({
        code: 'custom',
        message:
          'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be configured together.',
        path: ['GOOGLE_CLIENT_ID'],
      })
    }

    if (
      environment.EMAIL_TRANSPORT === 'smtp' &&
      (!environment.SMTP_HOST ||
        !environment.SMTP_USER ||
        !environment.SMTP_PASSWORD)
    ) {
      context.addIssue({
        code: 'custom',
        message:
          'SMTP transport requires SMTP_HOST, SMTP_USER and SMTP_PASSWORD.',
        path: ['SMTP_HOST'],
      })
    }
  })

type Environment = z.infer<typeof environmentSchema>

// 生产运行期的额外约束与基础 schema 分开：next build 只需要基础结构与本地可用配置，
// 真正启动服务时必须全部满足。
function productionEnvironmentIssues(environment: Environment) {
  if (environment.NODE_ENV !== 'production') return []

  const issues: string[] = []

  if (environment.EMAIL_TRANSPORT !== 'smtp') {
    issues.push(
      'EMAIL_TRANSPORT: Production requires SMTP transport; console verification codes are forbidden.',
    )
  }
  if (environment.REGISTRATION_MODE === 'open') {
    issues.push(
      'REGISTRATION_MODE: Production registration must use allowlist or closed mode.',
    )
  }
  if (!environment.APP_URL.startsWith('https://')) {
    issues.push(
      'APP_URL: Production authentication endpoints and pages must use HTTPS.',
    )
  }
  if (!environment.DEEPSEEK_API_KEY && !environment.CHAT_API_KEY) {
    issues.push(
      'DEEPSEEK_API_KEY: Production requires DEEPSEEK_API_KEY or CHAT_API_KEY.',
    )
  }
  if (
    environment.CHAT_API_BASE_URL &&
    !environment.CHAT_API_BASE_URL.startsWith('https://')
  ) {
    issues.push('CHAT_API_BASE_URL: Production model gateway must use HTTPS.')
  }

  return issues
}

const parsedEnvironment = environmentSchema.safeParse(process.env)

if (!parsedEnvironment.success) {
  const description = parsedEnvironment.error.issues
    .map(
      (issue) => `${issue.path.join('.') || 'environment'}: ${issue.message}`,
    )
    .join('\n')
  throw new Error(`Invalid web server configuration:\n${description}`)
}

const environment = parsedEnvironment.data
const productionIssues = isBuildEnvironment
  ? []
  : productionEnvironmentIssues(environment)

if (productionIssues.length > 0) {
  throw new Error(
    `Invalid web server configuration:\n${productionIssues.join('\n')}`,
  )
}

export const config = {
  nodeEnvironment: environment.NODE_ENV,
  isProduction: environment.NODE_ENV === 'production',
  port: environment.PORT,
  host: environment.HOST,
  trustedProxyAddresses: environment.TRUSTED_PROXY_ADDRESSES,
  databaseUrl: environment.DATABASE_URL,
  databasePoolMax: environment.DATABASE_POOL_MAX,
  authSecret: environment.BETTER_AUTH_SECRET,
  registrationMode:
    environment.REGISTRATION_MODE ??
    (environment.NODE_ENV === 'production' ? 'allowlist' : 'open'),
  appUrl: serviceOrigin(
    environment.APP_URL,
    environment.NODE_ENV !== 'production' || isBuildEnvironment,
  ),
  passkeyRpId:
    environment.PASSKEY_RP_ID ?? new URL(environment.APP_URL).hostname,
  google:
    environment.GOOGLE_CLIENT_ID && environment.GOOGLE_CLIENT_SECRET
      ? {
          clientId: environment.GOOGLE_CLIENT_ID,
          clientSecret: environment.GOOGLE_CLIENT_SECRET,
        }
      : null,
  email: {
    transport: environment.EMAIL_TRANSPORT,
    from: environment.EMAIL_FROM,
    smtp: {
      host: environment.SMTP_HOST,
      port: environment.SMTP_PORT,
      secure: environment.SMTP_SECURE,
      user: environment.SMTP_USER,
      password: environment.SMTP_PASSWORD,
    },
  },
  documents: {
    concurrency: environment.DOCUMENT_CONCURRENCY,
    uploadConcurrency: environment.ATTACHMENT_UPLOAD_CONCURRENCY,
    uploadBytes: environment.ATTACHMENT_UPLOAD_BYTES,
    uploadLeaseMs: 5 * 60_000,
  },
  chat: {
    deepseekApiKey: environment.DEEPSEEK_API_KEY ?? null,
    apiKey: environment.CHAT_API_KEY ?? environment.DEEPSEEK_API_KEY ?? null,
    apiBaseUrl: environment.CHAT_API_BASE_URL ?? 'https://api.deepseek.com',
    maxConcurrentPerUser: environment.CHAT_MAX_CONCURRENT_PER_USER,
    dailyLimitPerUser: environment.CHAT_DAILY_LIMIT_PER_USER,
    dailyLimitGlobal: environment.CHAT_DAILY_LIMIT_GLOBAL,
    minuteLimitPerUser: environment.CHAT_MINUTE_LIMIT_PER_USER,
    maxOutputTokens: environment.CHAT_MAX_OUTPUT_TOKENS,
  },
  ocr: {
    baseUrl:
      environment.NODE_ENV === 'production'
        ? 'https://api.deepseek.com'
        : (environment.DEEPSEEK_OCR_BASE_URL ?? 'https://api.deepseek.com'),
  },
} as const
