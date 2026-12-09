'use client'

import { Button } from '@velin/ui/Button.tsx'
import { passwordPolicy, passwordPolicyHint } from '@velin/contracts/policy'
import {
  CheckIcon as Check,
  BackIcon as ChevronLeft,
  ShowPasswordIcon as Eye,
  HidePasswordIcon as EyeOff,
  PasskeyIcon as Fingerprint,
  VerificationCodeIcon as Hash,
  CredentialIcon as KeyRound,
  LockIcon as LockKeyhole,
} from '@velin/ui/icons/index.ts'
import { LoadingState, Spinner } from '../LoadingState'

import { EmailField, AuthField } from './AuthFields'
import { AuthorizationCodePage } from './AuthorizationCodePage'
import { GoogleProviderIcon as GoogleMark } from '@velin/ui/icons/index.ts'

import { useSignInFlow } from './useSignInFlow'
import type { SignInCapabilities } from './useSignInFlow'

export function SignInPage({
  query,
  capabilities,
}: {
  query: Record<string, string>
  capabilities: SignInCapabilities
}) {
  const {
    electronQuery,
    isElectronFlow,
    mode,
    email,
    setEmail,
    password,
    setPassword,
    showPassword,
    setShowPassword,
    fieldErrors,
    otp,
    setOtp,
    isEmailOtpSent,
    trustDevice,
    setTrustDevice,
    useBackupCode,
    setUseBackupCode,
    isSubmitting,
    message,
    error,
    authorizationCode,
    selectMode,
    submitPassword,
    submitEmailOtp,
    resendEmailOtp,
    submitSignUp,
    submitEmailVerification,
    resendEmailVerification,
    submitReset,
    submitTwoFactor,
    signInWithPasskey,
    signInWithGoogle,
    continueExistingSession,
    handleUseAnotherAccount,
    title,
    canUsePasskey,
    stepReady,
    session,
    isSessionPending,
  } = useSignInFlow(query, capabilities)
  if (isSessionPending) {
    return <LoadingState label="正在连接 Velin…" />
  }

  if (authorizationCode) {
    return (
      <AuthorizationCodePage
        code={authorizationCode}
        isManualFlow={electronQuery.flow === 'manual-code'}
      />
    )
  }

  if (session && isElectronFlow) {
    return (
      <main className="auth-page">
        <section className="auth-content account-content">
          <div className="success-mark">
            <Check aria-hidden="true" />
          </div>
          <h1>继续登录 Velin</h1>
          <p>{session.user.email}</p>
          <Button
            variant="primary"
            size="regular"
            stretch
            type="button"
            disabled={isSubmitting}
            onClick={() => void continueExistingSession()}
          >
            {isSubmitting ? <Spinner /> : '继续使用此账号'}
          </Button>
          <button
            className="text-action account-switch-button"
            data-tone="neutral"
            type="button"
            disabled={isSubmitting}
            onClick={() => void handleUseAnotherAccount()}
          >
            使用其他账号
          </button>
          {error && (
            <p className="error-message" role="alert">
              {error}
            </p>
          )}
        </section>
      </main>
    )
  }

  if (session && !isElectronFlow) {
    return <LoadingState label="正在前往账号…" />
  }

  return (
    <main className="auth-page">
      <section className="auth-shell">
        <div className="auth-wordmark">Velin</div>
        <section className="auth-content">
          <header className="auth-header">
            <h1>{title}</h1>
            {mode === 'two-factor' ? <p>输入你的动态验证码</p> : null}
          </header>

          <div className="auth-methods-slot">
            {capabilities.registration !== 'closed' &&
              (mode === 'password' ||
                mode === 'email-otp' ||
                mode === 'sign-up') && (
                <div className="auth-methods" aria-label="账号操作">
                  <span
                    className={`auth-method-indicator${
                      mode === 'sign-up' ? ' is-sign-up' : ''
                    }`}
                    aria-hidden="true"
                  />
                  <button
                    className={mode !== 'sign-up' ? 'is-active' : undefined}
                    type="button"
                    aria-pressed={mode !== 'sign-up'}
                    disabled={isSubmitting}
                    onClick={() => selectMode('password')}
                  >
                    登录
                  </button>
                  <button
                    className={mode === 'sign-up' ? 'is-active' : undefined}
                    type="button"
                    aria-pressed={mode === 'sign-up'}
                    disabled={isSubmitting}
                    onClick={() => selectMode('sign-up')}
                  >
                    注册
                  </button>
                </div>
              )}
          </div>

          <div className="auth-form-stage">
            {(mode === 'password' || mode === 'sign-up') && (
              <form
                className="auth-form auth-stable-form"
                noValidate
                onSubmit={mode === 'sign-up' ? submitSignUp : submitPassword}
              >
                <EmailField
                  disabled={isSubmitting}
                  error={fieldErrors.email}
                  email={email}
                  setEmail={setEmail}
                  withPasskey={mode === 'password'}
                />
                <AuthField
                  disabled={isSubmitting}
                  id="auth-password"
                  label={mode === 'sign-up' ? '设置密码' : '密码'}
                  icon={LockKeyhole}
                  error={fieldErrors.password}
                  focusHint={
                    mode === 'sign-up' ? passwordPolicyHint : '输入密码'
                  }
                  autoComplete={
                    mode === 'sign-up'
                      ? 'new-password'
                      : 'current-password webauthn'
                  }
                  minLength={
                    mode === 'sign-up' ? passwordPolicy.minimum : undefined
                  }
                  maxLength={passwordPolicy.maximum}
                  required
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  trailingAction={
                    <button
                      className="auth-field-action"
                      type="button"
                      aria-label={showPassword ? '隐藏密码' : '显示密码'}
                      aria-pressed={showPassword}
                      onClick={() => setShowPassword((current) => !current)}
                    >
                      {showPassword ? (
                        <EyeOff aria-hidden="true" />
                      ) : (
                        <Eye aria-hidden="true" />
                      )}
                    </button>
                  }
                />
                <div className="auth-mode-slot">
                  {mode === 'sign-up' ? (
                    <p className="auth-field-hint">
                      {capabilities.registration === 'allowlist'
                        ? '请使用公司管理员已批准的邮箱注册。'
                        : '注册后需验证邮箱。'}
                    </p>
                  ) : (
                    <div className="auth-form-support">
                      <button
                        className="text-action"
                        type="button"
                        disabled={isSubmitting}
                        onClick={() => selectMode('email-otp')}
                      >
                        使用邮箱验证码
                      </button>
                      <button
                        className="text-action"
                        type="button"
                        disabled={isSubmitting}
                        onClick={() => selectMode('reset-request')}
                      >
                        忘记密码？
                      </button>
                    </div>
                  )}
                </div>
                <Button
                  variant="primary"
                  size="regular"
                  stretch
                  type="submit"
                  disabled={isSubmitting || !stepReady()}
                >
                  {isSubmitting ? (
                    <Spinner />
                  ) : mode === 'sign-up' ? (
                    '注册'
                  ) : (
                    '登录'
                  )}
                </Button>
              </form>
            )}

            {mode === 'email-otp' && (
              <form
                className="auth-form auth-stable-form"
                noValidate
                onSubmit={submitEmailOtp}
              >
                <EmailField
                  disabled={isSubmitting}
                  error={fieldErrors.email}
                  email={email}
                  setEmail={setEmail}
                  withPasskey
                />
                <div className="auth-field-slot">
                  {isEmailOtpSent && (
                    <AuthField
                      disabled={isSubmitting}
                      code
                      id="auth-email-otp"
                      error={fieldErrors.otp}
                      label="验证码"
                      icon={Hash}
                      autoComplete="one-time-code"
                      inputMode="numeric"
                      maxLength={6}
                      required
                      value={otp}
                      onChange={(event) =>
                        setOtp(event.target.value.replace(/\D/g, ''))
                      }
                    />
                  )}
                </div>
                <div className="auth-mode-slot">
                  <div className="auth-form-support">
                    {isEmailOtpSent ? (
                      <button
                        className="text-action"
                        type="button"
                        disabled={isSubmitting}
                        onClick={() => void resendEmailOtp()}
                      >
                        重新发送验证码
                      </button>
                    ) : null}
                    <button
                      className="text-action"
                      type="button"
                      disabled={isSubmitting}
                      onClick={() => selectMode('password')}
                    >
                      使用密码登录
                    </button>
                  </div>
                </div>
                <Button
                  variant="primary"
                  size="regular"
                  stretch
                  type="submit"
                  disabled={isSubmitting || !stepReady()}
                >
                  {isSubmitting ? (
                    <Spinner />
                  ) : isEmailOtpSent ? (
                    '验证并登录'
                  ) : (
                    '发送验证码'
                  )}
                </Button>
              </form>
            )}

            {mode === 'verify-email' && (
              <form
                className="auth-form"
                noValidate
                onSubmit={submitEmailVerification}
              >
                <AuthField
                  disabled={isSubmitting}
                  code
                  id="auth-verification-code"
                  error={fieldErrors.otp}
                  label="验证码"
                  icon={Hash}
                  autoComplete="one-time-code"
                  inputMode="numeric"
                  maxLength={6}
                  required
                  value={otp}
                  onChange={(event) =>
                    setOtp(event.target.value.replace(/\D/g, ''))
                  }
                />
                <div className="auth-form-support auth-verify-support">
                  <p className="auth-field-hint">发送至 {email}</p>
                  <button
                    className="text-action"
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => void resendEmailVerification()}
                  >
                    重新发送验证码
                  </button>
                </div>
                <Button
                  variant="primary"
                  size="regular"
                  stretch
                  type="submit"
                  disabled={isSubmitting || !stepReady()}
                >
                  {isSubmitting ? <Spinner /> : '验证邮箱'}
                </Button>
              </form>
            )}

            {(mode === 'reset-request' || mode === 'reset-confirm') && (
              <form className="auth-form" noValidate onSubmit={submitReset}>
                <EmailField
                  disabled={isSubmitting}
                  error={fieldErrors.email}
                  email={email}
                  setEmail={setEmail}
                />
                {mode === 'reset-confirm' && (
                  <>
                    <AuthField
                      disabled={isSubmitting}
                      code
                      id="auth-reset-code"
                      error={fieldErrors.otp}
                      label="验证码"
                      icon={Hash}
                      autoComplete="one-time-code"
                      inputMode="numeric"
                      maxLength={6}
                      required
                      value={otp}
                      onChange={(event) =>
                        setOtp(event.target.value.replace(/\D/g, ''))
                      }
                    />
                    <AuthField
                      disabled={isSubmitting}
                      id="auth-reset-password"
                      label="新密码"
                      icon={LockKeyhole}
                      autoComplete="new-password"
                      minLength={passwordPolicy.minimum}
                      maxLength={passwordPolicy.maximum}
                      error={fieldErrors.password}
                      focusHint={passwordPolicyHint}
                      required
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      trailingAction={
                        <button
                          className="auth-field-action"
                          type="button"
                          aria-label={showPassword ? '隐藏密码' : '显示密码'}
                          aria-pressed={showPassword}
                          onClick={() => setShowPassword((current) => !current)}
                        >
                          {showPassword ? (
                            <EyeOff aria-hidden="true" />
                          ) : (
                            <Eye aria-hidden="true" />
                          )}
                        </button>
                      }
                    />
                  </>
                )}
                <Button
                  variant="primary"
                  size="regular"
                  stretch
                  type="submit"
                  disabled={isSubmitting || !stepReady()}
                >
                  {isSubmitting ? (
                    <Spinner />
                  ) : mode === 'reset-request' ? (
                    '发送重置验证码'
                  ) : (
                    '更新密码'
                  )}
                </Button>
              </form>
            )}

            {mode === 'two-factor' && (
              <form className="auth-form" noValidate onSubmit={submitTwoFactor}>
                <AuthField
                  disabled={isSubmitting}
                  code
                  id="auth-two-factor-code"
                  error={fieldErrors.otp}
                  label={useBackupCode ? '恢复码' : '动态验证码'}
                  icon={useBackupCode ? KeyRound : Hash}
                  autoComplete={useBackupCode ? 'off' : 'one-time-code'}
                  inputMode={useBackupCode ? 'text' : 'numeric'}
                  maxLength={useBackupCode ? 128 : 6}
                  required
                  value={otp}
                  onChange={(event) =>
                    setOtp(
                      useBackupCode
                        ? event.target.value.trim()
                        : event.target.value.replace(/\D/g, ''),
                    )
                  }
                />
                <label className="check-row">
                  <input
                    checked={trustDevice}
                    type="checkbox"
                    onChange={(event) => setTrustDevice(event.target.checked)}
                  />
                  <span>信任这台设备 30 天</span>
                </label>
                <Button
                  variant="primary"
                  size="regular"
                  stretch
                  type="submit"
                  disabled={isSubmitting || !stepReady()}
                >
                  {isSubmitting ? <Spinner /> : '继续'}
                </Button>
                <button
                  className="text-action"
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => {
                    setOtp('')
                    setUseBackupCode((currentValue) => !currentValue)
                  }}
                >
                  {useBackupCode ? '使用验证器代码' : '使用恢复码'}
                </button>
              </form>
            )}

            {mode === 'password' && (
              <div className="auth-provider-actions" aria-label="其他登录方式">
                {capabilities.google && (
                  <button
                    className="auth-provider-button"
                    type="button"
                    aria-label="使用 Google 登录"
                    disabled={isSubmitting}
                    onClick={() => void signInWithGoogle()}
                  >
                    <GoogleMark />
                  </button>
                )}
                <button
                  className="auth-provider-button"
                  type="button"
                  aria-label="使用通行密钥登录"
                  disabled={isSubmitting || !canUsePasskey}
                  onClick={() => void signInWithPasskey()}
                >
                  <Fingerprint aria-hidden="true" />
                </button>
              </div>
            )}
          </div>

          <div className="auth-feedback-slot">
            {error ? (
              <p className="error-message" role="alert">
                {error}
              </p>
            ) : message ? (
              <p className="status-message" role="status">
                {message}
              </p>
            ) : null}
          </div>
          <footer className="auth-footer">
            {mode !== 'password' &&
            mode !== 'email-otp' &&
            mode !== 'sign-up' ? (
              <button
                className="text-action"
                data-tone="neutral"
                type="button"
                onClick={() => selectMode('password')}
              >
                <ChevronLeft aria-hidden="true" /> 返回登录
              </button>
            ) : null}
          </footer>
        </section>
      </section>
    </main>
  )
}
